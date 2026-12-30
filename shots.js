// 틀리게 읽은 사진 모으기 (사용자 요청 2026.12.27): 저장할 때 읽은 값과 저장한 값을 견줘 사진과 함께 폰 안에 둠. 설정에서 켠 폰에서만.
// 밖으로 나가는 것은 설정의 '모은 사진 보내기'를 눌렀을 때뿐
//  A 노란 표시 없이 틀림 / B 노란 표시이고 틀림 / Bx 노란 표시인데 확인하지 않고 한꺼번에 저장함 / C 노란 표시였지만 맞음 / D 고친 것 없음
// 기록 DB와 따로 둠 (기록 DB 구조를 건드리지 않으려고)
export const KINDS = { A: '표시 없이 틀림', B: '노란 표시, 틀림', Bx: '노란 표시, 아직 확인 안 함', C: '노란 표시, 맞음', D: '고친 것 없음' };
// 문자 목록에서 기록에 넣지 않은 번호의 까닭 (app.js smsLog의 why)
const WHY = { none: '맞는 기록 없음', ask: '물어봤지만 안 고름', skip: '안 넣기로 함' };
// 정보(shots)와 사진(blobs: { id, blob 원본, small 줄인 것 })을 나눠 둠: 사진이 1000MB 쌓여도 목록을 읽고 고칠 때 사진을 건드리지 않게
const DB = 'rh-shots', DAY = 86400000;
// 한도(사용자 결정 2026.12.27: 1000MB). 넘으면 덜 중요한 것(보낸 것 → D → C → B → A), 같은 것끼리는 오래된 것부터 지움.
// 브라우저가 저장 데이터를 지키겠다고 하지 않은 폰(persisted 아님)은 공간이 모자랄 때 기록까지 통째로 지워질 수 있어 적게 둠
const MAX_BYTES = 1000e6, MAX_UNSAFE = 300e6, SPARE = 500e6; // SPARE: 사진 말고 남겨 둘 공간
const HOLD = 7 * DAY;    // '확인이 필요했던 사진만'일 때도 D를 잠깐 둠: 저장한 뒤 상세에서 고치면 A가 되므로
const SENT = 30 * DAY;   // 보낸 사진을 지우기까지
const SEND_BYTES = 34e6; // 한 번에 보낼 양. 크롬 공유창은 합쳐서 50MB까지이고 글자로 바꾸면 1.34배가 됨
const SMALL = 3000, SMALL_Q = 0.88; // 고친 것 없는 사진(D)을 보낼 때 긴 변(화소)과 화질. 폰에는 원본을 둠 (사용자: 무리하게 줄이지 말 것)

const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
function open() {
  const r = indexedDB.open(DB, 2);
  r.onupgradeneeded = e => {
    const db = r.result, t = r.transaction;
    if (e.oldVersion < 1) db.createObjectStore('shots', { keyPath: 'id', autoIncrement: true });
    const blobs = db.createObjectStore('blobs', { keyPath: 'id' }), shots = t.objectStore('shots');
    shots.openCursor().onsuccess = ev => { // 2026.12.27-8까지는 한곳에 두었음
      const c = ev.target.result; if (!c) return;
      const { blob, ...m } = c.value; blobs.put({ id: m.id, blob }); c.update(m); c.continue();
    };
  };
  // 다른 탭이 옛 DB를 잡고 있으면 끝없이 기다리게 되므로 2초만 기다림 (옮기기 시작했으면 끝까지)
  return new Promise((res, rej) => {
    let late = false; const timer = setTimeout(() => { late = true; rej(new Error('모은 사진을 열지 못했어요')); }, 2000), up = r.onupgradeneeded;
    r.onupgradeneeded = e => { clearTimeout(timer); up(e); };
    r.onsuccess = () => { clearTimeout(timer); const db = r.result; if (late) return db.close(); db.onversionchange = () => db.close(); res(db); };
    r.onerror = () => { clearTimeout(timer); rej(r.error); };
  });
}
// 모은 적이 없는 폰에서는 DB를 만들지 않음 (공간이 모자랄 때 만들면 기록이 들어갈 자리까지 막힘)
const exists = async () => !indexedDB.databases || (await indexedDB.databases()).some(d => d.name === DB);
async function tx(mode, fn) { // fn(정보, 사진)
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(['shots', 'blobs'], mode); let out;
    Promise.resolve(fn(t.objectStore('shots'), t.objectStore('blobs'))).then(v => { out = v; }, () => { try { t.abort(); } catch {} });
    t.oncomplete = () => { db.close(); res(out); };
    t.onabort = () => { db.close(); rej(t.error || new Error('폰에 저장하지 못했어요')); };
  });
}
const list = async () => (await exists() ? tx('readonly', s => req(s.getAll())) : []);
const all = () => list().catch(() => []);
const remove = ids => tx('readwrite', (s, b) => { for (const id of ids) { s.delete(id); b.delete(id); } });

export const shotsMode = () => localStorage.getItem('collectShots') || ''; // '' 안 모음, 'need' 확인이 필요했던 것만, 'all' 모두
const wanted = s => s.kind !== 'D' || shotsMode() === 'all';

/* ---------- 분류 ---------- */
const norm = v => String(v ?? '').replace(/\s+/g, ' ').trim();
const LONG = new Set(['symptom', 'remark', 'action']);
const tight = v => norm(v).replace(/ /g, '');
// 읽은 글 뒤에 덧붙인 것인지 (행복로 12 → 행복로 123은 덧붙인 것이 아니라 틀리게 읽은 것)
const added = (r, s) => s.startsWith(r) && /^[\s,(]/.test(s.slice(r.length));
// 한 칸의 분류. typed: 사람이 이 칸을 고침. 화면에 없던 값을 새로 적거나 긴 글에 덧붙인 것은 틀리게 읽은 것이 아님
// 주소는 확인 화면에서 덧붙였으면 화면에 있던 호수를 빠뜨린 것으로 보고, 저장한 뒤(later)에 덧붙였으면 새로 안 것으로 봄
// unseen: 사람이 보지 않고 저장함. kept: 이미 있던 정산 금액을 지켜서 읽은 값과 다르게 저장됨 → 틀리게 읽은 것
function fieldKind({ k, read, saved, yellow, typed, later, unseen, kept }) {
  const r = norm(read), s = norm(saved), same = tight(read) === tight(saved);
  if (yellow && !r && !s) return 'B'; // 못 읽은 채로 저장
  if (typed && !same && (r ? !((LONG.has(k) && s.includes(r)) || (later && k === 'address' && added(r, s))) : yellow)) return yellow ? 'B' : 'A';
  if (kept && r && !same) return yellow ? 'B' : 'A';
  return yellow && r && same ? (unseen ? 'Bx' : 'C') : '';
}
// fields: [{ k, read, saved, yellow, typed, no(정산 줄의 접번) }] → 칸마다 kind를 붙이고 사진의 분류(가장 중요한 것)를 돌려줌
export function classify(fields) {
  for (const f of fields) f.kind ??= fieldKind(f);
  return fields.map(f => f.kind).filter(Boolean).sort()[0] || 'D';
}

/* ---------- 폰 정보 ---------- */
// 크롬은 주소창 정보에서 기종을 가리므로(Android 10; K) 따로 물어봄
const phoneInfo = (async () => {
  try {
    const v = await navigator.userAgentData.getHighEntropyValues(['model', 'platformVersion']);
    if (v.model) return `${v.model} · Android ${v.platformVersion.split('.')[0]}`;
  } catch {}
  return navigator.userAgent.match(/Android [^;)]*; ([^;)]+)/)?.[1] || navigator.platform || '';
})();

/* ---------- 넣기·고치기 ---------- */
// log: { screen, engine, app, fields, key(사진 지문) }
export async function addShot(file, log) {
  if (!shotsMode()) return;
  const blob = new Blob([await file.arrayBuffer()], { type: file.type || 'image/jpeg' });
  const rec = { ...JSON.parse(JSON.stringify(log)), bytes: blob.size, t: Date.now(), shotAt: file.lastModified || null, phone: await phoneInfo, sent: 0 };
  const same = rec.key && (await list()).find(s => s.key === rec.key); // 같은 사진을 다시 읽어 저장했으면 새 결과로 바꿈
  if (same) rec.id = same.id;
  // 문자 사진은 나눠 저장할 수 있음: 앞서 기록에 넣은 번호는 그때 적은 것을 둠 (그 사이 고쳤을 수 있음)
  if (same && rec.screen === 'sms') rec.fields = rec.fields.map(f => same.fields.find(o => o.read === f.read && o.rids?.length) || f);
  const kind = rec.kind = classify(rec.fields);
  if (!await prune(rec)) return; // 더 중요한 사진을 지워야만 들어가면 넣지 않음
  // 넣는 사이 모으기를 껐으면 넣지 않음 (끄기는 설정을 먼저 바꾸고 지움)
  const put = () => tx('readwrite', async (s, b) => { if (!shotsMode()) return null; const id = await req(s.put(rec)); b.put({ id, blob }); return id; });
  let id;
  for (;;) try { id = await put(); break; } catch (e) { if (e?.name !== 'QuotaExceededError' || !await freeShots(rec)) throw e; }
  if (id == null) return;
  if (kind === 'D') shrinking = shrinking.then(() => keepSmall(id)).catch(() => {}); // 저장을 기다리게 하지 않고 뒤에서 하나씩
}
let shrinking = Promise.resolve();
// 줄인 사진: 보내는 양을 줄이려고 씀. 줄여도 작아지지 않으면 원본
async function shrink(blob) {
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }), k = Math.min(1, SMALL / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  const out = await new Promise(r => c.toBlob(r, 'image/jpeg', SMALL_Q)); c.width = c.height = 0;
  return out && out.size < blob.size ? out : null;
}
const photoOf = id => tx('readonly', (s, b) => req(b.get(id)));
async function keepSmall(id) {
  const p = await photoOf(id); if (!p?.blob || p.small) return p?.small;
  const small = await shrink(p.blob); if (!small) return null;
  await tx('readwrite', async (s, b) => { const m = await req(s.get(id)), q = await req(b.get(id)); if (m && q?.blob) { b.put({ ...q, small }); s.put({ ...m, bytes: q.blob.size + small.size }); } });
  return small;
}
// 저장한 뒤 기록을 고침: 읽은 그대로 저장했던 값이면 틀리게 읽은 것으로 다시 분류
// keys: 이번에 고친 칸. 접수 사진의 금액은 나중에 손님과 바뀔 수 있어 정산 사진에서만 봄
export async function fixShot(before, after, keys) {
  if (!shotsMode()) return;
  const mine = f => (f.rids ? f.rids.includes(before.id) : f.rid != null ? f.rid === before.id : !!before.order_no && f.no === before.order_no);
  for (const s of await all()) {
    const settle = s.screen === 'settlement', keysOf = settle ? ['order_no', 'sales', 'material', 'pay_method'] : s.screen === 'sms' ? ['phone'] : ['order_no', 'phone_last4', 'address']; let hit = false;
    if (keys.length === 1 && keys[0] === 'phone' && s.screen !== 'sms') continue; // 휴대폰번호만 바뀐 것은 문자 사진과만 상관있음
    for (const f of s.fields) {
      if (!mine(f) || !keys.includes(f.k) || !keysOf.includes(f.k)) continue;
      if (norm(f.saved) !== norm(before[f.k]) || norm(after[f.k]) === norm(f.saved)) continue; // 그 사이 다른 사진이나 사람이 바꾼 값
      if (f.typed || tight(f.read) === tight(f.saved)) { f.later = f.typed = true; f.kind = fieldKind({ ...f, saved: after[f.k] }); }
      f.saved = after[f.k] ?? null; hit = true;
    }
    let seen = false; // 한꺼번에 저장했던 노란 칸을 사람이 봄
    for (const f of s.fields) if (f.unseen && mine(f) && !(f.k === 'phone' && (!after.phone || after.check?.includes('phone')))) { // 휴대폰: 확인 표시가 남았으면 아직 안 본 것, 뒤 4자리가 바뀌어 저절로 지워진 것은 틀린 것이 아님
      if (f.k in after && norm(f.saved) === norm(before[f.k]) && norm(after[f.k]) !== norm(f.saved)) { f.saved = after[f.k]; f.typed = f.later = hit = true; }
      f.unseen = false; f.kind = fieldKind(f); seen = true; }
    const moved = (after.id !== before.id || after.order_no !== before.order_no) && s.fields.some(mine);
    if (!hit && !moved && !seen) continue;
    if (moved) for (const f of s.fields) if (mine(f)) { if (f.rids) { f.rids = f.rids.map(id => (id === before.id ? after.id : id)); continue; } f.no = after.order_no; if (f.rid != null) f.rid = after.id; }
    s.kind = classify(s.fields); if (hit) s.sent = 0;
    await tx('readwrite', async st => { const m = await req(st.get(s.id)); if (m) st.put({ ...m, fields: s.fields, kind: s.kind, sent: s.sent }); });
  }
}
async function limit(sum) {
  let max = await navigator.storage?.persisted?.().catch(() => false) ? MAX_BYTES : MAX_UNSAFE;
  const { quota, usage } = await navigator.storage?.estimate?.().catch(() => ({})) || {};
  if (quota) max = Math.min(max, sum + quota - usage - SPARE); // 남은 공간이 적으면 한도 전에도 지움
  return Math.max(0, max);
}
const lessFirst = (a, b) => !!b.sent - !!a.sent || (a.kind < b.kind ? 1 : a.kind > b.kind ? -1 : a.t - b.t);
// 오래된 것과 한도를 넘은 것을 지우고, 새 사진(rec)이 들어갈 자리를 만듦. 새 사진보다 덜 중요한 것만 지워서는 모자라면 false
async function prune(rec) {
  const now = Date.now(), drop = [];
  const keep = (await list()).filter(s => {
    const old = (s.sent && now - s.sent > SENT) || (!wanted(s) && now - s.t > HOLD);
    if (old) drop.push(s.id);
    return !old;
  }).sort(lessFirst);
  let sum = keep.reduce((n, s) => n + s.bytes, 0); const max = await limit(sum);
  while (sum > max && keep.length) { const s = keep.shift(); sum -= s.bytes; drop.push(s.id); }
  const less = keep.filter(s => s.id !== rec.id && lessFirst(s, rec) < 0), more = [];
  sum += rec.bytes - (keep.find(s => s.id === rec.id)?.bytes || 0);
  while (sum > max && less.length) { const s = less.shift(); sum -= s.bytes; more.push(s.id); }
  if (sum <= max) drop.push(...more);
  if (drop.length) await remove(drop);
  return sum <= max;
}
// 폰 공간이 모자라 기록이나 찍은 사진을 못 넣을 때: 모은 사진을 덜 중요한 것부터 절반 지움. 지웠으면 true (부르는 쪽이 될 때까지 되풀이)
// rec: 모으려는 새 사진이면 그보다 덜 중요한 것만 지움
export async function freeShots(rec) {
  let from;
  try { from = await list(); } catch (e) {
    // 공간이 모자라 예전 모음을 옮기지도 못함: 기록이 먼저이므로 통째로 지움
    if (rec || !['QuotaExceededError', 'AbortError'].includes(e?.name)) return false;
    return dropAll().then(() => true, () => false);
  }
  if (rec) from = from.filter(s => s.id !== rec.id && lessFirst(s, rec) < 0);
  from.sort(lessFirst); let need = from.reduce((n, s) => n + s.bytes, 0) / 2; const drop = [];
  for (const s of from) { if (need <= 0) break; need -= s.bytes; drop.push(s.id); }
  if (drop.length) await remove(drop);
  return drop.length > 0;
}
const dropAll = () => new Promise((res, rej) => { const r = indexedDB.deleteDatabase(DB); r.onsuccess = res; r.onerror = r.onblocked = () => rej(r.error || new Error('모은 사진을 지우지 못했어요')); });
export const clearShots = async () => { if (await exists()) await tx('readwrite', (s, b) => { s.clear(); b.clear(); }).catch(dropAll); };

/* ---------- 보내기 ---------- */
const shotTime = s => s.shotAt || s.t;
const dayOf = s => stamp(shotTime(s)).slice(0, 8);
export async function shotCount() {
  const list = await all(), w = list.filter(wanted);
  return { fresh: w.filter(s => !s.sent).length, sent: w.filter(s => s.sent).length, any: list.length };
}
// 보내기 창의 줄: 찍은 날마다, 안 보낸 것 먼저. [{ day: '20261227', sent, ids }]
export async function shotDays() {
  const days = new Map();
  for (const s of (await all()).filter(wanted)) {
    const k = (s.sent ? '0' : '1') + dayOf(s);
    if (!days.has(k)) days.set(k, { day: dayOf(s), sent: !!s.sent, ids: [] });
    days.get(k).ids.push(s.id);
  }
  return [...days].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(d => d[1]);
}
export async function markSent(ids) {
  const set = new Set(ids), t = Date.now();
  await tx('readwrite', async st => { for (const s of await req(st.getAll())) if (set.has(s.id)) st.put({ ...s, sent: t }); });
}
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dataUrl = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
const stamp = t => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
// 사진과 정보를 파일 하나로. 크롬 공유창은 zip을 못 보내므로 열어서 바로 볼 수 있는 HTML로 만듦
// A·B·C는 원본 그대로, 고친 것 없는 D는 줄여서 넣음 (사용자 결정 2026.12.27: 나눠 보내는 횟수를 줄임). onStep(담은 장수)
export async function bundle(ids, labels, onStep) {
  const want = new Set(ids), from = (await all()).filter(s => want.has(s.id)).sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : shotTime(a) - shotTime(b)));
  const parts = [], info = [], pick = []; let sum = 0;
  const spent = new Map(JSON.parse(localStorage.getItem('readTimes') || '[]').map(x => [x.key, `읽는 데 ${Math.round(x.all / 1000)}초`]));
  for (const s of from) {
    if (onStep?.(pick.length) === false) return null; // 고른 날짜가 바뀜
    const p = await photoOf(s.id); if (!p) continue;
    const small = s.kind === 'D' ? p.small || await keepSmall(s.id).catch(() => null) : null, blob = small || p.blob;
    if (pick.length && sum + blob.size > SEND_BYTES) break;
    pick.push(s); sum += blob.size;
    const { id, ...rest } = s, less = !!small, name = `${s.kind}_${stamp(shotTime(s))}_${id}${less ? '_small' : ''}.jpg`;
    info.push({ name, ...rest, small: less, bytes: blob.size });
    const val = v => (norm(v) ? esc(v) : '(없음)');
    const sms = s.screen === 'sms', why = sms && s.kind === 'Bx' && !s.fields.some(f => f.kind === 'Bx' && !f.why); // 문자 목록은 넣은 번호까지 모두 보임
    const rows = s.fields.filter(f => f.kind || (sms && f.read)).map(f => `<tr class="${f.kind}"><td>${f.no && s.screen === 'settlement' ? '#' + esc(f.no) + ' ' : ''}${esc(labels[f.k] || f.k)}</td><td>${val(f.read)}</td><td>${val(f.saved)}</td><td>${WHY[f.why] || (f.why && '기록에 안 넣음') || KINDS[f.kind] || '기록에 넣음'}${f.later ? ' (나중에 고침)' : ''}</td></tr>`).join('');
    parts.push(`<section><h2>${s.kind} · ${why ? '기록에 안 넣은 번호 있음' : KINDS[s.kind]}</h2><p>${esc([stamp(shotTime(s)), s.phone, s.engine, s.app, spent.get(s.key), less && '줄인 사진'].filter(Boolean).join(' · '))}</p>${rows ? `<table><tr><th>칸</th><th>읽은 값</th><th>저장한 값</th><th></th></tr>${rows}</table>` : ''}<img data-name="${name}" src="`, await dataUrl(blob), '"></section>\n');
  }
  if (!pick.length) return null;
  const phone = (await phoneInfo).split(' · ')[0].replace(/[^\w-]/g, '') || 'phone';
  const html = ['<!DOCTYPE html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>수리이력 모은 사진</title>',
    '<style>body{font:16px sans-serif;margin:16px}img{max-width:100%;max-height:90vh}table{border-collapse:collapse;margin:8px 0}td,th{border:1px solid #bbb;padding:6px}.A{background:#ffd9d9}.B,.Bx{background:#fff0b3}</style>\n',
    ...parts, `<script type="application/json" id="diag">${localStorage.getItem('diag') || '[]'}</script>`,
    // 사진마다 읽은 시간 (app.js noteTime, 모두 ms). key가 info의 key와 같으면 그 사진
    `<script type="application/json" id="times">${JSON.stringify({ phone: await phoneInfo, cores: navigator.hardwareConcurrency, ram: navigator.deviceMemory, reads: JSON.parse(localStorage.getItem('readTimes') || '[]') })}</script>`, '<script type="application/json" id="info">', JSON.stringify(info).replace(/</g, '\\u003c'), '</script></html>'];
  return { file: new File(html, `수리이력_사진_${phone}_${stamp(Date.now())}.html`, { type: 'text/html' }), ids: pick.map(s => s.id), count: pick.length };
}
