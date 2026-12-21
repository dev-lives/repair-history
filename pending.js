// 지하주차장 등 인터넷이 없을 때 찍은 사진을 폰 안(IndexedDB)에 잠시 보관했다가, 연결되면 차례로 읽음.
// 기록 DB와 따로 둠 (기록 DB 구조를 건드리지 않으려고). 읽고 나면 지움.
const DB = 'rh-pending', STORE = 'photos';
function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode), s = t.objectStore(STORE); let out;
    Promise.resolve(fn(s)).then(v => { out = v; });
    t.oncomplete = () => { db.close(); res(out); }; t.onerror = () => { db.close(); rej(t.error); };
  });
}
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function keepPhoto(file) {
  // 원본 그대로(EXIF 촬영 시각 포함) 보관 → 나중에 읽을 때 정산일도 찍은 날로 잡힘
  const blob = new Blob([await file.arrayBuffer()], { type: file.type || 'image/jpeg' });
  return tx('readwrite', s => req(s.add({ blob, name: file.name || 'photo.jpg', lastModified: file.lastModified || Date.now(), t: Date.now() })));
}
export const pendingCount = () => tx('readonly', s => req(s.count())).catch(() => 0);
export async function pendingFiles() {
  const all = await tx('readonly', s => req(s.getAll())).catch(() => []);
  return all.sort((a, b) => a.lastModified - b.lastModified).map(p => {
    const f = new File([p.blob], p.name, { type: p.blob.type, lastModified: p.lastModified });
    f._pid = p.id; return f;
  });
}
export const dropPending = id => tx('readwrite', s => req(s.delete(id))).catch(() => {});
