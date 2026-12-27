// 틀리게 읽은 사진 모으기 (사용자 요청 2026.12.27): 저장할 때 읽은 값과 저장한 값을 견줘 사진과 함께 폰 안에 둠. 설정에서 켠 폰에서만.
// 밖으로 나가는 것은 설정의 '모은 사진 보내기'를 눌렀을 때뿐
//  A 노란 표시 없이 틀림 / B 노란 표시이고 틀림 / C 노란 표시였지만 맞음 / D 고친 것 없음
// 기록 DB와 따로 둠 (기록 DB 구조를 건드리지 않으려고)
export const KINDS = { A: '표시 없이 틀림', B: '노란 표시, 틀림', C: '노란 표시, 맞음', D: '고친 것 없음' };
const DB = 'rh-shots', STORE = 'shots', DAY = 86400000;
const MAX_BYTES = 300e6; // 넘으면 덜 중요한 것(보낸 것 → D → C → B → A), 같은 것끼리는 오래된 것부터 지움
const HOLD = 7 * DAY;    // '확인이 필요했던 사진만'일 때도 D를 잠깐 둠: 저장한 뒤 상세에서 고치면 A가 되므로
const SENT = 30 * DAY;   // 보낸 사진을 지우기까지
const SEND_BYTES = 34e6; // 한 번에 보낼 양. 크롬 공유창은 합쳐서 50MB까지이고 글자로 바꾸면 1.34배가 됨

const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
function open() {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
  return req(r);
}
async function tx(mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode); let out;
    Promise.resolve(fn(t.objectStore(STORE))).then(v => { out = v; }, () => {}); // 실패는 아래 onabort가 알림
    t.oncomplete = () => { db.close(); res(out); };
    t.onabort = () => { db.close(); rej(t.error || new Error('폰에 저장하지 못했어요')); };
  });
}
const all = () => tx('readonly', s => req(s.getAll())).catch(() => []);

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
function fieldKind({ k, read, saved, yellow, typed, later }) {
  const r = norm(read), s = norm(saved), same = tight(read) === tight(saved);
  if (yellow && !r && !s) return 'B'; // 못 읽은 채로 저장
  if (typed && !same && (r ? !((LONG.has(k) && s.includes(r)) || (later && k === 'address' && added(r, s))) : yellow)) return yellow ? 'B' : 'A';
  return yellow && r && same ? 'C' : '';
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
  const kind = classify(log.fields), blob = new Blob([await file.arrayBuffer()], { type: file.type || 'image/jpeg' });
  const rec = { ...JSON.parse(JSON.stringify(log)), kind, blob, bytes: blob.size, t: Date.now(), shotAt: file.lastModified || null, phone: await phoneInfo, sent: 0 };
  const same = rec.key && (await all()).find(s => s.key === rec.key); // 같은 사진을 다시 읽어 저장했으면 새 결과로 바꿈
  if (same) rec.id = same.id;
  await prune(rec.bytes);
  await tx('readwrite', s => req(s.put(rec)));
}
// 저장한 뒤 기록을 고침: 읽은 그대로 저장했던 값이면 틀리게 읽은 것으로 다시 분류
// keys: 이번에 고친 칸. 접수 사진의 금액은 나중에 손님과 바뀔 수 있어 정산 사진에서만 봄
export async function fixShot(before, after, keys) {
  if (!shotsMode() || !before.order_no) return;
  for (const s of await all()) {
    const settle = s.screen === 'settlement'; let hit = false;
    for (const f of s.fields) {
      if (f.no !== before.order_no || !keys.includes(f.k) || !(settle ? ['order_no', 'sales', 'material', 'pay_method'] : ['order_no', 'phone_last4', 'address']).includes(f.k)) continue;
      if (norm(f.saved) !== norm(before[f.k]) || norm(after[f.k]) === norm(f.saved)) continue; // 그 사이 다른 사진이나 사람이 바꾼 값
      if (f.typed || tight(f.read) === tight(f.saved)) { f.later = f.typed = true; f.kind = fieldKind({ ...f, saved: after[f.k] }); }
      f.saved = after[f.k] ?? null; hit = true;
    }
    const moved = after.order_no && after.order_no !== before.order_no && s.fields.some(f => f.no === before.order_no);
    if (!hit && !moved) continue;
    if (moved) for (const f of s.fields) if (f.no === before.order_no) f.no = after.order_no;
    s.kind = classify(s.fields); if (hit) s.sent = 0;
    await tx('readwrite', async st => { if (await req(st.get(s.id))) st.put(s); });
  }
}
async function prune(add = 0) {
  const now = Date.now(), list = await all(), drop = [];
  let keep = list.filter(s => {
    const old = (s.sent && now - s.sent > SENT) || (!wanted(s) && now - s.t > HOLD);
    if (old) drop.push(s.id);
    return !old;
  });
  let sum = keep.reduce((n, s) => n + s.bytes, add);
  keep.sort((a, b) => !!b.sent - !!a.sent || (a.kind < b.kind ? 1 : a.kind > b.kind ? -1 : a.t - b.t));
  while (sum > MAX_BYTES && keep.length) { const s = keep.shift(); sum -= s.bytes; drop.push(s.id); }
  if (drop.length) await tx('readwrite', s => { for (const id of drop) s.delete(id); });
}
export const clearShots = () => tx('readwrite', s => req(s.clear()));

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
// 사진과 정보를 파일 하나로. 크롬 공유창은 zip을 못 보내므로 열어서 바로 볼 수 있는 HTML로 만듦 (사진은 원본 그대로 들어 있음)
export async function bundle(ids, labels) {
  const want = new Set(ids), from = (await all()).filter(s => want.has(s.id)).sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : shotTime(a) - shotTime(b)));
  const pick = []; let sum = 0;
  for (const s of from) { if (pick.length && sum + s.bytes > SEND_BYTES) break; pick.push(s); sum += s.bytes; }
  if (!pick.length) return null;
  const parts = [], info = [];
  for (const s of pick) {
    const { blob, id, ...rest } = s, name = `${s.kind}_${stamp(shotTime(s))}_${id}.jpg`;
    info.push({ name, ...rest });
    const val = v => (norm(v) ? esc(v) : '(없음)');
    const rows = s.fields.filter(f => f.kind).map(f => `<tr class="${f.kind}"><td>${f.no && s.screen === 'settlement' ? '#' + esc(f.no) + ' ' : ''}${esc(labels[f.k] || f.k)}</td><td>${val(f.read)}</td><td>${val(f.saved)}</td><td>${KINDS[f.kind]}${f.later ? ' (나중에 고침)' : ''}</td></tr>`).join('');
    parts.push(`<section><h2>${s.kind} · ${KINDS[s.kind]}</h2><p>${esc([stamp(shotTime(s)), s.phone, s.engine, s.app].filter(Boolean).join(' · '))}</p>${rows ? `<table><tr><th>칸</th><th>읽은 값</th><th>저장한 값</th><th></th></tr>${rows}</table>` : ''}<img data-name="${name}" src="`, await dataUrl(blob), '"></section>\n');
  }
  const phone = (await phoneInfo).split(' · ')[0].replace(/[^\w-]/g, '') || 'phone';
  const html = ['<!DOCTYPE html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>수리이력 모은 사진</title>',
    '<style>body{font:16px sans-serif;margin:16px}img{max-width:100%;max-height:90vh}table{border-collapse:collapse;margin:8px 0}td,th{border:1px solid #bbb;padding:6px}.A{background:#ffd9d9}.B{background:#fff0b3}</style>\n',
    ...parts, '<script type="application/json" id="info">', JSON.stringify(info).replace(/</g, '\\u003c'), '</script></html>'];
  return { file: new File(html, `수리이력_사진_${phone}_${stamp(Date.now())}.html`, { type: 'text/html' }), ids: pick.map(s => s.id), count: pick.length };
}
