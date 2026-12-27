// IndexedDB 저장소: records(오더 기록, 텍스트만 — 원본 사진은 저장하지 않음)
const DB_NAME = 'repair-history';
const DB_VER = 1;
let dbPromise;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const db = r.result;
      const s = db.createObjectStore('records', { keyPath: 'id', autoIncrement: true });
      s.createIndex('order_no', 'order_no');
      s.createIndex('phone_last4', 'phone_last4');
      s.createIndex('updated_at', 'updated_at');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbPromise;
}

const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

async function store(name, mode = 'readonly') {
  const db = await openDB();
  return db.transaction(name, mode).objectStore(name);
}

export async function saveRecord(rec) {
  if (rec.id == null) delete rec.id; // autoIncrement 위해 키 속성 제거
  return withRoom(() => putRecord(rec));
}
// 공간이 모자라면 모은 사진을 조금씩 지우며 들어갈 때까지 다시 함
async function withRoom(write) {
  for (;;) try { return await write(); } catch (e) { if (e?.name !== 'QuotaExceededError' || !await makeRoom?.().catch(() => false)) throw e; }
}
// 다 적힐 때까지 기다림 (공간이 모자라면 적는 도중이 아니라 끝에서 실패함)
async function putRecord(rec) {
  const s = await store('records', 'readwrite');
  return new Promise((res, rej) => {
    const t = s.transaction; let id;
    t.oncomplete = () => res(id); t.onabort = () => rej(t.error || new Error('폰에 저장하지 못했어요'));
    s.put(rec).onsuccess = e => { id = e.target.result; };
  });
}
let makeRoom = null; // 공간이 모자랄 때 덜 중요한 것을 지우는 함수 (기록이 가장 먼저)
export const onFull = fn => { makeRoom = fn; };

export async function getRecord(id) {
  return req((await store('records')).get(id));
}

export async function findByOrderNo(orderNo) {
  if (!orderNo) return null;
  return (await req((await store('records')).index('order_no').get(orderNo))) || null;
}

export async function searchByLast4(last4) {
  const list = await req((await store('records')).index('phone_last4').getAll(last4));
  return sortRecords(list);
}

export async function searchByOrderNo(orderNo) {
  const list = await req((await store('records')).index('order_no').getAll(orderNo));
  return sortRecords(list);
}

export async function recentRecords(limit = 20) {
  const idx = (await store('records')).index('updated_at');
  return new Promise((resolve, reject) => {
    const out = [];
    const cur = idx.openCursor(null, 'prev');
    cur.onsuccess = () => {
      const c = cur.result;
      if (!c || out.length >= limit) return resolve(out);
      out.push(c.value); c.continue();
    };
    cur.onerror = () => reject(cur.error);
  });
}

export async function allRecords() {
  return req((await store('records')).getAll());
}

// 두 기록을 하나로: 합친 기록을 저장하고 남는 기록을 지움. 한 번에 처리해서 중간에 끊겨도 한쪽만 바뀌지 않음
export function replaceRecords(rec, removeId) {
  return withRoom(async () => {
    const s = await store('records', 'readwrite');
    return new Promise((res, rej) => {
      s.transaction.oncomplete = () => res(rec.id); s.transaction.onabort = () => rej(s.transaction.error || new Error('폰에 저장하지 못했어요'));
      s.put(rec); s.delete(removeId);
    });
  });
}

export async function deleteRecord(rec) {
  return req((await store('records', 'readwrite')).delete(rec.id));
}

// 최신순: 방문일이 있으면 방문일, 없으면 처음 저장한 시각 기준
const sortKey = r => (r.visit_date ? Date.parse(r.visit_date + 'T12:00:00') : r.created_at || 0);
function sortRecords(list) {
  return list.sort((a, b) => sortKey(b) - sortKey(a));
}

// 예전 '처리결과'(result) 칸을 없애고 '비고'(remark)로 바꿈 (2026.12.24). 이미 저장된 처리결과는 버리지 않고 옮김:
// 조치내역이 비어 있으면 조치내역으로(완료 화면의 '조치내용'이 들어 있던 칸), 이미 있으면 비고 앞에 붙임
export function migrateRecord(r) {
  if (!('result' in r)) return false;
  const v = String(r.result ?? '').trim(); delete r.result;
  if (v && !r.action) r.action = v;
  else if (v && r.action !== v && !String(r.remark || '').includes(v)) r.remark = r.remark ? v + ' ' + r.remark : v;
  return true;
}
export async function migrateAll() {
  for (const r of await allRecords()) if (migrateRecord(r)) await saveRecord(r);
}
