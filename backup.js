// 백업(JSON 파일 만들기 → 메일 첨부 공유) / 복원(JSON 파일 읽어서 합치기)
import { allRecords, findByOrderNo, saveRecord } from './db.js';

const pad = n => String(n).padStart(2, '0');
const stamp = (d = new Date()) =>
  `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;

export async function makeBackupFile() {
  const records = await allRecords();
  const data = { app: 'repair-history', version: 1, exported_at: new Date().toISOString(),
                 count: records.length, records };
  const name = `수리이력_백업_${stamp()}.json`;
  const file = new File([JSON.stringify(data)], name, { type: 'application/json' });
  return { file, count: records.length };
}

// 1순위: 안드로이드 공유창으로 파일 첨부 → Gmail 선택하면 첨부된 상태로 메일 작성 화면이 열림
// 2순위(공유 미지원): 파일 다운로드 + 받는 사람이 채워진 메일 작성 화면 열기 (첨부는 직접)
export async function sendBackupByMail(email) {
  const { file, count } = await makeBackupFile();
  const subject = `[수리이력 백업] ${stamp()} (${count}건)`;
  const body = `수리이력 앱 백업 파일입니다. 총 ${count}건.\n복원: 앱 설정 → 백업 파일로 복원 → 이 첨부파일 선택`;

  if (navigator.canShare?.({ files: [file] })) {
    // 공유 인텐트로는 받는 사람을 미리 넣을 수 없어서 클립보드에 복사해 둠
    try { await navigator.clipboard.writeText(email); } catch {}
    try {
      await navigator.share({ files: [file], title: subject, text: body });
      return { method: 'share', count };
    } catch (err) {
      if (err.name === 'AbortError') return { method: 'cancel', count };
      // 공유 실패 시 아래 방식으로
    }
  }

  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement('a'), { href: url, download: file.name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  location.href = `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}` +
                  `&body=${encodeURIComponent(body + '\n\n※ 다운로드 폴더의 ' + file.name + ' 을 첨부해 주세요.')}`;
  return { method: 'download', count };
}

// 복원: 접수번호가 같으면 더 최근에 수정된 쪽을 남기고, 없는 기록은 새로 추가
export async function restoreFromFile(file) {
  const data = JSON.parse(await file.text());
  if (data?.app !== 'repair-history' || !Array.isArray(data.records)) {
    throw new Error('수리이력 백업 파일이 아니에요');
  }
  const existing = await allRecords();
  const byCreated = new Map(existing.map(r => [r.created_at, r]));
  let added = 0, updated = 0, skipped = 0;

  for (const inc of data.records) {
    const { id, ...rec } = inc; // 기기마다 id가 다를 수 있으니 버림
    const cur = (rec.order_no && await findByOrderNo(rec.order_no))
             || (!rec.order_no && byCreated.get(rec.created_at)) || null;
    if (!cur) { await saveRecord(rec); added++; continue; }
    if ((rec.updated_at || 0) > (cur.updated_at || 0)) {
      await saveRecord({ ...rec, id: cur.id }); updated++;
    } else skipped++;
  }
  return { added, updated, skipped, total: data.records.length };
}
