// 백업(JSON 파일 만들기, 보내기는 report.js) / 복원(JSON 파일 읽어서 합치기)
import { allRecords, findByOrderNo, saveRecord, migrateRecord } from './db.js';
import { loadCounts, putCounts } from './band.js';

const pad = n => String(n).padStart(2, '0');
const stamp = (d = new Date()) =>
  `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;

// 내용이 그대로인지 알아보는 짧은 값 (바뀐 것이 없으면 자동으로 또 보내지 않음)
function sigOf(records, counts) {
  const s = JSON.stringify([records, counts]); let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  return `${records.length}-${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}
export const backupSig = async () => sigOf(await allRecords(), loadCounts());

export async function makeBackupFile() {
  const records = await allRecords();
  const data = { app: 'repair-history', version: 1, exported_at: new Date().toISOString(),
                 count: records.length, records, order_counts: loadCounts() };
  const name = `수리이력_백업_${stamp()}.json`;
  const file = new File([JSON.stringify(data)], name, { type: 'application/json' });
  return { file, count: records.length, sig: sigOf(records, data.order_counts),
    subject: `[수리이력 백업] ${stamp()} (${records.length}건)`,
    body: `수리이력 앱 백업 파일입니다. 총 ${records.length}건.\n복원: 앱 설정 → 백업 파일로 복원 → 이 첨부파일 선택` };
}

// 복원: 접수번호가 같으면 더 최근에 수정된 쪽을 남기고, 없는 기록은 새로 추가
export async function restoreFromFile(file) {
  let data = null;
  try { data = JSON.parse(await file.text()); } catch { /* 아래에서 알림 */ }
  if (data?.app !== 'repair-history' || !Array.isArray(data.records) || data.records.some(r => !r || typeof r !== 'object')) {
    throw new Error('수리이력 백업 파일이 아니에요');
  }
  putCounts(data.order_counts, true);
  const existing = await allRecords();
  const byCreated = new Map(existing.map(r => [r.created_at, r]));
  let added = 0, updated = 0, skipped = 0;

  for (const inc of data.records) {
    const { id, ...rec } = inc; // 기기마다 id가 다를 수 있으니 버림
    migrateRecord(rec); // 예전 백업의 '처리결과' 옮기기
    const cur = (rec.order_no && await findByOrderNo(rec.order_no))
             || (!rec.order_no && byCreated.get(rec.created_at)) || null;
    if (!cur) { await saveRecord(rec); added++; continue; }
    if ((rec.updated_at || 0) > (cur.updated_at || 0)) {
      await saveRecord({ ...rec, id: cur.id }); updated++;
    } else skipped++;
  }
  return { added, updated, skipped, total: data.records.length };
}
