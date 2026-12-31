// 두 번째 글자 엔진: PaddleOCR 한국어 인식 모델(PP-OCRv5 mobile, Apache-2.0)을 폰 안에서 onnxruntime-web(MIT)으로 돌림.
// Tesseract와 틀리는 글자가 서로 달라서(8g/88, 팰/팬, 탑/탐 ↔ 윈/원, 맷/맛) 둘을 맞춰 보면 오답을 바로잡거나 노란 칸으로 표시할 수 있음 (2026.12.25)
// 처음 한 번 약 12MB를 받아 폰에 저장. 못 받거나 못 돌리면 null을 돌려주고 앱은 Tesseract만으로 예전처럼 동작.
const BASE = new URL('./vendor/paddle/', import.meta.url).href;
const H = 48; // 모델이 받는 줄 높이
const WAIT = 20000;
let ready = null, limit = null;

// 여러 장을 몇 장씩 동시에 읽을지. 메모리를 1.5배쯤 쓰므로 램 8GB 이상인 안드로이드 폰만 2
// (노트9도 8GB 모델이면 2. 6GB 노트9는 실제로 재 보니 두 장씩 12장 331초(장당 28초), 한 장씩 장당 31초 이하라 이득이 작아 1)
// 시험용: 앱 주소 뒤에 ?lanes=2(두 장씩)나 ?lanes=1(한 장씩)을 붙여 한 번 열면 그 폰만 그렇게 읽고 걸린 시간을 보임. ?lanes=0이면 원래대로
const asked = new URLSearchParams(location.search).get('lanes');
try { if (/^[12]$/.test(asked)) { localStorage.testLanes = asked; delete localStorage.laneCut; } else if (asked !== null) delete localStorage.testLanes; } catch { /* 저장 공간 부족 */ }
export const testLanes = +localStorage.testLanes || 0;
const ram = navigator.userAgentData?.platform === 'Android' ? navigator.deviceMemory || 0 : 0;
const laneCount = globalThis.__lanes /* 시험용 */ || testLanes || (ram >= 8 ? 2 : 1);
export const lanes = Promise.resolve(laneCount);
// 새 모델 일꾼 수. 한 장씩 읽는 폰도 램 4GB 이상(6GB 노트9는 4로 알림)이면 둘. 메모리는 60~100MB 늘어남 (두 장씩 읽기는 350MB쯤)
const crewCount = globalThis.__ppCrew || (laneCount > 1 || ram >= 4 ? 2 : 1);
export const twin = laneCount < 2 && crewCount > 1; // 한 장씩 읽으면서 일꾼만 둘

// 읽다가 앱이 거듭 꺼진 폰(app.js laneCut)은 일꾼도 하나만
let solo = false;
export const goSolo = () => { solo = true; ready?.then(pp => { const e = pp?.crew[1]; if (e) { pp.crew.splice(1, 1); e.line.then(() => e.session.release()).catch(() => {}); } }); };

export function getPP() {
  if (!ready) {
    const make = (async () => {
      const ort = await import(BASE + 'ort.wasm.min.mjs');
      ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = true; /* 따로 돌려야 Tesseract가 읽는 동안 같이 읽을 수 있음 */ ort.env.wasm.wasmPaths = BASE;
      const [gz, dict] = await Promise.all([fetch(BASE + 'korean_rec.onnx.gz'), fetch(BASE + 'chars.txt')]);
      if (!gz.ok || !dict.ok) throw new Error('인식 모델을 받지 못했어요');
      let buf = new Uint8Array(await gz.arrayBuffer());
      // 서버가 압축을 이미 풀어 주는 경우도 있음
      if (buf[0] === 0x1f && buf[1] === 0x8b) buf = new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
      const start = async o => { const session = await o.InferenceSession.create(buf.slice(), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }); return { ort: o, session, jobs: 0, line: Promise.resolve() }; };
      const crew = [await start(ort)];
      // 일꾼을 하나 더 (같은 부품을 다른 주소로 불러야 따로 돎). 못 만들면 하나로
      if (!solo && crewCount > 1) (async () => { const o = await import(BASE + 'ort.wasm.min.mjs?2'); o.env.wasm.numThreads = 1; o.env.wasm.proxy = true; o.env.wasm.wasmPaths = BASE; const e = await start(o); if (solo) e.session.release(); else crew.push(e); })().catch(e => console.warn('pp2', e));
      const chars = ['', ...(await dict.text()).trimEnd().split('\n'), ' '];
      return { crew, chars, index: new Map(chars.map((c, i) => [c, i]).filter(([c]) => c)) };
    })();
    const load = ready = make.catch(err => { console.warn('pp', err); if (ready === load) setTimeout(() => { ready = null; }, 60000); return null; }); // 잠깐 끊긴 것일 수 있으니 1분 뒤에는 다시 시도
    // 인터넷이 느리면 부품은 뒤에서 계속 받고, 읽기는 여기까지만 기다렸다가 예전 방식으로 함
    limit = new Promise(ok => setTimeout(() => ok(null), WAIT));
  }
  return Promise.race([ready, limit]);
}

// 글자 줄 그림(흑백 캔버스) → 모델 입력. inset: 그림 둘레의 흰 여백. trim: 위아래를 잘라 낼 비율(-면 덧댐), wide: 가로 늘림, gamma: 글자를 진하게
function toInput(src, inset, { trim = 0, wide = 1, gamma = 1 } = {}) {
  const sw = src.width - inset * 2, sh = src.height - inset * 2, cut = Math.round(sh * trim), h = sh - cut * 2, side = h * 0.3;
  const w = Math.max(16, Math.round((sw + side * 2) * H / h * wide));
  const d0 = src.getContext('2d').getImageData(inset, inset, sw, sh).data, v = [];
  for (let i = 0; i < d0.length; i += 4 * 13) v.push(d0[i]);
  v.sort((a, b) => a - b); const paper = v[Math.floor(v.length * 0.8)] ?? 255;
  const c = document.createElement('canvas'); c.width = w; c.height = H;
  const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high';
  x.fillStyle = `rgb(${paper},${paper},${paper})`; x.fillRect(0, 0, w, H);
  const k = H / h; x.drawImage(src, inset, inset, sw, sh, side * k * wide, -cut * k, sw * k * wide, sh * k);
  const d = x.getImageData(0, 0, w, H).data, n = w * H, f = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const g = (d[i * 4] / 255) ** gamma * 2 - 1; f[i] = f[i + n] = f[i + n * 2] = g; }
  return { f, w, side: side * k * wide };
}
// 답이 없는지 20초 봄. 앱이 멈춰 있던 시간을 세지 않게 둘로 나눔
const tooLong = async () => { for (let i = 0; i < 2; i++) await new Promise(r => setTimeout(r, 10000)); return null; };
// 덜 밀린 일꾼에게 맡김. 일꾼마다 온 차례대로 하나씩 하고, 20초는 제 차례가 온 뒤부터 셈. 답이 없거나 (둘일 때) 오류를 낸 일꾼은 빼고 남은 일꾼에게 다시 맡김
function infer(crew, f, w) {
  if (!crew.length) return null;
  const e = crew.reduce((p, q) => (q.jobs < p.jobs ? q : p)), { session, ort } = e; e.jobs++;
  const mine = e.line.then(async () => {
    if (!crew.includes(e)) return infer(crew, f, w);
    const t0 = performance.now(), out = await Promise.race([session.run({ [session.inputNames[0]]: new ort.Tensor('float32', f.slice(), [1, 3, H, w]) }), tooLong()]).catch(err => { if (crew.length > 1) return null; throw err; });
    if (!out) { if (crew.includes(e)) crew.splice(crew.indexOf(e), 1); return infer(crew, f, w); }
    return { t: out[session.outputNames[0]], ms: performance.now() - t0 };
  });
  e.line = mine.catch(() => {}).then(() => { e.jobs--; });
  return mine;
}
const VIEWS = [{ wide: 1.15 }, { trim: 0.09 }, { trim: -0.1, gamma: 1.6 }];

// 한 줄을 조금씩 다르게 세 번 읽음. 반환: { texts, best, score(text) } (score = 이 글자열일 로그 확률의 평균)
export async function ppRead(src, { views = VIEWS, only = null, inset = 0, near = false, enough = null } = {}) {
  const pp = await getPP(); if (!pp || src.width - inset * 2 < 8 || src.height - inset * 2 < 8) return null;
  const { crew, chars, index } = pp, allow = only && [0, ...[...only].map(c => index.get(c)).filter(Boolean)], runs = []; let ms = 0;
  const ask = o => { const { f, w, side } = toInput(src, inset, o); return Promise.resolve(infer(crew, f, w)).then(r => ({ r, w, side })); };
  const all = enough ? null : await Promise.all(views.map(ask));
  for (const [i, o] of views.entries()) {
    const { r, w, side } = all ? all[i] : await ask(o);
    if (!r) { ready = Promise.resolve(null); return null; } // 따로 도는 일꾼이 모두 죽음 → 앱을 다시 열 때까지 Tesseract만으로
    const t = r.t; ms += r.ms;
    const [, T, N] = t.dims, p = t.data;
    let text = '', last = 0; const conf = [], xs = [], alts = []; // xs: 글자의 가로 자리 (그림 폭을 1로)
    for (let i = 0; i < T; i++) {
      let a = 0, m = -1; const q = i * N;
      if (allow) { for (const j of allow) if (p[q + j] > m) { m = p[q + j]; a = j; } } else for (let j = 0; j < N; j++) if (p[q + j] > m) { m = p[q + j]; a = j; }
      if (a && a !== last && chars[a] !== ' ') { text += chars[a]; conf.push(m); if (near) alts.push(topOf(p, q, N, chars)); xs.push(((i + 0.5) / T * w - side) / (w - side * 2)); }
      last = a;
    }
    runs.push({ p, T, N, text, conf, xs, alts });
    if (enough?.(text)) break;
  }
  const texts = runs.map(r => r.text), score = s => runs.reduce((a, r) => a + ctc(r, s, index), 0) / runs.length;
  const uniq = [...new Set(texts)].filter(Boolean);
  const best = uniq.map(t => [t, score(t)]).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  const top = runs.find(r => r.text === best);
  // 끝에서 n번째까지의 숫자마다, 다른 숫자로 바꿨을 때 사진과 얼마나 덜 맞는지 (로그 확률 차이. 세 번 가운데 가장 작은 값, 음수면 다른 숫자가 더 잘 맞음)
  const gaps = n => { const t = [...best.replace(/\s/g, '')], i0 = t.length - n;
    return t.slice(i0).map((c, i) => Math.min(...runs.map(r => { const own = ctc(r, t.join(''), index);
      return own - Math.max(...[...'0123456789'].filter(d => d !== c).map(d => ctc(r, [...t.slice(0, i0 + i), d, ...t.slice(i0 + i + 1)].join(''), index))); }))); };
  return { texts, best, score, ms, gaps, confs: runs.map(r => r.conf), xs: top?.xs || [], alts: runs.filter(r => r.text.length === best.length).map(r => r.alts), conf: Math.min(...(top?.conf || [0])), same: uniq.length === 1 && texts.every(Boolean) };
}

// 이 자리에서 그럴듯한 글자들 [글자, 확률] (가장 그럴듯한 것부터 6개)
function topOf(p, q, N, chars) {
  const t = []; let least = 0.002;
  for (let j = 1; j < N; j++) if (p[q + j] > least) { t.push([chars[j], p[q + j]]); if (t.length > 6) { t.sort((a, b) => b[1] - a[1]); t.length = 6; least = t[5][1]; } }
  return t.sort((a, b) => b[1] - a[1]);
}

// CTC: 이 글자열이 나올 확률의 로그. 띄어쓰기는 셈하지 않음(빈칸과 같이 봄)
function ctc({ p, T, N }, s, index) {
  const ids = [...s.replace(/\s/g, '')].map(c => index.get(c)), sp = index.get(' ');
  const L = ids.length * 2 + 1, lab = i => (i % 2 ? ids[(i - 1) / 2] : 0), lg = v => Math.log(Math.max(v, 1e-9));
  const add = (a, b) => (a === -Infinity ? b : b === -Infinity ? a : Math.max(a, b) + Math.log1p(Math.exp(-Math.abs(a - b))));
  const em = (t, i) => { const k = lab(i); return k === undefined ? Math.log(1e-9) : lg(k ? p[t * N + k] : p[t * N] + (sp ? p[t * N + sp] : 0)); };
  let a = new Float64Array(L).fill(-Infinity); a[0] = em(0, 0); if (L > 1) a[1] = em(0, 1);
  for (let t = 1; t < T; t++) {
    const b = new Float64Array(L).fill(-Infinity);
    for (let i = 0; i < L; i++) { let v = a[i]; if (i) v = add(v, a[i - 1]); if (i > 1 && i % 2 && lab(i) !== lab(i - 2)) v = add(v, a[i - 2]); b[i] = v === -Infinity ? v : v + em(t, i); }
    a = b;
  }
  return L > 1 ? add(a[L - 1], a[L - 2]) : a[0];
}

// 늘 같은 쪽으로 틀리는 글자: 이 모델은 '윈'을 '원'으로 읽음(Tesseract는 맞게 읽음)
const WIN = /원(?=도우(?!미))|(?<![가-힣])원(?=도|설|재설|오|[0-9]|업|텐|열)/g;
export const winFix = s => String(s || '').replace(WIN, '윈');
const bare = s => String(s || '').replace(/\s/g, '').replace(/^[|ㅣ'"`‘’:;,.!]+(?=.)|[|ㅣ'"`‘’;,]+$/g, '');
export const ppAgrees = (text, r) => !!text && !!r?.best && winFix(bare(text)) === winFix(bare(r.best));

// Tesseract 값(v)과 새 모델 값(r)을 글자마다 맞춰 봄. 다른 토막은 새 모델이 보기에 얼마나 더 그럴듯한지(gap)로 고름
//  시험(실제 사진 253줄): 두 값이 같으면 틀린 것 1줄(i5를 15로). 다를 때 gap 3.5를 넘으면 새 모델이, 3 아래면 Tesseract가 맞았음
const TAKE = 3.2;
// at: 띄어쓰기가 있는 자리 (줄 폭을 1로). 없으면 원래 글의 띄어쓰기를 옮김
export function ppMerge(v, r, align, at = null) {
  if (!r?.best) return v;
  const all = [...r.best], keep = all.map((c, i) => [c, r.xs[i]]).filter(([c]) => /[가-힣ㄱ-ㅎA-Za-z0-9\/().,+\-?%#~:=*&!@①→←]/.test(c));
  while (keep.length > 1 && /[,:.!]/.test(keep[0][0])) keep.shift();
  while (keep.length && /[,]/.test(keep[keep.length - 1][0])) keep.pop();
  let T = bare(v.text), icon = false;
  // 증상 칸 끝의 ⓘ 아이콘
  if (keep.length > 1 && /[i①]/.test(keep[keep.length - 1][0]) && /[가-힣]/.test(keep[keep.length - 2][0])) { keep.pop(); icon = true; T = T.replace(/(?<=[가-힣])[^가-힣A-Za-z]{0,3}[A-Za-z]?$/, ''); }
  const P = keep.map(k => k[0]).join('').replace(/①/g, ''), votes = r.texts.filter(t => bare(t) === bare(r.best)).length;
  // 두 엔진이 똑같이 틀리는 말도 바로잡음: 윈도우·윈오·윈설, 포맷
  const fix = s => winFix(s).replace(/포[맺맫맵맛](?!터)/g, '포맷').replace(/맛(?=데리)/g, '밧').replace(/(?<=^|[^가-힣]|윈|도우|이버)업[넷댓뎄](?=후|$|[^가-힣])/g, '업뎃');
  const space = s => (at ? spaceAt(fix(s), P, keep.map(k => k[1]), at, align) : spaced(v.text, fix(s), align));
  if (!P) return v;
  if (!T) return P.length >= 2 && votes >= 2 ? { ...v, text: space(P), unsure: !(r.same && r.conf > 0.9), q: 1 } : v;
  if (winFix(T) === winFix(P)) return { ...v, text: space(T), unsure: false, q: Math.max(v.q ?? 0, 0.9), both: true };
  const A = [...T], { sub, ins, dist } = align(T, P), segs = [];
  for (let i = 0; i <= A.length; i++) {
    const last = segs[segs.length - 1];
    if (ins[i]) { if (last?.diff && last.end === i) last.p += ins[i]; else segs.push({ diff: true, a: '', p: ins[i], end: i }); }
    if (i === A.length) break;
    const l = segs[segs.length - 1];
    if (sub[i] === A[i]) { if (l && !l.diff) { l.a += A[i]; l.end = i + 1; } else segs.push({ a: A[i], end: i + 1 }); }
    else if (l?.diff && l.end === i) { l.a += A[i]; l.p += sub[i]; l.end = i + 1; } else segs.push({ diff: true, a: A[i], p: sub[i], end: i + 1 });
  }
  const build = (k, x) => segs.map((s, i) => (!s.diff ? s.a : i === k ? x : s.p)).join('');
  const base = r.score(build(-1, '')), broken = dist > Math.max(2, A.length * 0.25); let unsure = false; // broken: Tesseract 쪽이 통째로 깨짐(흐린 사진) → 새 모델 값
  const out = segs.map((s, i) => {
    if (!s.diff) return s.a;
    const next = segs[i + 1]?.a || '', prev = segs[i - 1]?.a || '';
    if (winFix(s.p + next) === s.a + next || (s.a === '윈' && s.p === '원' && !next && !/[가-힣]$/.test(prev))) return s.a; // 윈 ↔ 원 (줄 끝 '512ssd/윈'은 다음 줄 '오'로 이어짐)
    if (/포$/.test(prev) && /^[맺맫맵맛맷]/.test(s.a) && /^[맺맫맵맛맷]/.test(s.p) && s.a.length === 1 && s.p.length === 1) return '맷'; // 포맷
    const gap = base - r.score(build(i, s.a));
    if (broken ? votes < 3 || v.unsure : gap > 1.2 && gap < 6) unsure = true;
    return broken || gap > TAKE ? s.p : s.a;
  }).join('');
  if (window.__pp) window.__pp.push([v.text, r.texts, out, unsure]);
  return { ...v, text: space(out), unsure, q: Math.max(v.q ?? 0, 0.8) };
}
// 큰 빈틈(at)마다, 그 자리를 넘어선 첫 글자 앞에 띄어쓰기
function spaceAt(s, P, xs, at, align) {
  const { sub, ins } = align(P, s), out = []; // 글자마다 가로 자리: P의 자리를 옮겨 옴
  for (let i = 0; i <= P.length; i++) {
    const a = xs[i - 1] ?? 0, b = xs[i] ?? 1, n = [...(ins[i] || '')]; n.forEach((c, k) => out.push([c, a + (b - a) * (k + 1) / (n.length + 1)]));
    if (sub[i]) out.push([sub[i], b]);
  }
  const put = new Set(at.map(g => out.findIndex(([, x]) => x > g)).filter(i => i > 0));
  // 기호 둘레는 원래 벌어져 있음(2026-12-18) → 띄우지 않음
  const mark = /[.\-~:]/;
  return out.map(([c], i) => (put.has(i) && !mark.test(c + out[i - 1][0]) ? ' ' : '') + c).join('');
}
// 원래 글의 띄어쓰기를 고친 글로 옮김
function spaced(old, now, align) {
  const o = [...String(old || '').trim()], plain = o.filter(c => c !== ' ').join(''), at = new Set(); let n = 0;
  for (const c of o) if (c === ' ') at.add(n); else n++;
  if (!at.size) return now;
  const { sub, ins } = align(plain, now); let out = '';
  for (let i = 0; i <= plain.length; i++) { const x = (ins[i] || '') + (sub[i] || ''); if (at.has(i) && out && x) out += ' '; out += x; }
  return out;
}

// 주소에서 도로명·건물번호 자리만 한두 글자 다르게 읽었을 때의 후보들. lines: 줄마다의 ppRead 결과, seg: 주소에서 바꿔 볼 자리 [처음, 끝)
//  반환: [{ address, gap }] gap = 지금 값보다 사진과 덜 맞는 정도(로그 확률 차이, 음수면 더 잘 맞음). 실제로 있는 주소인지는 부르는 쪽에서 확인
export function nearReads(address, lines, seg, align, max = 12) {
  const at = [], P = []; lines.forEach((r, l) => [...(r?.best || '')].forEach((c, i) => P.push({ c, l, li: i })));
  if (!P.length) return [];
  const A = [...address].map((c, i) => ({ c, i })).filter(x => /\S/.test(x.c)), { sub, ins } = align(A.map(x => x.c).join(''), P.map(x => x.c).join(''));
  let j = 0; A.forEach((x, k) => { j += ins[k].length; if (sub[k]) { if (x.i >= seg[0] && x.i < seg[1]) at.push({ i: x.i, c: x.c, l: P[j].l, i0: P[j].li, p: P[j].c }); j++; } });
  if (!at.length) return [];
  const base = lines.map(r => [...(r?.best || '')]); for (const x of at) base[x.l][x.i0] = x.c;
  const memo = new Map(), fit = (l, a) => { const k = l + ':' + a.join(''); if (!memo.has(k)) memo.set(k, lines[l].score(a.join(''))); return memo.get(k); };
  const one = [];
  for (const x of at) {
    const sum = new Map(); for (const r of lines[x.l].alts) for (const [c, p] of r[x.i0] || []) sum.set(c, (sum.get(c) || 0) + p / lines[x.l].alts.length);
    const mine = Math.max(sum.get(x.c) || 0, 1e-3); if (x.p !== x.c && !sum.has(x.p)) sum.set(x.p, 0.5);
    for (const [c, p] of sum) if (c !== x.c && /[가-힣0-9-]/.test(c)) one.push({ set: [[x, c]], g: Math.log(mine / p) });
    one.push({ set: [[x, '']], g: 5 });
  }
  one.sort((a, b) => a.g - b.g);
  const top = one.slice(0, 14), all = [...one.slice(0, 40)];
  for (let a = 0; a < top.length; a++) for (let b = a + 1; b < top.length; b++) if (top[a].set[0][0] !== top[b].set[0][0]) all.push({ set: [...top[a].set, ...top[b].set], g: top[a].g + top[b].g });
  all.sort((a, b) => a.g - b.g);
  const seen = new Set([address]), out = [];
  for (const { set } of all.slice(0, 45)) {
    const t = [...address], by = new Map(); let gap = 0;
    for (const [x, c] of set) { t[x.i] = c; if (!by.has(x.l)) by.set(x.l, [...base[x.l]]); by.get(x.l)[x.i0] = c; }
    const s = t.join(''); if (seen.has(s)) continue; seen.add(s);
    for (const [l, a] of by) gap += fit(l, base[l]) - fit(l, a);
    out.push({ address: s, gap: Math.round(gap * 100) / 100 });
  }
  return out.sort((a, b) => a.gap - b.gap).slice(0, max);
}
