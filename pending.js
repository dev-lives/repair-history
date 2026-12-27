// 지하주차장 등 인터넷이 없을 때 찍은 사진을 폰 안(IndexedDB)에 잠시 보관했다가, 연결되면 차례로 읽음.
// 여러 장을 이어 찍은 사진도 저장할 때까지 여기 둠(앱이 닫혀도 남게). 읽은 값(read)도 같이 두어 다시 읽지 않음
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
    Promise.resolve(fn(s)).then(v => { out = v; }, () => {}); // 실패는 아래 onabort가 알림
    t.oncomplete = () => { db.close(); res(out); };
    t.onabort = () => { db.close(); rej(t.error || new Error('폰에 저장하지 못했어요')); }; // 저장 공간이 모자라면 onerror 없이 이것만 옴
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
    f._pid = p.id; f._read = p.read; return f;
  });
}
export async function pendingFile(id) { return (await pendingFiles()).find(f => f._pid === id) || null; }
// 읽은 결과를 사진 옆에 적어 둠 (그 사이 지운 사진이면 되살리지 않음)
export const keepRead = (id, read) => tx('readwrite', async s => { const p = await req(s.get(id)); if (p) s.put({ ...p, read: JSON.parse(JSON.stringify(read)) }); });
export const dropPending = id => tx('readwrite', s => req(s.delete(id))).catch(() => {});
