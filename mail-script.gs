// 수리이력 앱 → 내 Gmail로 엑셀 발송 (Google Apps Script 웹 앱)
// 설정 방법
//  1. https://script.google.com → 새 프로젝트 → 이 코드를 전부 붙여넣기
//  2. 아래 TOKEN을 나만 아는 문자로 바꾸기 (앱 설정의 '발송 비밀번호'와 같게)
//  3. 배포 → 새 배포 → 유형: 웹 앱 → 실행: 나 / 액세스: 모든 사용자 → 배포 → 권한 허용
//  4. 나온 웹 앱 주소(…/exec)를 앱 설정의 '자동 발송 주소'에 붙여넣기
// 메일은 내 구글 계정에서 나가고, 파일은 어디에도 저장되지 않음.

const TOKEN = '여기에-비밀번호';

function doPost(e) {
  try {
    const d = JSON.parse(e.postData.contents);
    if (TOKEN === '여기에-비밀번호' || d.token !== TOKEN) return out({ ok: false, error: '발송 비밀번호가 달라요' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.to || '')) return out({ ok: false, error: '받는 메일 주소를 확인해 주세요' });
    const blob = Utilities.newBlob(Utilities.base64Decode(d.b64),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', d.filename || '수리이력.xlsx');
    MailApp.sendEmail({ to: d.to, subject: d.subject || '수리이력', body: d.body || '', attachments: [blob] });
    return out({ ok: true, left: MailApp.getRemainingDailyQuota() });
  } catch (err) {
    return out({ ok: false, error: String(err) });
  }
}

function out(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
