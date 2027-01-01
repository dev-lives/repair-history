import { onFull, saveRecord, replaceRecords, getRecord, findByOrderNo, searchByLast4,
         deleteRecord, allRecords, searchByOrderNo, migrateAll } from './db.js';
import { prepareImage } from './image.js';
import { verifyAddress, splitAddress, editDist, otherBuilding } from './juso.js';
import { checkPhoto, MIN_PX, MIN_SHARP, MIN_STEEP } from './capture.js';
import { extract, parseAmount } from './ai.js';
import { useNow } from './usage.js';
import { attachVoice, stopVoice } from './voice.js';
import { correctSymptom, symptomVocab, addrSim, usualAmount, applyCall } from './ocr-parse.js';
import { monthStats, useBand, earnOf, salesOf, isSettled, recordTime as _rt, settleTime as settleTimeOf } from './stats.js';
import { matchSms } from './sms.js';
import { shotDate, today, addDay, settleNext } from './shot.js';
import { learn, applyLearned, learnedCount, clearLearned } from './learn.js';
import { keepPhoto, pendingCount, pendingFiles, dropPending, keepRead, pendingFile } from './pending.js';
import { shotsMode, addShot, fixShot, clearShots, shotCount, shotDays, markSent as markShotsSent, bundle, freeShots } from './shots.js';
import * as pp from './pp.js'; // 배포 직후 옛 pp.js가 와도 켜지게 이름을 짚어 불러오지 않음
import * as backup from './backup.js';
import { reportMonths, monthData, buildMonthReport, shareReport, shareFile, downloadFile, sendReportByScript, sendFileByScript, openMailCompose, composeFile, MAIL_SCRIPT } from './report.js';
const { makeBackupFile, restoreFromFile, backupSig } = backup; // backupSig는 2026.12.27-20에 생김: 배포 직후 옛 backup.js와 섞여도 켜지게

const APP_VERSION = '2027.01.01-1'; // 앱을 고칠 때마다 올림 (설정 화면 맨 아래에 표시). index.html과 함께 tools/set_version.py로 바꿈
/* 배포 직후 몇 분은 서버가 옛 index.html과 새 app.js를 섞어 줄 수 있음 (2026.12.27-6에서 새 칸을 못 찾아 시작이 멈췄음)
   → 버전이 다르면 새로 받고, 그래도 섞여 있으면 없는 칸은 빈 칸으로 대신해 앱은 켜지게 함 */
const MIXED = document.documentElement.dataset.v !== APP_VERSION;
const fresh = { get() { try { return Number(sessionStorage.getItem('fresh') || 0); } catch { return 9; } }, set(n) { try { n ? sessionStorage.setItem('fresh', n) : sessionStorage.removeItem('fresh'); } catch {} } }; // 다시 받은 횟수. 셀 수 없으면 다시 받지 않음
if (MIXED && navigator.onLine && fresh.get() < 2) {
  const n = fresh.get() + 1; fresh.set(n);
  if (fresh.get() === n) {
    location.replace(`${location.pathname}?r=${Date.now()}`);
    await new Promise(r => setTimeout(r, 8000)); // 다시 여는 동안 멈춰 있음
    window.stop(); // 못 열었으면 그만두고 그대로 켬 (쓰는 도중에 뒤늦게 다시 열리면 고른 사진이 사라짐)
  }
}
if (/[?&](r|lanes)=/.test(location.search)) history.replaceState(history.state, '', location.pathname + location.hash); // 다시 연 화면: 주소를 원래대로
const $ = s => document.querySelector(s) || (MIXED && /^#\w+$/.test(s) ? document.createElement('input') : null);
// memo는 AI가 채우지 않는 기사 직접 입력 항목
onFull(() => freeShots()); // 폰 공간이 모자라면 모은 사진을 지우고 기록을 넣음
const FIELDS = ['settle_seen', 'order_no', 'phone_last4', 'address', 'tech_address', 'symptom', 'remark', 'action', 'call_type', 'sales', 'vat', 'amount', 'material',
                'pay_method', 'visit_date', 'memo'];
const LABELS = { order_no: '접수번호', phone_last4: '전화 뒤4', address: '주소', symptom: '증상',
  tech_address: '기사 입력 주소', call_type: '콜 구분', remark: '비고', action: '조치내역', sales: '매출', vat: '부가세', amount: '처리금액', material: '자재금액', pay_method: '결제', visit_date: '방문일', memo: '메모', settle_seen: '정산일', phone: '고객 휴대폰' };
// 새로 읽은 값이 기존 값을 덮어쓰는 항목 (나머지는 빈 칸일 때만 채움)
const OVERWRITE = new Set(['tech_address', 'remark', 'action', 'sales', 'vat', 'amount', 'material', 'pay_method']);
const MONEY = new Set(['sales', 'vat', 'amount', 'material']);

// 취소된 오더인지 (예전 기록은 status만 'canceled'일 수 있음)
const isCanceledRec = r => r.canceled === true || r.status === 'canceled';
// 상태: 취소 표시가 우선, 그다음 조치내역·금액이 있으면 완료 (비고는 방문 전에도 적으므로 상태를 바꾸지 않음)
function computeStatus(r) {
  if (r.canceled) return 'canceled';
  return r.action || r.amount != null ? 'complete' : 'received';
}

const settings = {
  get apiKey() { return localStorage.getItem('apiKey') || ''; },
  get model() { return localStorage.getItem('model') || 'claude-sonnet-5-5'; },
  get engine() { return localStorage.getItem('engine') || 'auto'; }, // auto | claude | ocr
};

// 확인 화면 상태: { mode: 'capture'|'edit', blob, extracted, target(기존 기록 or null) }
let pending = null;

/* ---------- 화면 전환 (안드로이드 뒤로가기 지원) ---------- */
const VIEWS = ['viewHome', 'viewConfirm', 'viewDetail', 'viewSettings', 'viewBatch', 'viewMulti', 'viewMonth', 'viewSend'];
// 아래 메뉴 4칸으로 오가는 화면
const TABS = ['viewHome', 'viewMonth', 'viewSend', 'viewSettings'];
let shownAt = 0; // 지금 화면이 그려진 때. 그 전에 누른 것이 늦게 도착해 새 화면의 저장을 누르지 않게
// 여러 장 목록을 보는 중인지 적어 둠: 메모리가 모자라 크롬이 앱을 다시 열면 첫 화면이 아니라 목록으로 돌아감
const markMulti = on => { try { on ? localStorage.setItem('multiOpen', Date.now()) : localStorage.removeItem('multiOpen'); } catch {} };
// 앱이 다시 열린 일 등을 최근 20개만 적어 둠 (고객 정보 없음). 모은 사진을 보낼 때 같이 담김
function diag(what) { try { localStorage.setItem('diag', JSON.stringify([...JSON.parse(localStorage.getItem('diag') || '[]'), { t: Date.now(), app: APP_VERSION, what }].slice(-20))); } catch {} }
function show(view, byBack) {
  shownAt = performance.now(); requestAnimationFrame(() => { shownAt = performance.now(); });
  if (view === 'viewMulti') markMulti(true); else if (TABS.includes(view)) markMulti(false);
  stopVoice(); // 말로 입력을 켠 채 화면을 옮기면 멈춤 (앞 오더의 메모가 다음 오더에 들어갔음)
  closeOther?.();
  if (!byBack && ['viewConfirm', 'viewBatch', 'viewMulti'].some(v => !$('#' + v).hidden)) guardTap();
  if (view !== 'viewConfirm' && view !== 'viewBatch') openPhoto = null; // 뒤로가기로 나온 사진은 보관함에 남김
  for (const v of VIEWS) $('#' + v).hidden = v !== view;
  $('#actionBar').hidden = view !== 'viewHome';
  document.body.classList.toggle('saving', ['viewConfirm', 'viewBatch', 'viewMulti'].includes(view)); // 저장 화면에서는 설치 띠를 숨김
  const tab = TABS.includes(view);
  $('#tabBar').hidden = !tab;
  document.body.classList.toggle('tabs', tab);
  document.body.classList.toggle('act', view === 'viewHome');
  document.querySelectorAll('#tabBar [data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === view));
  if (view === 'viewMulti') { for (const it of multi) if (it.view?.sms) it.view = null; drawMulti(); } // 문자: 다녀온 사이 고친 번호와 다시 맞춰 봄
  window.scrollTo(0, 0);
}
// 뒤로가기 기록: 첫 화면에서 몇 칸 들어왔는지(d)를 같이 적어 둠 → 저장·취소하면 그만큼 되돌려, 뒤로가기로 방금 나온 화면이 다시 열리지 않게
const pushView = st => history.pushState({ ...st, d: (history.state?.d || 0) + 1 }, '');
const replaceView = st => history.replaceState({ ...st, d: history.state?.d || 0 }, '');
let unwinding = null; // 되돌리는 중(잠깐)이면 끝날 때 풀리는 약속
function unwindHome() {
  const d = history.state?.d || 0;
  if (unwinding) return;
  if (!d) { replaceView({ view: 'viewHome' }); return; }
  unwinding = new Promise(done => {
    const end = () => { clearTimeout(t); removeEventListener('popstate', stop, true); unwinding = null; done(); };
    // 화면은 이미 첫 화면이라 아래 popstate 처리는 건너뜀. 브라우저가 예전에 내려 보던 자리로 옮기므로 다시 맨 위로 (기사순익·검색 칸이 바로 보이게)
    const top = () => { if (!$('#viewHome').hidden) scrollTo(0, 0); };
    let hold;
    const free = () => { clearTimeout(hold); ['scroll', 'pointerdown', 'wheel'].forEach(n => removeEventListener(n, n === 'scroll' ? top : free, true)); };
    const stop = e => {
      e.stopImmediatePropagation(); end();
      addEventListener('scroll', top, true); addEventListener('pointerdown', free, true); addEventListener('wheel', free, true); // 손을 대면 바로 그만둠
      top(); hold = setTimeout(() => { top(); free(); }, 400);
    };
    const t = setTimeout(end, 1000);
    addEventListener('popstate', stop, true);
  });
  history.go(-d);
}
/* 두 번 톡 친 두 번째 누름은 무시: 저장 버튼 자리에 새로 나온 버튼(같은 고객·아래 메뉴)이 눌리지 않게.
   같은 자리(40px 안)만 막아서 다른 버튼은 바로 눌림 */
let lastTap = null, tapGuard = null;
const guardTap = () => { if (lastTap && performance.now() - lastTap.t < 1500) tapGuard = { ...lastTap, until: performance.now() + 600 }; };
document.addEventListener('click', e => {
  if (!e.isTrusted || !e.detail) return;
  if (tapGuard && performance.now() < tapGuard.until && Math.hypot(e.clientX - tapGuard.x, e.clientY - tapGuard.y) < 40) { e.preventDefault(); e.stopImmediatePropagation(); return; }
  if (e.timeStamp < shownAt && e.target.closest('#viewConfirm > .row, #viewBatch > .row, #viewMulti > .row')) { e.preventDefault(); e.stopImmediatePropagation(); return; }
  tapGuard = null; // 다른 곳을 눌렀으면 두 번 톡이 아님
  lastTap = { x: e.clientX, y: e.clientY, t: performance.now() };
}, true);
async function go(view, extra = {}) {
  if (unwinding) await unwinding;
  pushView({ view, ...extra });
  show(view);
}
// 메뉴 화면으로 이동: 홈에서 가면 기록을 쌓고(뒤로가기 = 홈), 메뉴끼리는 바꿔치기(뒤로가기 한 번에 홈)
async function goTab(view, extra = {}) {
  if (unwinding) await unwinding;
  const cur = history.state?.view || 'viewHome';
  if (view === 'viewHome') { if (cur !== 'viewHome' && TABS.includes(cur)) history.back(); else backToHome(); return; }
  if (cur === view) { replaceView({ view, ...extra }); show(view); return; }
  if (TABS.includes(cur) && cur !== 'viewHome') replaceView({ view, ...extra }); else pushView({ view, ...extra });
  show(view);
}
window.addEventListener('popstate', async e => {
  const st = e.state || { view: 'viewHome' };
  // 목록에서 연 사진에서 뒤로 갔는데 목록을 건너뛰고 첫 화면이 나오면 목록을 다시 엶 (남은 사진을 놓치지 않게)
  if (openPhoto?.item && multi.length && st.view === 'viewHome' && !st.tray && (!$('#viewConfirm').hidden || !$('#viewBatch').hidden)) { diag('목록을 건너뜀'); pushView({ view: 'viewMulti' }); show('viewMulti', true); return; }
  if (!st.tray) { // 사진 모으는 창은 뒤로가기로 닫힘
    if (!$('#tray').hidden) {
      // 새로 찍은 사진을 확인하는 중이면 창을 닫지 않고 그 사진도 같이 모음
      if (!$('#busy').hidden || !$('#retake').hidden) { pushView({ view: 'viewHome', tray: true }); if (!$('#retake').hidden) $('#retake .rtAnyway').click(); return; }
      $('#tray').hidden = true; holdShots(tray.map(t => t.file));
    }
    tray = [];
  }
  if (!st.shots) { $('#shotSheet').hidden = true; shotSel = null; } else if ($('#shotSheet').hidden) { history.back(); return; } // 사진 보내기 창
  // 설명서를 열면 기록을 하나 쌓음 → 뒤로가기·닫기는 설명서만 닫고 보던 화면(스크롤 포함)은 그대로
  if (st.manual) { $('#manualView').hidden = false; return; }
  if (!$('#manualView').hidden) { $('#manualView').hidden = true; if (!$('#' + st.view).hidden) { scrollTo(0, manualY); return; } }
  // 상세에서 쓰던 메모·번호·정산일이 있으면 묻고 나감
  if (!$('#viewDetail').hidden && detailDraft?.dirty() && confirm('쓰던 내용을 저장할까요?\n취소를 누르면 저장하지 않고 나가요.')) {
    if (!await detailDraft.save()) { pushView({ view: 'viewDetail', id: detailDraft.id }); return; } // 번호가 틀리면 그대로 머묾
  }
  detailDraft = null;
  if (st.view === 'viewDetail' && st.id != null) renderDetail(st.id);
  if (st.view === 'viewMulti' && !multi.length) { backToHome(); return; } // 다 저장한 뒤 앞으로가기
  if (st.view === 'viewHome') refreshHome();
  show(st.view, true);
  // 상세에서 돌아오면 목록을 다시 그리고(고친 내용 반영) 보던 자리로
  if (st.view === 'viewMonth') renderMonth(st.month || monthView.month).then(() => { scrollTo(0, monthView.y); fitSheet(); const sh = $('#sheet'); if (sh) { sh.scrollLeft = monthView.sx; sh.scrollTop = monthView.sy; } });
});

/* ---------- 사용 설명서 (앱 안에서 열기) ---------- */
let manualY = 0;
async function openManual(hash = '') {
  if (unwinding) await unwinding;
  const v = $('#manualView'), old = $('#manualFrame');
  // 매번 새 칸을 만들어야 설명서 안 이동이 앱의 뒤로가기 기록에 섞이지 않음
  const f = old.cloneNode(); f.src = 'manual/?app=1' + (hash ? '#' + hash : ''); old.replaceWith(f);
  if (v.hidden) { manualY = scrollY; pushView({ ...(history.state || { view: 'viewHome' }), manual: true }); }
  v.hidden = false;
}
const closeManual = () => { if (!$('#manualView').hidden) history.back(); };
$('#btnManual').onclick = () => openManual();
$('#btnManualClose').onclick = closeManual;
document.addEventListener('click', e => {
  const a = e.target.closest('a[data-manual]'); if (!a) return;
  e.preventDefault(); e.stopPropagation();
  openManual((a.getAttribute('href').split('#')[1]) || '');
}, true);
window.addEventListener('message', e => { if (e.origin === location.origin && e.data === 'closeManual') closeManual(); });

/* ---------- 공통 UI ---------- */
let toastTimer;
// 처리 안 된 오류는 화면 아래에 이유를 띄움 (버튼이 아무 반응 없이 멈춘 것처럼 보이지 않게)
window.addEventListener('error', e => toast(`오류: ${e.message}`, 6000));
window.addEventListener('unhandledrejection', e => toast(`오류: ${e.reason?.message || e.reason}`, 6000));

function toast(msg, ms = 2500) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}
function busy(on, text) {
  $('#busy').hidden = !on;
  if (text) $('#busyText').textContent = text;
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const won = n => (n == null ? '' : '₩' + Number(n).toLocaleString('ko-KR'));
const empty = v => v == null || v === '';
// 저장 시각 표시용: 26.12.03 21:56
const fmtDate = ms => {
  if (!ms) return '';
  const d = new Date(ms), p = n => String(n).padStart(2, '0');
  return `${String(d.getFullYear()).slice(2)}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/* ---------- 입력: 촬영 / 캡처 불러오기 ---------- */
// 촬영: 폰 기본 카메라 앱. (앱 안 카메라는 브라우저가 렌즈 전환·가까운 거리 초점을 못 해서 기본 카메라보다
// 사진이 나빴음 → 2026.12.13 되돌림. 대신 찍힌 사진을 검사해서 글자가 작거나 흐리면 다시 찍게 안내)
$('#btnCamera').onclick = () => $('#fileCamera').click();
$('#btnGallery').onclick = () => $('#fileGallery').click();
$('#fileCamera').addEventListener('change', async e => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  if (!navigator.onLine && $('#tray').hidden) { keepCopy(file); return keepForLater([file]); } // 지하 등: 보관했다가 연결되면 읽음
  busy(true, '사진 확인 중…');
  const m = await checkPhoto(file).catch(() => null);
  busy(false);
  // 업무폰 화면을 못 찾았거나, 폭이 900px 안 되거나, 흐리면 다시 찍기를 권함 (그래도 쓰기 가능)
  // 반사(glare): 정상 사진 49장 모두 0, 반사 사진 0.054 이상 → 0.03부터 안내. 어두움(dark): 정상 186 이상, 밤 차 안 60 안팎
  const dark = m && m.dark < 110;
  const shaken = m && ((m.steep != null && m.steep < MIN_STEEP) || (m.steepX != null && m.steepX < MIN_STEEP - 0.075));
  const why = !m ? null
    : !m.found ? '사진에서 업무폰 화면을 찾지 못했어요.'
    : m.px < MIN_PX ? '업무폰 화면이 작게 찍혔어요. 글자를 못 읽을 수 있어요.'
    : m.glare >= 0.03 ? '화면에 빛이 반사돼 하얗게 뜬 곳이 있어요. 그 부분 글자는 못 읽어요.'
    : m.sharp < MIN_SHARP ? (dark ? '어두워서 사진이 흔들렸어요. 글자를 못 읽을 수 있어요.' : '사진이 흐려요(초점·흔들림). 글자를 못 읽을 수 있어요.')
    : shaken ? '찍을 때 손이 흔들려 글자가 번졌어요. 접수번호나 주소를 못 읽을 수 있어요.' : null;
  const tip = !m ? '' : m.glare >= 0.03 && m.found && m.px >= MIN_PX ? '폰을 조금 기울이거나 몸으로 빛을 가리고 찍어 주세요. (차 안이면 햇빛 반대쪽으로)'
    : dark ? '업무폰 밝기를 올리고, 밤 차 안이면 실내등을 켠 뒤 폰을 고정해서 찍어 주세요.' : shaken ? '팔꿈치를 몸에 붙이고, 찍고 나서 1초쯤 그대로 있어 주세요.' : '';
  if (why && await askRetake(why, m, tip)) return $('#fileCamera').click();
  keepCopy(file);
  // 목록을 보는 중이면 목록에 더하고, 아니면 읽지 않고 모아 둠: 업무폰 화면을 넘기며 이어 찍은 뒤 한꺼번에 읽음 (사용자 요청 2026.12.27)
  if (reading.size || !$('#viewMulti').hidden) return openMulti([file]);
  putTray([file], true);
});
// 설정에서 켠 경우에만: 찍은 원본을 다운로드 폴더에 남김 (웹 앱은 갤러리 폴더에 바로 못 넣음). 다시 찍기로 버린 사진과 불러온 사진은 안 남김
// 크롬은 화면을 누른 뒤 첫 다운로드는 묻지 않으므로 찍을 때마다 한 장씩 받음
const copyNames = new Set();
async function keepCopy(file) {
  if (localStorage.getItem('keepShots') !== '1') return;
  const d = new Date((await shotDate(file)).t), p = n => String(n).padStart(2, '0');
  const base = `수리이력_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  let name = base; for (let n = 2; copyNames.has(name); n++) name = `${base}_${n}`; // 이름이 같으면 크롬이 다시 받을지 물음
  copyNames.add(name);
  downloadFile(new File([file], `${name}.jpg`, { type: file.type || 'image/jpeg' }));
}
// 찍거나 고른 사진을 아래 창(#tray)에 모아 두고, 더 찍거나 고르거나 뺀 뒤 한꺼번에 읽음.
// 삼성 '갤러리'처럼 한 번에 한 장만 넘겨주는 앱이 있어서(multiple을 무시함) 앱 쪽에서 여러 번 고른 것을 모음 (2026.12.26-4)
let tray = []; // { file, key, pid(찍은 사진을 폰 안에 넣은 번호) }
let trayCam = false; // 찍은 사진을 모으는 중 (아니면 불러오기)
let trayAdding = 0, trayBusy = Promise.resolve(), thumbBusy = Promise.resolve(); // 고른 순서대로 하나씩 담고 그리기
$('#fileGallery').addEventListener('change', e => {
  const files = [...(e.target.files || [])];
  e.target.value = ''; // 같은 파일 다시 선택 가능하게
  if (!files.length) return;
  if (!navigator.onLine && $('#tray').hidden) return keepForLater(files);
  putTray(files, false);
});
function putTray(files, cam) {
  if ($('#tray').hidden) {
    tray = []; $('#trayList').textContent = '';
    trayCam = cam; $('#btnTrayMore').textContent = cam ? '📷 이어 찍기' : '➕ 사진 더 고르기';
    $('#tray').hidden = false;
    pushView({ view: 'viewHome', tray: true }); // 뒤로가기 = 이 창만 닫기
  }
  $('#btnTrayRead').disabled = true; // 다 담기 전에 읽기를 눌러 빠지는 사진이 없게
  trayAdding++;
  trayBusy = trayBusy.then(() => addToTray(files)).finally(() => { trayAdding--; updateTray(); });
}
async function addToTray(files) {
  const added = [];
  for (const file of files) {
    // 같은 사진을 두 번 고르면 한 장만 (크기가 같은 것끼리만 내용 비교)
    const same = trayCam ? [] : tray.filter(t => t.file.size === file.size);
    if (same.length) {
      const key = await photoKey(file);
      let dup = false;
      for (const t of same) { t.key ??= await photoKey(t.file); if (key && t.key === key) dup = true; }
      if ($('#tray').hidden) return;
      if (dup) continue;
    }
    const item = { file, key: null }, box = document.createElement('div');
    // 찍은 사진은 다른 데 없으므로 폰 안에 넣어 둠: 카메라를 여는 동안 앱이 닫혀도 홈에서 이어서 읽음
    if (trayCam) { file._cam = true; await keepItem(item); file._pid = item.pid; if ($('#tray').hidden) return holdShots([file]); }
    box.className = 'thumb';
    box.innerHTML = '<canvas></canvas><button type="button" aria-label="이 사진 빼기">✕</button>';
    box.querySelector('button').onclick = () => { tray = tray.filter(t => t !== item); box.remove(); updateTray(); if (item.pid) dropPending(item.pid); };
    tray.push(item); added.push([item, box]);
    $('#trayList').append(box);
  }
  updateTray();
  $('#trayList').scrollTop = $('#trayList').scrollHeight;
  thumbBusy = thumbBusy.then(() => drawThumbs(added));
}
// 미리보기는 한 장씩 작게 (큰 사진 여러 장을 한꺼번에 펼치면 폰 메모리가 모자람)
async function drawThumbs(added) {
  for (const [item, box] of added) {
    if ($('#tray').hidden) return;
    if (!tray.includes(item)) continue;
    try {
      const bmp = await createImageBitmap(item.file, { imageOrientation: 'from-image', resizeWidth: 240 });
      const c = box.querySelector('canvas'); c.width = bmp.width; c.height = bmp.height;
      c.getContext('2d').drawImage(bmp, 0, 0); bmp.close();
    } catch { /* 미리보기만 빈칸, 읽을 때 다시 알림 */ }
  }
}
function updateTray() {
  $('#trayCount').textContent = `사진 ${tray.length}장`;
  $('#btnTrayRead').textContent = `${tray.length}장 읽기`;
  $('#btnTrayRead').disabled = !tray.length || trayAdding > 0;
}
// 창을 닫음: 쌓아 둔 뒤로가기 기록도 같이 지움
const closeTray = () => new Promise(done => { $('#tray').hidden = true; addEventListener('popstate', done, { once: true }); history.back(); });
$('#btnTrayMore').onclick = () => $(trayCam ? '#fileCamera' : '#fileGallery').click();
$('#btnTrayCancel').onclick = async () => {
  if ($('#tray').hidden || (trayCam && tray.length && !confirm(`찍은 사진 ${tray.length}장을 지울까요?`))) return;
  const pids = tray.map(t => t.pid).filter(Boolean);
  await closeTray();
  for (const id of pids) await dropPending(id);
  refreshPendingNudge();
};
$('#btnTrayRead').onclick = async () => {
  if ($('#tray').hidden || !tray.length) return;
  const files = tray.map(t => t.file).sort((x, y) => (x.lastModified || 0) - (y.lastModified || 0));
  await closeTray();
  if (!navigator.onLine) return keepForLater(files);
  if (files.length === 1 && !reading.size) return readOne(files[0], trayCam);
  if (needKey()) return holdShots(files);
  // 이미 저장한 사진은 한 번만 묻고 뺌
  busy(true, '사진 확인 중…');
  const seen = seenPhotos(), old = new Set();
  if (Object.keys(seen).length) for (const f of files) if (seen[await photoKey(f)]) old.add(f);
  busy(false);
  const list = old.size && confirm(`${old.size}장은 이미 저장한 사진이에요. 빼고 읽을까요?`) ? files.filter(f => !old.has(f)) : files;
  for (const f of files) if (f._pid && !list.includes(f)) await dropPending(f._pid);
  if (!list.length) return toast('같은 사진이라 건너뛰었어요');
  await openMulti(list);
};

// 저장 공간이 모자라 폰 안에 못 넣은 촬영 사진은 앱이 떠 있는 동안이라도 들고 있어 홈에서 이어서 읽게 함
function holdShots(files) {
  for (const file of files) if (file._cam && !file._pid && !multi.some(it => it.file === file)) multi.push({ file, state: 'wait' });
  return refreshPendingNudge();
}
/* 인터넷이 없을 때 찍은 사진 보관 → 연결되면 홈에서 '지금 읽기' */
async function keepForLater(files) {
  let ok = 0;
  for (const f of files) { try { if (!f._pid) await keepPhoto(f); ok++; } catch {} }
  await holdShots(files);
  const n = await pendingCount();
  toast(ok ? `📥 사진 ${ok}장을 보관했어요 (모두 ${n}장). 인터넷이 연결되면 읽어요.` : '사진을 보관하지 못했어요. 폰 저장 공간을 확인해 주세요.', 4000);
}
$('#btnKeepShot').onclick = () => $('#fileCamera').click();
$('#btnKeepGallery').onclick = () => $('#fileGallery').click();
async function refreshPendingNudge() {
  const n = await pendingCount() + multi.filter(it => !it.pid).length, b = $('#pendingNudge');
  b.hidden = !n || !navigator.onLine;
  if (n) b.textContent = `📥 아직 저장 안 한 사진 ${n}장 ›`;
  $('#keepInfo').textContent = n ? `찍어 둔 사진 ${n}장 · 연결되면 홈에서 읽어요` : '';
}
$('#pendingNudge').onclick = async () => {
  const b = $('#pendingNudge');
  if (b.disabled) return;
  b.disabled = true; // 두 번 눌러도 한 번만
  const files = await pendingFiles().finally(() => { b.disabled = false; });
  if (files.length > 1 || files[0]?._read || multi.length || reading.size) return openMulti();
  if (!files.length) return refreshPendingNudge();
  await readOne(files[0]);
};
// 한 장 읽기. 폰 안에 둔 사진은 확인 화면이 열리거나 키가 없으면 그대로 두고, 건너뛰었거나 못 여는 사진이면 지움
async function readOne(file, camera = false) {
  const res = await handleImage(file, camera);
  if (res === 'nokey') return holdShots([file]);
  if (file._pid && res !== 'open') { await dropPending(file._pid); refreshPendingNudge(); }
}

let nextShotTimer;
function showNextShot() {
  const b = $('#nextShot'); b.hidden = false;
  clearTimeout(nextShotTimer); nextShotTimer = setTimeout(() => { b.hidden = true; }, 15000);
}
$('#nextShot').onclick = () => { $('#nextShot').hidden = true; $('#fileCamera').click(); };
['#btnCamera', '#btnGallery', '#q'].forEach(s => $(s).addEventListener('click', () => { $('#nextShot').hidden = true; }));

/* ---------- 여러 장: 이어 찍거나 한꺼번에 고른 사진을 뒤에서 읽고, 한 목록에서 보고 한 번에 저장 (2026.12.27-4) ----------
   - 목록의 사진은 읽기 전에 폰 안(pending.js)에 넣고, 저장하거나 뺄 때 지움. 읽은 값도 같이 두어 앱이 닫혀도 다시 읽지 않음
   - 저장은 한 장일 때와 같은 함수(prepConfirm·buildRecord, prepBatch·commitBatch)를 화면만 안 띄우고 씀 → 합치기 규칙이 같음
   - 노란 칸이 있어도 한 번에 저장하고 기록에 '확인 필요'(check)를 남김 (사용자 결정 2026.12.27).
     다른 고객 기록에 들어갈 수 있거나(hold) 저장할 값이 없는 사진만 목록에 남김. 눌러서 확인 화면을 열어야 저장됨 */
let multi = []; // { file, pid, state: 'wait'|'reading'|'done', res: readPhoto 결과, view: 목록에 보이는 내용 }
// 지금 확인·정산 화면에 열린 사진 { pid(보관해 둔 사진이면), key, info, item(목록에서 연 사진이면) }
//  - 보관함에서는 저장이나 취소를 해야 지움 (읽자마자 지우면 확인 화면에서 앱이 닫혔을 때 사진도 기록도 남지 않았음)
//  - '이미 읽은 사진'으로는 저장했을 때만 기억함 (취소한 사진을 다시 넣어도 묻지 않게)
let openPhoto = null;
let shotLog = null; // 방금 저장한 사진에서 읽은 값과 저장한 값 (설정에서 모으기를 켰을 때만)
async function finishPhoto(saved) {
  const k = openPhoto; openPhoto = null;
  if (!k) return;
  if (saved) rememberPhoto(k.key, k.info);
  const log = saved && shotLog; shotLog = null;
  if (log && k.file) await photoFile(k.item || k).then(f => addShot(f, { ...log, key: k.key })).catch(e => diag('사진 못 모음: ' + (e?.name || e))); // 모으지 못해도 기록 저장은 그대로
  if (k.item) { await adding; multi = multi.filter(it => it !== k.item); }
  const pid = k.item ? k.item.pid : k.pid;
  if (pid) await dropPending(pid);
}
// 저장·취소 뒤: 목록에서 연 사진이면 목록으로, 아니면 첫 화면으로
function leavePhoto(fromList) {
  if (!fromList || !multi.length) return backToHome();
  guardTap(); // 두 번 톡 친 저장이 목록의 저장까지 누르지 않게
  pending = null; batch = null;
  for (const it of multi) it.view = null; // 방금 저장한 기록과 다시 맞춰 봄
  $('#multiList').textContent = '';
  history.back();
}

// 카메라가 준 원본 파일을 폰이 먼저 지웠으면 폰 안에 넣어 둔 사본을 씀. it: { file, pid }
async function photoFile(it) {
  try { await it.file.slice(0, 1).arrayBuffer(); } catch { const f = it.pid && await pendingFile(it.pid); if (f) it.file = f; }
  return it.file;
}
let adding = Promise.resolve(); // 폰 안에 넣는 일은 한 번에 하나씩 (같은 사진이 목록에 두 번 들어가지 않게)
async function keepItem(it) {
  while (!it.pid) {
    try { it.pid = await keepPhoto(it.file); }
    catch (e) { if (e?.name !== 'QuotaExceededError' || !await freeShots().catch(() => false)) break; }
  }
  if (!it.pid) toast('폰 저장 공간이 모자라요. 저장하기 전에 앱을 닫으면 사진이 사라져요.', 6000);
}
function addMulti(files) {
  const items = files.map(file => ({ file, pid: file._pid, state: 'wait' }));
  multi.push(...items); drawMulti();
  adding = adding.then(async () => { for (const it of items) await keepItem(it); });
  adding.then(readMulti);
  return items;
}
// 폰 안에 남아 있는 사진을 목록에 더함
function loadPending() {
  adding = adding.then(async () => {
    const have = new Set(multi.map(it => it.pid));
    for (const file of await pendingFiles()) if (!have.has(file._pid)) {
      if (file._read) noteBand(file._read);
      multi.push({ file, pid: file._pid, state: file._read ? 'done' : 'wait', res: file._read });
    }
  });
  return adding.then(() => { drawMulti(); readMulti(); });
}
async function openMulti(files) {
  if (needKey()) return;
  if (files) addMulti(files); else await loadPending();
  if ($('#viewMulti').hidden) await go('viewMulti');
}

// 무료 OCR은 폰에 따라 두 장씩(pp.js lanes), Claude는 한 장씩 읽음. reading: 지금 읽고 있는 줄 번호들
const reading = new Set();
let lanes = 1, laneFails = 0, twin = !!pp.twin; pp.lanes?.then(n => { lanes = n; if (laneCut() > 1) { lanes = 1; goSolo(); } });
const goSolo = () => { twin = false; pp.goSolo?.(); };
// 일꾼 둘로 읽는 동안 꺼지는지 셈: 읽기 시작할 때 +1, 기다리는 사진까지 다 읽으면 0. 화면을 벗어난 동안은 빼 둠(직접 닫거나 뒤에서 꺼진 것은 세지 않게)
let cutBase = -1;
const startCut = () => { if (cutBase < 0) { cutBase = laneCut(); laneCut(cutBase + (document.hidden ? 0 : 1)); } };
const endCut = () => { if (cutBase >= 0) { cutBase = -1; laneCut(0); } };
document.addEventListener('visibilitychange', () => { if (cutBase >= 0) laneCut(cutBase + (document.hidden ? 0 : 1)); });
addEventListener('pagehide', () => { if (cutBase >= 0) laneCut(cutBase); });
// 두 장씩 또는 일꾼 둘로(twin) 읽다가 앱이 통째로 꺼진 횟수(메모리 부족일 수 있음). 이어서 두 번이면 다음 버전까지 한 장씩, 일꾼 하나로. 끝까지 읽으면 0으로
const laneCut = n => { if (n !== undefined) try { localStorage.laneCut = `${APP_VERSION} ${n}`; } catch { /* 저장 공간 부족 */ } const [v, c] = (localStorage.laneCut || '').split(' '); return v === APP_VERSION ? +c : 0; };
let wake = null; // 화면 꺼짐 막기 (요청한 약속). 여러 줄이 같이 써도 하나만
function holdScreen() { // 읽는 동안 화면이 꺼져 멈추지 않게
  if (!reading.size || wake || !navigator.wakeLock || document.visibilityState !== 'visible') return;
  const drop = () => { if (wake === mine) wake = null; }; // 다른 앱에 다녀오면 풀림 → 돌아왔을 때 다시 요청
  const mine = wake = navigator.wakeLock.request('screen').then(l => { l.addEventListener('release', drop); return l; }).catch(drop);
}
function freeScreen() { const w = wake; wake = null; w?.then(l => l?.release()).catch(() => {}); }
document.addEventListener('visibilitychange', holdScreen);
let readFrom = 0, readSec = 0; // 시험용 시간 재기 (pp.js testLanes)
const testNote = () => (pp.testLanes ? ` · 시험 ${lanes > 1 ? '두' : '한'} 장씩${readSec && !reading.size ? ` ${readSec}초` : ''}` : '');
const laneMax = () => (pickEngine() === 'ocr' ? lanes : 1);
function readMulti() {
  for (let k = 0; k < laneMax(); k++) if (!reading.has(k)) readLane(k);
}
async function readLane(k) {
  const next = () => navigator.onLine && k < laneMax() && multi.find(x => x.state === 'wait' && !(k && x.solo));
  if (!next()) return;
  if (!reading.size) readFrom = Date.now();
  reading.add(k); holdScreen(); if (k) laneCut(laneCut() + 1);
  try {
    for (let it; (it = next());) {
      it.state = 'reading'; drawMulti();
      const res = await readPhoto(await photoFile(it), () => {}, false, undefined, k).catch(error => ({ error }));
      if (k && res.error && navigator.onLine) { it.solo = true; it.state = 'wait'; if (++laneFails > 1) { lanes = 1; goSolo(); } continue; } // 둘째 줄이 못 읽은 사진은 첫 줄이 다시 읽음. 두 번 그러면(메모리 부족 등) 앱을 다시 열 때까지 한 장씩
      if (!navigator.onLine && (res.error || res.used === 'ocr-fallback')) { it.state = 'wait'; break; } // 끊겨서 못 읽은 것은 연결되면 다시
      if (!it.again && (res.error ? failReason(res.error) : res.extracted.claude_fail) === '인터넷 연결') { it.again = true; it.state = 'wait'; await new Promise(r => setTimeout(r, 3000)); continue; } // 신호가 잠깐 나빴으면 한 번 더
      await finishRead(it, res);
    }
  } finally {
    reading.delete(k); if (k) laneCut(0);
    if (k) ocrModule(k).then(m => { if (!reading.has(k)) m.closeOcr?.(); }).catch(() => {});
    readMulti(); // 이 줄이 끝나는 사이 더해졌거나 되돌려 놓은 사진
    if (!reading.size) { endCut(); freeScreen(); readSec = Math.round((Date.now() - readFrom) / 1000); if (pp.testLanes) drawMulti(); }
  }
}
addEventListener('online', () => { if (!$('#viewMulti').hidden) loadPending(); else readMulti(); });
async function finishRead(it, res) {
  if (!multi.includes(it)) return; // 읽는 동안 뺀 사진
  it.res = { extracted: {}, shot: { date: today(), t: Date.now(), src: 'now' }, info: {}, ...res, blob: null, error: res.error ? String(res.error.message || res.error) : null };
  it.state = 'done';
  if (it.pid && !it.res.error) await keepRead(it.pid, it.res).catch(() => {});
  drawMulti();
}

const isSettle = it => !it.res.error && it.res.extracted.screen_type === 'settlement';
const isSms = it => !it.res.error && it.res.extracted.screen_type === 'sms';
/* 문자 목록 사진: 휴대폰번호를 뒤 4자리가 같은 기록에 넣음 (규칙은 sms.js). 확인 화면 없이 목록에서 바로 저장 */
const dayOf = r => { const d = new Date(recordTime(r)); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const judgeSms = async it => {
  const all = await allRecords(), rows = matchSms(it.res.extracted.rows, all, it.res.shot.date, dayOf, sameAddr), n = s => rows.filter(r => r.state === s).length;
  for (const r of rows) if (r.state === 'save') r.to = all.find(x => r.ids.includes(x.id) && x.address)?.address;
  return { sms: rows, hold: n('ask') > 0 && !n('save'), doubt: n('ask') > 0 || rows.some(r => r.state === 'save' && r.unsure), why: '', no: '' };
};
// orders: 같은 목록에 있는 접수 사진들의 뒤 4자리 (접수부터 저장하므로 저장할 때 맞춰짐)
function smsHtml(it, i, orders) {
  const rows = it.view.sms, tail = r => r.phone.slice(-4), later = r => r.state === 'none' && orders.has(tail(r));
  const line = (r, tag, more = '') => `<div class="mrow"><span class="b1">${r.unsure ? `<mark>${fmtPhone(r.phone)}</mark>` : `<b>${fmtPhone(r.phone)}</b>`}${tag}</span>${more}</div>`;
  const who = g => [g.find(x => x.address)?.address || '주소 없음', '#' + g.map(x => x.order_no || '접번 없음').join(', #')].join(' · ');
  const undo = (r, k) => `<button type="button" class="undo" data-i="${i}" data-r="${k}" data-c="${r.pick ? 'x' : '-1'}">${r.pick ? '되돌리기' : '빼기'}</button>`;
  const none = rows.filter(r => r.state === 'none' && !later(r)), has = rows.filter(r => r.state === 'has');
  return `<div class="mcard sms${yellow(it) ? ' doubt' : ''}"><span class="b1"><b>문자 번호 ${rows.length}개</b></span>`
    + rows.map((r, k) => r.state === 'save' ? line(r, `<i class="bstate ok">기록에 넣음</i>${undo(r, k)}`, `<span class="maddr">${esc(r.to || '')}</span>`)
      : r.state === 'skip' ? line(r, `<i class="bstate muted">넣지 않음</i>${undo(r, k)}`)
      : later(r) ? line(r, '<i class="bstate ok">접수 사진에 넣음</i>')
      : r.state === 'ask' ? line(r, '', `<span class="mwhy">${esc(r.why.replace(/\d{10,11}/, fmtPhone))}</span>${r.cands.map((g, c) => `<button type="button" class="pick" data-i="${i}" data-r="${k}" data-c="${c}">${esc(who(g))}</button>`).join('')}<button type="button" class="pick no" data-i="${i}" data-r="${k}" data-c="-1">넣지 않음</button>`) : '').join('')
    + (has.length ? `<span class="was">이미 저장됨: ${has.map(tail).join(', ')}</span>` : '')
    + (none.length ? `<span class="was">맞는 기록 없음: ${none.map(tail).join(', ')}</span>` : '') + '</div>';
}
// 맞는 기록이 없는 번호인데, 아직 저장 안 한 접수 사진에 그 오더가 있거나 있을 수 있음 → 문자 사진을 목록에 남김
const smsWaits = it => (it.view.sms || []).some(r => r.state === 'none' && multi.some(o => o.state !== 'done' || (o.view?.p4 && o.view.p4 === r.phone.slice(-4) && !ready(o))));
// 모을 사진에 적을 내용. 맞는 기록이 없거나 넣지 않은 번호는 뒤 4자리를 잘못 읽은 것일 수 있어 '아직 확인 안 함'으로 둠
async function smsLog(it) {
  if (!shotsMode()) return null;
  const all = await allRecords();
  const fields = it.view.sms.map(r => {
    const recs = r.kept ? [r.kept] : ['save', 'has'].includes(r.state) ? all.filter(x => x.phone === r.phone) : [], rec = recs[0];
    const twice = r.state === 'has' && !r.kept && !rec?.check?.includes('phone'); // 이미 확인된 번호와 같음
    return { k: 'phone', no: r.phone.slice(-4), rids: recs.map(x => x.id), when: r.when, read: r.phone, saved: rec?.phone ?? null, yellow: r.unsure && !twice, unseen: true, kept: !!r.kept, ...(!rec && { kind: 'Bx', why: r.state }) };
  });
  return { screen: 'sms', engine: engineName(it.res.used), app: APP_VERSION, fields };
}
async function saveSms(it) {
  const ids = [];
  for (const r of it.view.sms) if (r.state === 'save') for (const id of r.ids) {
    const rec = await getRecord(id); if (!rec) continue;
    const was = { ...rec };
    rec.phone = r.phone; rec.phone_src = 'sms'; rec.updated_at = Date.now();
    setCheck(rec, [...(rec.check || []).filter(k => k !== 'phone'), r.unsure && 'phone']);
    await saveRecord(rec); ids.push(id);
    if (was.phone && was.phone !== rec.phone) await fixShot(was, rec, ['phone']).catch(() => {}); // 전에 찍은 문자 사진에서 잘못 읽었던 번호
  }
  return ids;
}
// 신호가 나빠 못 읽은 사진: 누르면 다시 읽음
const weak = it => it.state === 'done' && !!it.res.error && failReason(it.res.error) === '인터넷 연결';
// 확인·정산 화면을 띄우지 않고 채워 본 뒤 목록에 보일 것을 뽑음. doubt: 사람이 봐야 하는 것
async function judge(it) {
  const { extracted: ex, used, error } = it.res;
  if (weak(it)) return { doubt: true, hold: true, why: '', no: '', html: '<span class="b1"><b>인터넷이 약해서 못 읽었어요</b></span>' };
  if (isSms(it)) return judgeSms(it);
  if (isSettle(it)) {
    await prepBatch(it.res); await useAll();
    const boxes = [...$('#batchList').querySelectorAll('.brow')], off = boxes.filter(b => !b.querySelector('input[data-k=use]').checked).length;
    const hold = !boxes.length || off > 0 || !!badRow(), doubt = hold || batch.missing > 0 || batch.shot.src === 'now' || batch.rows.some(r => r.doubts?.length);
    const rows = boxes.map((b, i) => `<div class="mrow" data-no="${esc(batch.rows[i].order_no || '')}">${b.querySelector('.btext').innerHTML}${b.querySelector('input[data-k=use]').checked && !batch.rows[i].doubts?.length ? '' : `<span class="mwhy">${b.querySelector('.bflags').innerHTML || '확인해 주세요'}</span>`}</div>`).join('');
    const why = [off && `확인할 줄 ${off}개`, !boxes.length || batch.missing || used === 'ocr-fallback' ? $('#batchNotice').firstChild?.textContent : '', batch.shot.src === 'now' && '정산일을 확인해 주세요'].filter(Boolean).join('\n');
    return { doubt, hold, why, no: batch.rows.map(r => r.order_no).join(), html: `<span class="b1"><b>정산 ${boxes.length}건</b><i class="bstate muted">정산일 ${batch.shot.date.slice(5).replace('-', '/')}</i></span>${rows}` };
  }
  await prepConfirm({ mode: 'capture', extracted: ex, error: error && new Error(error), engine: used, shot: it.res.shot });
  const f = $('#form'), { unsure, target } = pending, v = k => f[k].value.trim(), other = otherCustomer();
  // 이미 저장된 기록과 전화·주소가 같고 접번이 한 자리만 다르면 같은 화면을 다시 찍은 것일 수 있음 (한 자리보다 더 다르면 재방문으로 봄)
  const near = target || !ex.phone_last4 || !ex.address ? null : (await searchByLast4(ex.phone_last4)).find(r => r.address && r.order_no?.length === v('order_no').length && editDist(r.order_no, v('order_no')) === 1 && sameAddr(ex.address, r.address))?.order_no;
  const missed = (ex.done_tab && !ex.action) || (ex.remark_tab && !ex.remark);
  const val = (k, t = v(k)) => { const at = unsure.has(k) && doubtAt(k);
    return at ? [...t].map((c, i) => (at.includes(i) ? `<mark class="digit">${esc(c)}</mark>` : esc(c))).join('') : unsure.has(k) ? `<mark>${esc(t || LABELS[k] + ' 못 읽음')}</mark>` : esc(t); };
  const more = FIELDS.filter(k => !['order_no', 'phone_last4', 'address', 'symptom'].includes(k) && (unsure.has(k) || !empty(ex[k])) && v(k)).map(k => `${LABELS[k]} ${val(k, MONEY.has(k) ? won(v(k)) : v(k))}`);
  const was = FIELDS.map(listNote).filter(Boolean);
  // 접번이 확실하지 않은데 그 번호의 기록과 맞는 것이 하나도 없으면 남의 기록일 수 있음
  const lone = !other && target && unsure.has('order_no') && !(ex.phone_last4 && ex.phone_last4 === target.phone_last4) && !(ex.address && target.address && sameAddr(ex.address, target.address));
  const why = [(other || lone) && `접수번호 ${target.order_no}, 다른 고객인가요? (저장된 기록: ${[target.phone_last4, target.address].filter(Boolean).join(' · ') || '전화·주소 없음'})`,
    ...$('#mergeNotice').textContent.split('\n').filter(l => l && !/기존 기록에 합쳐요|새 기록으로 저장해요|취소로 표시돼|완료된 오더로/.test(l))].filter(Boolean).join('\n');
  const hold = !!error || !!other || !!lone || (!/^\d{6}$/.test(v('order_no')) && !/^\d{4}$/.test(v('phone_last4'))); // 하나는 있어야 나중에 찾을 수 있음 (확인 화면과 같은 규칙)
  const bad = hold || missed || ex.screen_type === 'unknown' || !/^\d{6}$/.test(v('order_no'));
  // lacks: 전화나 주소가 화면에 없을 뿐 다른 의심은 없음 (조치내용 화면 등)
  return { doubt: bad || unsure.size > 0, hold, lacks: !bad && [...unsure].every(k => ['phone_last4', 'address'].includes(k) && !v(k)), why, no: v('order_no'), p4: ex.phone_last4 || '', addr: ex.address || '', near,
    html: `<span class="b1"><b>${val('order_no')}</b><b>${val('phone_last4')}</b><i class="bstate ${target ? 'ok' : 'new'}">${target ? '기존 기록에 합침' : '새 기록'}</i>${target && isCanceledRec(target) ? '<i class="bstate warn">취소 → 정상</i>' : ''}</span>
      <span class="maddr">${val('address')}</span>${v('symptom') ? `<span class="b3">${val('symptom')}</span>` : ''}${more.length ? `<span class="b3">${more.join(' · ')}</span>` : ''}${was.length ? `<span class="was">${esc(was.join('\n'))}</span>` : ''}` };
}
const judgeAll = () => alone(async () => {
  for (const it of [...multi]) if (it.state === 'done' && !it.view && !$('#viewMulti').hidden) { it.view = await judge(it); pending = null; batch = null; }
}).catch(e => toast(`오류: ${e.message}`, 6000));
// 같은 화면을 두 번 찍었는데 다르게 읽혔을 수 있는 사진: 접번은 다른데 전화·주소가 같거나, 접번은 같은데 전화가 다름.
// 재접수일 수도 있어 저절로 합치지 않고 확인하게 함 (둘 다 노랗게: 어느 쪽이 틀렸는지 모름). [확인할 칸, 이유]
function clash(it) {
  const a = it.view; if (!a?.p4) return null;
  if (a.near) return ['order_no', `저장된 #${a.near}와 전화·주소가 같아요. 두 번 찍은 건가요?`];
  for (const { view: b } of multi) {
    if (!b?.p4 || b === a) continue;
    if (a.no === b.no) { if (a.p4 !== b.p4) return ['phone_last4', `같은 접수번호인데 전화 뒤 4자리가 ${b.p4}인 사진이 있어요`]; }
    else if (a.p4 === b.p4 && a.addr && b.addr && sameAddr(a.addr, b.addr)) return ['order_no', `#${b.no || '접번 못 읽음'} 사진과 전화·주소가 같아요. 두 번 찍은 건가요?`];
  }
  return null;
}
const ready = it => !!it.view && !it.view.hold && !(it.view.sms && !it.view.sms.some(r => r.state === 'save') && smsWaits(it)); // 한 번에 저장하는 사진
// 확인할 것이 있는 사진. 전화·주소가 없는 화면은 같은 접번의 접수 화면이 목록에 같이 있으면 됨 (접수부터 저장하므로)
const yellow = it => !!clash(it) || (it.view.doubt && !(it.view.lacks && multi.some(o => o !== it && o.view && !o.view.doubt && !clash(o) && !isSettle(o) && o.view.no === it.view.no)));
const same = (it, i) => !!it.view.no && multi.slice(0, i).some(o => o.view && !isSettle(o) && o.view.no === it.view.no);
async function drawMulti() {
  if ($('#viewMulti').hidden) return;
  await judgeAll();
  if ($('#viewMulti').hidden) return;
  const left = multi.filter(it => it.state !== 'done').length, ok = multi.filter(ready).length, b = $('#btnMultiSave');
  $('#multiCount').textContent = `사진 ${multi.length}장${left ? ` · 읽는 중 ${multi.length - left + 1}/${multi.length}` : ''}${testNote()}`;
  b.textContent = ok ? `${ok}장 저장` : '저장'; b.disabled = !ok;
  // 아직 저장 전인 접수 사진이 목록에 같이 있는 정산 줄
  const nos = new Set(multi.filter(it => it.view && !isSettle(it)).map(it => it.view.no));
  const settle = h => h.replace(/data-no="(\d+)">(?:(?!class="mrow").)*/gs, (m, no) => (nos.has(no) ? m.replace('<i class="bstate new">접수 기록 없음</i>', '<i class="bstate ok">접수 사진과 한 건</i>') : m));
  const p4s = new Set(multi.map(it => it.view?.p4).filter(Boolean));
  const card = (it, i) => {
    if (!it.view) return `<div class="mcard wait">${it.state === 'wait' ? '기다리는 중' : '읽는 중…'}</div>`;
    if (it.view.sms) return smsHtml(it, i, p4s);
    const why = [clash(it)?.[1], it.view.why].filter(Boolean).join('\n'), html = isSettle(it) ? settle(it.view.html) : same(it, i) ? it.view.html.replace('>새 기록<', '>위 사진과 한 건<') : it.view.html;
    return `<button type="button" class="mcard btext${yellow(it) ? ' doubt' : ''}" data-i="${i}">${html}${why ? `<span class="mwhy">${esc(why)}</span>` : ''}<em>${ready(it) ? '고치기' : weak(it) ? '다시 읽기' : '확인'}</em></button>`;
  };
  // 바뀐 카드만 다시 그림 (누르는 순간 다른 사진이 읽혀도 누름이 사라지지 않게)
  const box = $('#multiList'), cards = multi.map(card);
  while (box.children.length > cards.length) box.lastChild.remove();
  cards.forEach((h, i) => {
    const old = box.children[i]; if (old?._h === h) return;
    const t = document.createElement('template'); t.innerHTML = h; const el = t.content.firstElementChild; el._h = h;
    if (old) old.replaceWith(el); else box.append(el);
  });
}
$('#multiList').onclick = async e => {
  const el = e.target.closest('button[data-i]'), it = el && multi[Number(el.dataset.i)]; if (!it?.view || saving) return;
  if (el.dataset.r) { // 문자 번호: 어느 고객인지 고름
    const k = +el.dataset.r, c = el.dataset.c, row = it.view.sms[k], read = it.res.extracted.rows[k];
    if (c === 'x') delete read.pick; else read.pick = c === '-1' ? 'skip' : row.cands[+c].map(x => x.id);
    guardTap(); it.view = null; // 두 번 톡이 밀려 올라온 다음 번호의 단추까지 누르지 않게
    if (it.pid) await keepRead(it.pid, it.res).catch(() => {});
    return drawMulti();
  }
  saving = true;
  try {
    if (weak(it)) { it.state = 'wait'; it.view = null; it.again = true; drawMulti(); readMulti(); return; }
    openPhoto = { key: it.res.key, info: it.res.info, item: it, file: it.file };
    const file = await photoFile(it);
    if (isSettle(it)) await openBatch(it.res);
    else {
      await openConfirm({ mode: 'capture', extracted: it.res.extracted, error: it.res.error && new Error(it.res.error), engine: it.res.used, shot: it.res.shot });
      prepareImage(file).catch(() => file).then(b => { if (openPhoto?.item === it) setPreview(b); }); // 업무폰 화면만 편 사진 (원본까지 같이 펼치면 메모리를 두 배로 씀)
    }
  } finally { saving = false; }
};
$('#btnMultiMore').onclick = () => $('#fileCamera').click();
$('#btnMultiDrop').onclick = async () => {
  if (saving || !confirm(`사진 ${multi.length}장을 저장하지 않고 지울까요?`)) return;
  const all = multi; multi = []; await adding;
  for (const it of all) if (it.pid) await dropPending(it.pid);
  backToHome();
};
$('#btnMultiSave').onclick = async () => {
  if (saving) return;
  // 누른 순간 화면에 보이던 것만. 접수 화면부터, 그다음 정산. 같은 화면끼리는 찍은 순서 (나중에 찍은 값이 남음)
  const list = multi.filter(ready).map(it => Object.assign(it, { clash: clash(it)?.[0] })).sort((x, y) => isSms(x) - isSms(y) || isSettle(x) - isSettle(y) || x.view.doubt - y.view.doubt || x.res.shot.t - y.res.shot.t), nos = list.map(it => it.view.no);
  if (!list.length) return;
  saving = true; busy(true, '저장 중…');
  let n = 0, missing = 0, fail = ''; const ids = new Set(), tel = new Set(); let idle = false; // idle: 넣을 번호가 없던 문자 사진
  try {
    await alone(async () => {
      for (const [i, it] of list.entries()) {
        const now = await judge(it);
        if (now.hold || now.no !== nos[i]) continue; // 앞 사진을 저장하고 나니 확인할 것이 생김 (같은 접번인데 다른 고객, 정산 줄이 다른 접번에 맞춰짐)
        if (isSms(it)) {
          it.view = now; for (const id of await saveSms(it)) { ids.add(id); tel.add(id); }
          if (now.sms.some(r => r.state === 'ask') || smsWaits(it)) { const log = now.sms.some(r => r.state === 'save') && await smsLog(it).catch(() => null); if (log) await photoFile(it).then(f => addShot(f, { ...log, key: it.res.key })).catch(e => diag('사진 못 모음: ' + (e?.name || e))); continue; } // 고를 번호나 기다릴 접수 사진이 남았으면 목록에 둠
          if (!now.sms.some(r => r.state === 'save')) idle = true;
          shotLog = await smsLog(it).catch(() => null);
        } else if (isSettle(it)) { missing += batch.missing; for (const id of (await commitBatch()).ids) ids.add(id); }
        else { const { rec } = buildRecord(readForm()); setCheck(rec, unseenKeys(rec, [it.clash, now.near && 'order_no'])); await storeRecord(rec, true); ids.add(rec.id); }
        openPhoto = { key: it.res.key, info: it.res.info, item: it, file: it.file };
        await finishPhoto(true); if (!isSms(it)) n++;
      }
    });
  } catch (e) { fail = `저장하다가 멈췄어요: ${e.message}`; }
  saving = false; busy(false); pending = null; batch = null;
  for (const it of multi) it.view = null;
  const check = (await Promise.all([...ids].map(id => getRecord(id)))).filter(r => r?.check).length;
  toast(fail || [(n || !(tel.size || idle)) && `${n}장 저장했어요`, idle && !tel.size && '새로 넣을 휴대폰번호가 없어요', tel.size && `휴대폰번호를 기록 ${tel.size}건에 넣었어요`, check && `확인할 기록 ${check}건은 첫 화면에 있어요`, missing && `정산 ${missing}줄은 못 읽었어요. 다시 찍어 주세요`, multi.length && `${multi.length}장은 눌러서 확인해 주세요`].filter(Boolean).join('\n'), fail || check || missing || multi.length ? 6000 : 2500);
  if ($('#viewMulti').hidden) return refreshHome();
  if (multi.length) { scrollTo(0, 0); drawMulti(); } else backToHome();
};
/* 같은 사진 두 번 읽기 막기: 읽은 사진의 지문(SHA-256)을 최근 500장까지 기억 */
async function photoKey(file) {
  try { const d = await crypto.subtle.digest('SHA-256', await file.arrayBuffer()); return [...new Uint8Array(d)].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join(''); }
  catch { return null; }
}
function seenPhotos() { try { return JSON.parse(localStorage.getItem('seenPhotos') || '{}'); } catch { return {}; } }
function rememberPhoto(key, info) {
  if (!key) return;
  const s = seenPhotos(); s[key] = { t: Date.now(), ...info };
  const keys = Object.keys(s).sort((x, y) => s[y].t - s[x].t);
  for (const k of keys.slice(500)) delete s[k];
  try { localStorage.setItem('seenPhotos', JSON.stringify(s)); } catch {} // 폰 저장 공간이 모자라도 오더 저장은 끝까지
}

// 다시 찍기 안내: true = 다시 찍기, false = 그래도 쓰기
function askRetake(why, m, tip = '') {
  const box = $('#retake');
  box.querySelector('.rtWhy').textContent = why;
  box.querySelector('.rtTip').textContent = tip || '업무폰을 화면 가득 차게, 초점이 맞을 때 찍어 주세요. (화면을 눌러 초점을 맞추면 좋아요)';
  box.hidden = false;
  return new Promise(resolve => {
    box.querySelector('.rtAgain').onclick = () => { box.hidden = true; resolve(true); };
    box.querySelector('.rtAnyway').onclick = () => { box.hidden = true; guardTap(); resolve(false); }; // 같은 자리에 'N장 읽기'가 나오므로 두 번 톡은 무시
  });
}

// 인식 방식: auto = API 키 있으면 Claude, 없으면 무료 OCR
function pickEngine() {
  const e = settings.engine;
  if (e === 'auto') return settings.apiKey ? 'claude' : 'ocr';
  return e;
}

// OCR 진행 상태를 로딩 화면 문구로
const ocrText = m => (/loading|initializ/.test(m.status) ? 'OCR 준비 중…\n(처음 한 번만 받아요 · 글자 읽는 부품 약 25MB)'
  : m.status === 'detail' ? '글자가 작아서 더 자세히 읽는 중…\n(몇 초 더 걸려요)'
  : m.status === 'recognizing text' && !/자세히/.test($('#busyText').textContent) ? `무료 OCR로 읽는 중… ${Math.round((m.progress || 0) * 100)}%` : null);

// 둘째 줄은 주소를 달리해 ocr.js를 한 벌 더 불러옴 (읽는 중인 값을 모듈 안에 두므로 한 벌로는 두 장을 같이 못 읽음. pp.js는 같이 씀)
const ocrModule = lane => import(lane ? `./ocr.js?v=${APP_VERSION}&lane=${lane}` : './ocr.js'); // OCR을 쓸 때만 불러옴
async function runOcr(file, say, lane = 0) {
  const { extractOcr } = await ocrModule(lane);
  const read = strict => extractOcr(file, m => { const t = ocrText(m); if (t) say(t); }, strict);
  if (!twin) return read();
  startCut();
  try { return await read(true); } catch (err) { // 메모리가 모자랐을 수 있으니 일꾼 하나로 한 번 더 (깨진 사진이면 그대로 알림)
    if (!navigator.onLine || !await createImageBitmap(file, { resizeWidth: 64 }).then(b => (b.close(), true), () => false)) throw err;
    endCut(); goSolo(); return await read();
  } finally { if (!reading.size) endCut(); }
}

// Claude 인식이 안 된 이유를 짧은 말로 (무료 OCR로 조용히 넘어가면 판독률이 떨어진 이유를 알 수 없음)
function failReason(err) {
  const m = String(err?.message || err);
  if (/API 401|API 403/.test(m)) return 'API 키 확인 필요';
  if (/credit|billing/i.test(m)) return '크레딧 부족';
  if (/API 429/.test(m)) return '사용량 한도';
  if (/API 5\d\d/.test(m)) return 'Claude 서버 혼잡';
  if (/fetch|network/i.test(m)) return '인터넷 연결';
  return m.slice(0, 60);
}

// Claude 인식인데 API 키가 없으면 알리고 설정을 엶
function needKey() {
  if (pickEngine() !== 'claude' || settings.apiKey) return false;
  toast('Claude 인식은 API 키가 필요해요. 설정에서 키를 넣거나 무료 OCR을 고르세요.', 4000);
  openSettings();
  return true;
}
// 한 장 읽고 바로 확인·정산 화면을 엶. camera: 방금 찍은 사진
// 반환: 'open' 확인·정산 화면을 엶, 'nokey' API 키가 없어 읽지 않음, 그 밖(건너뜀·못 여는 사진)은 없음
async function handleImage(file, camera = false) {
  openPhoto = null;
  if (needKey()) return 'nokey';
  const key = await photoKey(file), seen = key && seenPhotos()[key];
  if (seen && !confirm(`이 사진은 ${fmtDate(seen.t)}에 이미 읽었어요${seen.what ? ` (${seen.what})` : ''}.\n다시 읽을까요?`)) {
    toast('같은 사진이라 건너뛰었어요');
    return;
  }
  $('#busyText').textContent = '';
  busy(true, '인식 중…');
  const res = await readPhoto(file, t => busy(true, t), true, key).catch(error => ({ extracted: {}, info: {}, error }));
  busy(false);
  if (res.unopened) { toast('이미지를 열 수 없어요'); return; }
  if (!res.error && res.extracted.screen_type === 'sms') { // 고칠 칸이 없으므로 확인 화면 대신 목록에서 저장
    const it = { file, pid: file._pid, state: 'reading' };
    multi.push(it); await keepItem(it); await finishRead(it, res); await go('viewMulti');
    return 'open';
  }
  openPhoto = { pid: file._pid, key: res.error ? null : key, info: res.info, file };
  if (!res.error && res.extracted.screen_type === 'settlement') { await openBatch(res); fromCamera = camera; }
  else await openConfirm({ mode: 'capture', blob: res.blob, extracted: res.extracted, error: res.error, engine: res.used, shot: res.shot });
  return 'open';
}
// 위쪽 띠의 총액·단가로 구한 회사 오더 수 → 단가에 씀. 총액은 저장하지 않으므로 앱을 켜 둔 동안만 들고 있음
function noteBand({ extracted, shot }) {
  if (extracted.band && !(bandNow?.t > shot.t)) bandNow = { ...extracted.band, date: shot.date, t: shot.t, at: Date.now() };
}

// 사진 한 장 읽기 (화면은 건드리지 않음). say: 진행 문구, preview: 확인 화면에 보일 사진도 만듦
// 반환: { extracted, error, used 쓴 엔진, blob, shot 찍은 날, key, info }
async function readPhoto(file, say, preview = true, key = undefined, lane = 0) {
  const from = Date.now(); let away = document.hidden, ocrEnd = 0; const seeHide = () => { away ||= document.hidden; };
  document.addEventListener('visibilitychange', seeHide);
  try { return await read(); } finally { document.removeEventListener('visibilitychange', seeHide); }
  async function read() {
  const engine = pickEngine();
  key ??= await photoKey(file);
  const shot = await shotDate(file); // 정산 화면이면 이 날짜로 실적월을 정함
  let blob = null;
  if (preview || engine === 'claude') try { blob = await prepareImage(file); } catch { return { extracted: {}, error: new Error('이미지를 열 수 없어요'), unopened: true, used: engine, shot, key: null, info: {} }; }
  let extracted = {};
  let error = null;
  let used = engine;
  try {
    extracted = engine === 'claude' ? await extract(blob, settings, blob.cropped ? () => prepareImage(file, 0.9, true) : null) : await runOcr(file, say, lane);
  } catch (err) {
    error = err;
    // 자동 모드에서 Claude가 실패하면(인터넷·키 문제 등) 무료 OCR로 한 번 더
    if (engine === 'claude' && settings.engine === 'auto') {
      try { extracted = await runOcr(file, say, lane); used = 'ocr-fallback'; extracted.claude_fail = failReason(err); error = null; } catch {}
    }
  }
  ocrEnd = Date.now();
  // 내가 전에 고친 글자 기억 적용 (무료 OCR만): 같은 글자를 또 틀리면 자동으로 고침
  if (!error && used !== 'claude') {
    const fix = (o, k) => { if (o?.[k]) o[k] = applyLearned(o[k]).text; };
    for (const k of ['address', 'symptom', 'remark', 'action']) fix(extracted, k);
    for (const r of extracted.rows || []) fix(r, 'action');
  }
  // 증상 단어장 보정: 저장해 둔 기록의 증상으로 만든 단어장에서 가장 가까운 분류명으로 고침
  // Claude 인식은 글자를 그대로 읽으므로 고치지 않음(고치면 "엑셀,한글 문제/데탑"이 "엑셀"로 잘렸음). 무료 OCR만 보정
  if (extracted?.symptom && used !== 'claude') {
    const saved = (await allRecords()).map(r => r.symptom).filter(Boolean);
    extracted.symptom = correctSymptom(extracted.symptom, symptomVocab(saved));
  }
  // 주소 확인: 정부 도로명주소 데이터로 "도로명 + 건물번호"가 실제로 있는지 확인, 도로명 오독은 고침
  if (!error && extracted?.address) {
    say('주소 확인 중…');
    const v = await verifyAddress(extracted.address, { alt: extracted.address_alt, near: extracted.address_near });
    extracted.address_guess = !!v.guess; if (v.guess) (extracted.unsure ||= []).push('address');
    extracted.address_read = v.read;
    extracted.address = v.address;
    extracted.address_status = v.status;
    extracted.address_building = v.building || null;
  }
  // 정산 표: 줄마다 문자 칸에서 뽑은 주소를 확인 (동시에)
  if (!error && extracted.screen_type === 'settlement' && (extracted.rows || []).some(r => r.address)) {
    say('주소 확인 중…');
    await Promise.all(extracted.rows.filter(r => r.address).map(async r => {
      const v = await verifyAddress(r.address);
      r.address = v.address; r.address_ok = r.address_juso = ADDR_OK.has(v.status) && !v.guess; r.address_ocr = v.address;
    }));
  }
  noteTime({ key, t: from, app: APP_VERSION, engine: used, kind: extracted?.screen_type || '', fail: error ? 1 : undefined, all: Date.now() - from, before: Date.now() - from - (Date.now() - ocrEnd) - (extracted?.time?.ocr || 0), juso: Date.now() - ocrEnd, lane, both: reading.size > 1 || undefined, away: away || undefined, ...extracted?.time });
  if (extracted) delete extracted.time;
  noteBand({ extracted, shot });
  if (!$('#viewSettings').hidden) updateUse(); // 읽는 동안 설정을 보고 있으면 바로 반영
  const info = { what: extracted.screen_type === 'settlement' ? `정산 ${(extracted.rows || []).length}건` : extracted.screen_type === 'sms' ? '문자' : extracted.order_no ? '#' + extracted.order_no : '' };
  return { extracted, error, used, blob, shot, key: error ? null : key, info };
  }
}
// 사진마다 읽은 시간 (최근 200장, 고객 정보 없음). '모은 사진 보내기' 파일에 같이 들어감 (shots.js)
function noteTime(x) { try { localStorage.readTimes = JSON.stringify([...JSON.parse(localStorage.readTimes || '[]'), x].slice(-200)); } catch { /* 저장 공간 부족 */ } }

/* ---------- 확인/수정 화면 ---------- */
const openConfirm = o => alone(async () => {
  await prepConfirm(o);
  renderRevisit();
  await go('viewConfirm');
  sizeText();
});
// 확인·정산 화면의 칸(#form·#batchList·pending·batch)은 하나뿐이라, 여는 일과 목록의 판정·저장이 겹치지 않게 차례대로 함
// (겹치면 저장하던 정산에 막 읽힌 다른 사진의 줄이 섞였음). 안에서 alone을 또 부르면 멈추므로 주의
let turn = Promise.resolve();
function alone(fn) { const p = turn.then(fn); turn = p.catch(() => {}); return p; }
function setPreview(blob) {
  const p = $('#preview');
  if (p.src) URL.revokeObjectURL(p.src);
  p.hidden = !blob;
  if (blob) p.src = URL.createObjectURL(blob);
}
// 확인 화면의 칸을 채우고 봐야 할 칸을 표시 (화면은 띄우지 않음)
async function prepConfirm({ mode, blob = null, extracted = {}, target = null, error = null, engine = null, shot = null }) {
  pending = { mode, blob, extracted, target, engine, error, shot: shot || { date: today(), t: Date.now(), src: 'now' }, typed: {}, yellow: new Set() }; // typed: 사람이 고친 칸과 그 값, yellow: 한 번이라도 노랗게 보인 칸
  if (mode === 'capture') pending.target = await findByOrderNo(extracted.order_no);

  setPreview(blob);
  $('#preview').classList.remove('zoom');
  $('#form').classList.remove('all');

  // 같은 접수번호를 다시 찍으면 새로 읽은 값으로 덮어씀 (못 읽은 칸·메모 등 화면에 없는 값만 기존 유지)
  fillForm(pending.target ? (mode === 'capture' ? overwrite(pending.target, extracted) : merge(pending.target, extracted)) : extracted);
  // 확신이 낮은 칸 표시 (노란 칸): 교차 확인에 걸린 칸 + 실제 주소로 확인 안 된 새 주소
  const f = $('#form');
  pending.memo = { old: pending.target?.memo ?? '', own: '', shown: f.memo.value };
  pending.filled = formValues();
  // 모든 인식 경로가 끝난 뒤 한 번 더 검사 (검수 2026.12.15):
  // - 처리금액(매출+부가세 10%)은 보통 11,000 또는 10,000의 배수. 아니면(977,000·4,000) 잘못 읽은 것일 수 있음
  // - 전화 뒤 4자리가 같은 숫자 4개(7777)면 흔한 오독
  if (mode === 'capture' && extracted) {
    const u = new Set(extracted.unsure || []);
    const a = extracted.amount;
    if (a != null && !usualAmount(a)) u.add('amount');
    if (/^(\d)\1{3}$/.test(extracted.phone_last4 || '')) u.add('phone_last4');
    extracted.unsure = [...u];
  }
  markUnsure();
  updateNotice(error);
}

const formValues = () => Object.fromEntries(FIELDS.map(k => [k, $('#form')[k].value]));
// 접번·전화에서 의심스러운 자리들 (몇 번째 글자인지). 어느 자리인지 모르면 null → 칸 전체를 노랗게
function doubtAt(k) {
  const at = pending.extracted?.doubt_at?.[k], v = $('#form')[k].value;
  return at?.of === v && !at.blind && at.at.length && at.at.length < v.length ? at.at : null;
}
// 의심스러운 자리 뒤에만 노란 칸을 깔음. 글꼴마다 숫자 폭이 달라 재서 놓고, 글자 크기가 바뀌어도 맞게 em으로 적음
function paintDigits(e, at) {
  const s = e.style; e.classList.toggle('digits', !!at); s.backgroundImage = s.backgroundPosition = s.backgroundSize = '';
  if (!at) return;
  const c = getComputedStyle(e), x = document.createElement('canvas').getContext('2d'), px = parseFloat(c.fontSize); x.font = `${c.fontWeight} ${c.fontSize} ${c.fontFamily}`;
  const w = n => x.measureText(e.value.slice(0, n)).width / px;
  s.backgroundImage = at.map(() => 'linear-gradient(var(--digit), var(--digit))').join(); s.backgroundPosition = at.map(i => `${w(i).toFixed(3)}em 50%`).join(); s.backgroundSize = at.map(i => `${(w(i + 1) - w(i)).toFixed(3)}em 1.25em`).join();
}
// 주소 확인 상태와 노란 칸. 앱이 채운 값(pending.filled)을 기준으로 하고, 사람이 고친 칸은 표시하지 않음
function markUnsure() {
  const f = $('#form'), { mode, extracted, target, filled } = pending;
  pending.filledAddress = filled.address;
  const newAddr = mode === 'capture' && !empty(extracted.address) && filled.address === extracted.address;
  pending.addrOk = newAddr ? ADDR_OK.has(extracted.address_status) && !extracted.address_guess : !!target?.address_ok;
  const unsure = new Set(mode === 'capture' ? (extracted.unsure || []).filter(k => filled[k] === String(extracted[k] ?? '')) : (target?.check || []).filter(k => FIELDS.includes(k)));
  if (newAddr && !pending.addrOk) unsure.add('address');
  // 꼭 있어야 하는 칸을 못 읽었으면 빈 채로 지나치지 않게 표시 (전화가 비면 나중에 뒤 4자리로 찾을 수 없음)
  if (mode === 'capture') for (const k of ['order_no', 'phone_last4', ...(['complete', 'payment'].includes(extracted.screen_type) ? [] : ['address'])]) if (!f[k].value.trim()) unsure.add(k);
  for (const k in pending.typed) unsure.delete(k);
  for (const k of unsure) pending.yellow.add(k);
  pending.unsure = unsure;
  for (const k of FIELDS) f[k].classList.toggle('unsure', unsure.has(k));
  layoutForm();
  for (const k of ['order_no', 'phone_last4']) paintDigits(f[k], unsure.has(k) && doubtAt(k));
}

/* 확인 화면은 저장만 누르면 되게: 이 사진에서 읽은 칸과 봐야 할 칸만 보이고, 나머지는 '나머지 칸'을 눌러야 보임 (사용자 우선순위 2026.12.26: 간단함) */
function layoutForm() {
  const f = $('#form'), { mode, extracted, unsure, typed } = pending, cap = mode === 'capture';
  f.classList.toggle('compact', cap);
  for (const k of ['order_no', 'phone_last4', 'address']) f[k].placeholder = cap ? '못 읽음' : '';
  for (const k of FIELDS) {
    const l = f[k].closest('label'), note = cap ? fieldNote(k) : '';
    let n = l.querySelector('.was');
    if (note && !n) { n = document.createElement('span'); n.className = 'was'; l.append(n); }
    if (n) { n.textContent = note; n.hidden = !note; }
    const shown = ['order_no', 'phone_last4', 'address'].includes(k) || note || unsure.has(k) || k in typed || !empty(extracted[k]) || (k === 'symptom' && f[k].value);
    l.classList.toggle('more', !shown);
  }
  sizeText();
}
// 칸 아래 작은 글: 합치면서 바뀌는 값은 '전: …', 읽었지만 쓰지 않은 값은 '사진에는 …' (조용히 바뀌거나 버려지는 값이 없게)
const tight = v => String(v ?? '').replace(/\s/g, '').replace(/^[)\]}>.,:;]+/, ''); // 띄어쓰기와 앞머리 기호만 다르면 같은 글로 봄
function fieldNote(k) {
  const { extracted } = pending, { old, unused } = fieldDiff(k), say = x => (MONEY.has(k) ? won(x) : x), out = [];
  if (old != null) out.push(`전: ${say(old)}`);
  if (k === 'address' && extracted.address_status === 'corrected' && $('#form')[k].value === extracted[k]) out.push(`읽은 글자: ${extracted.address_read}`);
  if (unused != null) out.push(`사진에는 ${say(unused)}`);
  return out.join('\n');
}
// 목록에 보일 짧은 글: 저장하면 실제로 달라지는 것과, 읽었지만 쓰지 않는 것만
function listNote(k) {
  const { old, unused } = fieldDiff(k), say = x => (MONEY.has(k) ? won(x) : x), name = LABELS[k];
  return [old != null && `${name} 바뀜: ${say(old)} → ${say($('#form')[k].value) || (k === 'call_type' ? '일반' : '빈칸')}`, unused != null && `${name} 그대로 둠 (사진에는 ${say(unused)})`].filter(Boolean).join('\n');
}
function fieldDiff(k) {
  const { target, extracted, typed } = pending, v = $('#form')[k].value, old = target?.[k], read = extracted[k];
  if (['order_no', 'memo', 'visit_date', 'settle_seen'].includes(k)) return {};
  const same = (k === 'remark' || k === 'action') && sameRemark(read, v); // 띄어쓰기만 다른 같은 글
  return { old: !empty(old) && tight(old) !== tight(v) ? old : null,
    unused: target && !empty(read) && tight(read) !== tight(v) && !(k in typed) && !same && !(k === 'amount' && extracted.screen_type === 'payment') ? read : null };
}
// 여러 줄 칸은 글이 다 보이는 높이로
function sizeText() {
  for (const t of $('#form').querySelectorAll('textarea')) { t.style.height = ''; if ($('#form').classList.contains('compact') && t.offsetParent && t.scrollHeight > t.clientHeight) t.style.height = t.scrollHeight + 4 + 'px'; }
}
$('#btnMoreFields').onclick = () => { $('#form').classList.add('all'); sizeText(); };
$('#preview').onclick = () => $('#preview').classList.toggle('zoom');

/* 재방문 고객: 같은 전화 뒤 4자리나 같은 건물(도로명+건물번호)의 지난 기록을 확인 화면 위에 보여줌 */
const addrKey = a => { const m = String(a || '').match(/([가-힣0-9]+(?:로|길))\s*(\d+(?:-\d+)?)/); return m ? m[1] + m[2] : ''; };
async function renderRevisit() {
  const box = $('#revisit'); box.hidden = true;
  if (pending?.mode !== 'capture') return;
  const f = $('#form'), p4 = f.phone_last4.value.replace(/\D/g, ''), ak = addrKey(f.address.value), no = f.order_no.value.replace(/\D/g, '');
  if (p4.length !== 4 && !ak) return;
  const tid = pending.target?.id;
  const hits = (await allRecords()).filter(r => r.id !== tid && (!no || r.order_no !== no))
    .map(r => ({ r, phone: p4.length === 4 && r.phone_last4 === p4, addr: !!ak && addrKey(r.address) === ak }))
    .filter(x => x.phone || x.addr)
    .sort((x, y) => (y.phone && y.addr) - (x.phone && x.addr) || _rt(y.r) - _rt(x.r));
  if (!hits.length) return;
  const both = hits.some(x => x.phone && x.addr);
  const line = ({ r, phone, addr }) => {
    const what = [r.symptom, r.action || r.remark].filter(Boolean).map(esc).join(' → ');
    const tag = phone && addr ? '' : phone ? ' <i>같은 뒤4·다른 주소</i>' : ' <i>같은 건물·다른 번호</i>';
    return `<li><b>${shortDate(r)}</b> ${what || '(내용 없음)'}${r.amount != null ? ' · ' + won(r.amount) : ''}${tag}${r.memo ? `<br><span>📝 ${esc(r.memo)}</span>` : ''}</li>`;
  };
  box.innerHTML = `<div class="rv-title">🔁 ${both ? '재방문 고객' : '지난 기록 있음'} · ${hits.length}건</div><ul>${hits.slice(0, 3).map(line).join('')}</ul>`
    + (hits.length > 3 ? `<div class="rv-more">외 ${hits.length - 3}건 (저장 뒤 홈에서 ${p4.length === 4 ? p4 + '로' : ''} 검색)</div>` : '');
  box.hidden = false;
}
// 전화 뒤4·주소를 고치면 다시 찾음
let rvTimer;
['phone_last4', 'address'].forEach(k => $('#form')[k].addEventListener('input', () => { clearTimeout(rvTimer); rvTimer = setTimeout(renderRevisit, 400); }));

const ADDR_OK = new Set(['verified', 'corrected']);
// 다시 찍으면 새 값으로 덮어씀. 단, 새 값이 의심스러운(노란) 칸이면 기존 값을 지킴:
// - 기존 주소가 실제 주소로 확인된 것이면, 확인 안 된 새 주소로 바꾸지 않음
// - 교차 확인에 걸린 칸(접수번호·금액)은 기존 값이 있으면 그대로 둠
// 정산 화면에서 온 주소인지: 출처 표시가 settle이거나, 예전 버전처럼 표시가 없고 시·도 없이 도로명부터 시작하는 주소
const SIDO = /^(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충청|충북|충남|전라|전북|전남|경상|경북|경남|제주)/;
function settleLikeAddr(r) { return r.address_src === 'settle' || (!r.address_src && !SIDO.test((r.address || '').trim())); }
// 같은 비고를 다시 읽은 것인지: 숫자가 모두 같고 글자가 몇 개만 다름
function sameRemark(a, b) {
  const n = s => String(s || '').replace(/\s/g, ''), d = s => n(s).replace(/\D/g, ''), x = n(a), y = n(b);
  return !!x && !!y && d(x) === d(y) && Math.abs(x.length - y.length) <= 2 && editDist(x, y) <= Math.max(1, Math.floor(x.length * 0.12));
}
// 줄 끝에서 갈라진 채 저장된 가격("설치/6 6")을 다시 찍어 붙은 값("설치/66")으로 읽었는지 → 이때는 새 값으로 바로잡음
const rejoined = (was, now) => /(?:^|[^\d.])\d{1,3} \d{1,3}$/.test(was || '') && was.replace(/ (?=\d+$)/, '') === now;
function overwrite(existing, incoming) {
  const out = { ...existing };
  for (const k of FIELDS) {
    if (k === 'call_type') { const c = photoCall(incoming, existing); if (c !== undefined && !((incoming.unsure || []).includes(k) && (!empty(existing[k]) || existing.call_t))) out[k] = c; continue; }
    if (empty(incoming[k])) continue;
    if (k === 'action' && rejoined(existing.action, incoming.action)) { out.action = incoming.action; continue; }
    if (!MONEY.has(k) && !empty(existing[k]) && tight(existing[k]) === tight(incoming[k])) continue; // 띄어쓰기만 다르면 저장된 글을 그대로 둠
    // 정산 화면에서 들어왔던 주소(예전 버전)는 접수 화면 주소로 항상 바꿈 — 주소 기준은 접수 화면
    if (k === 'address' && !empty(existing.address) && existing.address_ok && !settleLikeAddr(existing) && !ADDR_OK.has(incoming.address_status)) continue;
    // 비고: 회사 화면이 원본이라 새로 찍은 글로 바꿈(기사가 뒤에 덧붙여 적음). 단, 같은 글을 무료 OCR로 다시 읽은 것이면 고쳐 둔 기존 글을 지킴
    if (k === 'remark') { if (!(pending?.engine !== 'claude' && sameRemark(existing.remark, incoming.remark))) out.remark = incoming.remark; continue; }
    if (k === 'visit_date' && !empty(existing.visit_date)) continue; // 방문일은 먼저 저장된 값을 지킴
    // 완료내역의 조치내용은 정산 표의 조치와 같은 글 → 이미 저장된 글과 한두 글자만 다르면 저장된 쪽을 지킴
    if (k === 'action' && pending?.engine !== 'claude' && sameRemark(existing.action, incoming.action)) continue;
    if ((incoming.unsure || []).includes(k) && !empty(existing[k])) continue;
    // 정산 표에서 들어온 금액(매출·부가·자재·처리금액)은 접수·결제 화면에서 읽은 금액으로 덮지 않음 (검수 2026.12.15)
    if (MONEY.has(k) && existing.amount_src === 'settle' && !empty(existing[k])) continue;
    // 매출이 적힌 기록에 처리금액만 읽힌 화면이 오면 그대로 둠 (처리금액만 바뀌면 매출+부가세와 어긋남)
    if (k === 'amount' && !empty(existing.sales) && empty(incoming.sales)) continue;
    out[k] = incoming[k];
  }
  return out;
}

function updateNotice(error) {
  const n = $('#mergeNotice');
  n.classList.toggle('error', !!error);
  const msgs = [];
  if (error) {
    msgs.push(`인식 실패 — 직접 입력해 주세요. (${failReason(error)})`);
  } else if (pending.mode === 'capture') {
    const st = pending.extracted.screen_type;
    const ex = pending.extracted, was = pending.target;
    if (pending.engine === 'ocr-fallback') msgs.push(`⚠ Claude 인식이 안 돼서(${ex.claude_fail || '이유 모름'}) 무료 OCR로 읽었어요.`);
    if (was) {
      msgs.push(`접수번호 ${was.order_no} 기존 기록에 합쳐요.`);
      if (st === 'payment' && !empty(ex.amount) && !empty(was.sales) && !('amount' in pending.typed) && ex.amount !== was.amount)
        msgs.push(`매출이 이미 적혀 있어서 처리금액은 그대로 뒀어요. (읽은 금액: ${won(ex.amount)})`);
      if (isCanceledRec(was)) msgs.push('↩ 이 오더는 취소로 표시돼 있어요. 저장하면 정상 접수로 되돌려요.');
    } else if (st === 'complete' || st === 'payment') msgs.push('접수 기록이 없는 번호라 새 기록으로 저장해요.');
    else if (st === 'unknown') msgs.push('오더 화면인지 확인이 안 됐어요.');
    if (ex.done_tab && !ex.action) msgs.push('조치내용을 못 찾았어요.');
    if (ex.remark_tab && !ex.remark) msgs.push('비고 글을 못 찾았어요.');
    if (pending.unsure.has('address') && ex.address_status === 'error') msgs.push('주소 확인 서버에 연결하지 못했어요.');
    if (st === 'order' && ex.amount != null) msgs.push('금액이 있어서 완료된 오더로 저장해요.');
  }
  n.textContent = msgs.join('\n');
  n.hidden = !n.textContent;
}

$('#form').addEventListener('input', e => { e.target.classList.remove('unsure'); e.target.style.backgroundImage = ''; if (e.target.tagName === 'TEXTAREA') sizeText(); if (pending) pending.typed[e.target.name] = e.target.value; });

// 매출·부가세·처리금액은 하나를 고치면 나머지도 맞춤 (처리금액만 고치면 매출이 옛 값으로 남아 기사순익이 안 바뀌었음)
// 칸에서 나올 때(change) 한 번만 맞춤. 쓰는 도중에 맞추면 지웠다 다시 쓸 때 다른 칸 값이 사라짐. 비운 칸 때문에 다른 칸을 지우지 않음
$('#form').addEventListener('change', e => {
  const f = $('#form'), k = e.target.name; if (!MONEY.has(k)) return;
  const typed = parseAmount(f[k].value); if (typed != null) f[k].value = typed; // '5만' → 50000으로 바꿔 보여 줌
  if (k === 'material') { if (pending?.typed) pending.typed[k] = f[k].value; return; }
  const n = parseAmount(f[k].value), sales = parseAmount(f.sales.value), set = (key, v) => { f[key].value = v; f[key].classList.remove('unsure'); if (pending) delete pending.typed[key]; }; // 따라 바뀐 칸은 사람이 적은 값으로 치지 않음
  if (pending) pending.typed[k] = f[k].value;
  // 처리금액만 있는 접수 기록은 매출을 채우지 않음 (매출이 있으면 정산된 오더로 세므로)
  if (n == null || sales == null) return;
  if (k === 'amount') { const s = Math.round(n / 1.1); set('sales', s); set('vat', n - s); }
  else { if (k === 'sales') set('vat', Math.round(n / 10)); set('amount', sales + (parseAmount(f.vat.value) || 0)); }
  if (pending?.mode === 'capture') { layoutForm(); for (const m of ['sales', 'vat', 'amount']) f[m].closest('label').classList.remove('more'); } // 따라 바뀐 금액 칸도 보여 줌
});

// 접수번호를 손으로 고치면 기존 기록을 다시 찾아 합치기 대상 변경
let orderLookup = null; // 찾는 중에 저장을 누르면 끝난 뒤 저장
$('#form').order_no.addEventListener('change', e => { orderLookup = retarget(e.target.value.replace(/\D/g, '')); });
async function retarget(no) {
  if (pending?.mode !== 'capture') return;
  const p = pending, found = await findByOrderNo(no);
  if (pending !== p) return;
  if (p.extracted.calls) { // 콜 구분은 고친 접번의 줄에서 다시 고름. 읽은 줄 가운데 없으면 확인할 칸으로
    const x = p.extracted = { ...applyCall({ ...p.extracted, order_no: no }), order_no: p.extracted.order_no };
    if (no && x.calls.length && !x.calls.some(c => c.code === no.slice(-4))) x.unsure.push('call_type');
    if (!found && !p.target && !('call_type' in p.typed)) { $('#form').call_type.value = p.filled.call_type = x.call_type || ''; markUnsure(); }
  }
  if (found?.id === p.target?.id) return;
  p.target = found;
  const memo = $('#form').memo, m = p.memo, own = memo.value === m.shown ? m.own : ownMemo(memo.value, m.old);
  // 앞서 맞춘 기록에서 온 값은 버리고, 사진에서 읽은 값과 사람이 고친 칸만으로 다시 채움
  // (다른 고객 번호로 잘못 읽힌 접번을 바로잡아도 그 고객의 금액·비고·전화 뒤 4자리가 남았음)
  // 고친 금액은 읽은 값처럼 넣어서, 정산에서 온 금액은 그대로 지킴. 지운 칸은 못 읽은 칸으로 봄
  const f = $('#form'), { order_no: _no, memo: _memo, ...typed } = p.typed, read = { ...p.extracted, order_no: no };
  const SUM = ['sales', 'vat', 'amount'], sums = SUM.some(k => k in typed); // 셋은 서로 맞물린 금액
  read.unsure = (read.unsure || []).filter(k => !(k in typed) && !(sums && SUM.includes(k)));
  for (const k in typed) read[k] = MONEY.has(k) ? parseAmount(typed[k]) : null;
  // 매출·부가세·처리금액 중 안 적은 칸은 적은 칸에 맞춤 (앞서 맞춘 기록의 매출로 계산된 값은 버림)
  if (read.sales != null && 'sales' in typed) { read.vat ??= Math.round(read.sales / 10); if (!('amount' in typed)) read.amount = read.sales + read.vat; }
  else if (read.amount != null && 'amount' in typed && found?.sales != null) { read.sales = Math.round(read.amount / 1.1); read.vat = read.amount - read.sales; }
  else if (read.vat != null && 'vat' in typed && found?.sales != null) { read.sales = found.sales; read.amount = read.sales + read.vat; }
  fillForm(found ? overwrite(found, read) : read);
  p.filled = formValues();
  for (const k in typed) if (!MONEY.has(k) && (typed[k] !== '' || k === 'call_type')) f[k].value = typed[k];
  memo.value = joinMemo(found?.memo, own);
  p.memo = { old: found?.memo ?? '', own, shown: memo.value };
  memo.dispatchEvent(new Event('input')); // 말로 입력을 듣는 중이면 바뀐 글 뒤에 이어 적게 함
  markUnsure();
  updateNotice();
  renderRevisit();
}
// 메모 칸에서 기존 기록의 메모(old)를 뺀, 이번에 새로 쓴 글
function ownMemo(value, old) {
  const v = value.trim(), o = (old || '').trim(), word = /[\p{L}\p{N}]/u;
  if (!o) return v;
  if (o.includes(v)) return ''; // 그대로이거나 일부를 지운 것
  if (v.startsWith(o) && !word.test(v[o.length])) return v.slice(o.length).replace(/^[\s,./·-]+/, '');
  if (v.endsWith(o) && !word.test(v[v.length - o.length - 1])) return v.slice(0, -o.length).replace(/[\s,/·-]+$/, '');
  return v;
}
// 기존 메모 뒤에 새 메모를 다음 줄로 이어붙임 (같은 줄이 이미 있으면 그대로)
function joinMemo(old, own) {
  const o = (old || '').trim();
  return !own || o === own || o.split('\n').some(l => l.trim() === own) ? o : [o, own].filter(Boolean).join('\n');
}

function fillForm(data) {
  const f = $('#form');
  for (const k of FIELDS) f[k].value = data[k] ?? '';
}

function readForm() {
  const f = $('#form');
  const out = {};
  for (const k of FIELDS) {
    const v = f[k].value.trim();
    out[k] = v === '' ? null : v;
  }
  out.order_no = out.order_no?.replace(/\D/g, '') || null;
  out.phone_last4 = out.phone_last4?.replace(/\D/g, '').slice(-4) || null;
  for (const k of MONEY) out[k] = parseAmount(out[k]);
  return out;
}

// 기존 기록 + 새 인식값: 빈 칸만 채우고, 비고·조치·금액은 새 값 우선
function merge(existing, incoming) {
  const out = { ...existing };
  for (const k of FIELDS) {
    const v = incoming[k];
    if (empty(v)) continue;
    if (OVERWRITE.has(k) || empty(out[k])) out[k] = v;
  }
  return out;
}

// 목록에서 연 사진은 '저장 안 함'을 돌아가기로 알기 쉬워서 물음
// 문자 목록인 것은 알았는데 번호를 하나도 못 읽은 사진: 저장할 것이 없어 버리게 되므로 버릴 때 모음
async function keepBlank() {
  const k = openPhoto, ex = pending?.extracted; if (!ex?.sms_blank || ex.screen_type !== 'unknown' || !k?.file || !shotsMode()) return;
  await photoFile(k.item || k).then(f => addShot(f, { screen: 'sms', engine: engineName(pending.engine), app: APP_VERSION, key: k.key, fields: [{ k: 'phone', read: null, saved: null, yellow: true, kind: 'B' }] })).catch(e => diag('사진 못 모음: ' + (e?.name || e)));
}
const dropAsk = l => !l || confirm('이 사진을 저장하지 않고 지울까요?');
$('#btnCancel').onclick = async () => { if (saving) return; const l = openPhoto?.item; if (!dropAsk(l)) return; await keepBlank(); await finishPhoto(false); leavePhoto(l); };

// 이미 저장된 두 기록을 하나로: 방금 고친 기록(mine)의 값을 쓰고, 빈 칸은 그 번호의 기록(base)에서 채움
// typed: 이번에 사람이 고친 칸 (늘 우선)
function joinRecords(base, mine, typed) {
  const out = { ...base };
  // 금액은 섞지 않고 한쪽 것만 씀: 정산에서 온 쪽 → 둘 다 같으면 방금 고친 쪽
  const full = r => r.amount_src === 'settle' || !empty(r.sales), edited = [...MONEY].some(k => k in typed);
  const keepMoney = full(base) && !(full(mine) && (edited || base.amount_src !== 'settle' || mine.amount_src === 'settle'));
  const keepAddr = !empty(base.address) && base.address_ok && !mine.address_ok && !('address' in typed);
  for (const k of [...FIELDS, 'phone']) {
    if (k === 'memo' || k === 'settle_seen' || MONEY.has(k) || empty(mine[k])) continue;
    if (k === 'address' && keepAddr) continue;
    if (k === 'visit_date' && !empty(base[k]) && !(k in typed)) continue; // 방문일은 먼저 저장된 값
    if (k === 'call_type' && !(k in typed) && base.call_t > (mine.call_t || 0)) continue; // 콜 구분은 나중에 정한 값
    out[k] = mine[k];
  }
  if (!empty(mine.phone)) { if (mine.phone_src) out.phone_src = mine.phone_src; else delete out.phone_src; }
  if ('call_type' in typed) out.call_type = mine.call_type || null; // '일반'으로 고친 것도 고친 값
  if ('call_type' in typed || (!empty(mine.call_type) && !(base.call_t > (mine.call_t || 0)))) { if (mine.call_t) out.call_t = mine.call_t; else delete out.call_t; }
  if (keepMoney) out.material = base.material ?? mine.material ?? null;
  else if (!full(mine)) { for (const k of MONEY) out[k] = mine[k] ?? base[k] ?? null; } // 둘 다 정산 전: 빈 칸만 채움
  else { for (const k of MONEY) out[k] = mine[k] ?? null; if (mine.amount_src) out.amount_src = mine.amount_src; else delete out.amount_src; }
  if (!empty(mine.pay_method)) { if (mine.pay_guess && !empty(base.pay_method)) out.pay_method = base.pay_method; else if (mine.pay_guess) out.pay_guess = true; else delete out.pay_guess; }
  if (!empty(mine.address) && !keepAddr) { out.address_ok = mine.address_ok; if (mine.address_src) out.address_src = mine.address_src; else delete out.address_src; }
  // 정산일: 직접 고친 값 → 처리실적 화면에서 정한 값(다음 날) → 더 이른 값
  const by = mine.settle_manual && mine.settle_seen ? mine : base.settle_manual && base.settle_seen ? base : null;
  const nx = by ? null : [base, mine].filter(r => r.settle_next && r.settle_seen).map(r => r.settle_seen).sort().pop();
  if (nx) out.settle_next = true; else delete out.settle_next;
  out.settle_seen = by ? by.settle_seen : nx ?? [base.settle_seen, mine.settle_seen].filter(Boolean).sort()[0] ?? null;
  out.settle_manual = !!by;
  out.memo = joinMemo(base.memo, (mine.memo || '').trim()) || null;
  out.created_at = Math.min(base.created_at || Infinity, mine.created_at || Infinity); if (!Number.isFinite(out.created_at)) out.created_at = Date.now();
  out.canceled = isCanceledRec(base) && isCanceledRec(mine);
  out.status = computeStatus(out);
  setCheck(out, [...(base.check || []).filter(k => !(k in typed) && String(out[k] ?? '') === String(base[k] ?? '')), (mine.check || []).includes('phone') && out.phone === mine.phone && 'phone']);
  dropTel(out);
  return out;
}

// 두 기록에 서로 다르게 적혀 있어 합치면 없어지는 값 (합치기 전에 보여 줌)
function lostValues(base, mine, out) {
  const lost = [];
  for (const k of ['phone', ...FIELDS]) {
    if (k === 'order_no' || k === 'memo') continue;
    const v = [base[k], mine[k]].find(x => !empty(x) && String(x) !== String(out[k] ?? ''));
    if (v != null) lost.push(`${LABELS[k]} ${MONEY.has(k) ? won(v) : k === 'phone' ? fmtPhone(v) : v}`);
  }
  if (isCanceledRec(base) !== isCanceledRec(mine)) lost.push('취소 표시');
  return lost;
}

/* 접번은 같은데 전화 뒤 4자리와 주소가 둘 다 다르면 접번을 잘못 읽은 다른 고객일 수 있음 → 덮어쓰기 전에 물음 (사용자 결정 2026.12.26)
   하나라도 같거나 어느 쪽에 빈 칸이 있으면 묻지 않음. 정산 화면은 전화가 없어 여기 해당하지 않고, 접번 확인 표시(crossCheckAddress)로 거름 */
function sameAddr(a, b) {
  const x = splitAddress(a), y = splitAddress(b);
  const nums = s => s.replace(/\D+/g, ' ').trim(); // 행복로12번길과 행복로13번길은 다른 길
  if (x && y) return x.bno === y.bno && nums(x.road) === nums(y.road) && editDist(x.road, y.road) <= Math.max(1, Math.floor(y.road.length / 4));
  const s = addrSim(a, b);
  return s == null || s >= ADDR_SAME; // 견줄 수 없으면 같은 것으로 봄
}
function otherCustomer() {
  const { mode, target, typed, extracted } = pending;
  if (mode !== 'capture' || !target || empty(target.phone_last4) || empty(target.address)) return null;
  const get = k => (k in typed ? typed[k].trim() : extracted[k]), phone_last4 = String(get('phone_last4') ?? '').replace(/\D/g, ''), address = get('address');
  if (phone_last4.length !== 4 || empty(address) || phone_last4 === target.phone_last4 || sameAddr(address, target.address)) return null;
  return { phone_last4, address, ok: 'address' in typed || (ADDR_OK.has(extracted.address_status) && !extracted.address_guess) };
}
let closeOther = null; // 묻는 창이 열려 있으면 닫는 함수 (뒤로가기로 화면을 나갈 때)
function askOther(o) {
  const box = $('#otherAsk'), t = pending.target;
  box.querySelector('.rtWhy').textContent = `접수번호 ${t.order_no}, 다른 고객인가요?`;
  box.querySelector('.oaOld').textContent = `${t.phone_last4} · ${t.address}`;
  box.querySelector('.oaNew').textContent = `${o.phone_last4} · ${o.address}`;
  box.hidden = false;
  guardTap();
  return new Promise(resolve => {
    const end = v => { box.hidden = true; closeOther = null; resolve(v); };
    closeOther = () => end('left');
    box.querySelector('.oaFix').onclick = () => end('fix');
    box.querySelector('.oaSame').onclick = () => end('same');
  });
}

let saving = false; // 저장 중에 또 누른 것은 무시
$('#btnSave').onclick = async () => {
  if (saving) return;
  saving = true;
  try { await saveForm(); } finally { saving = false; }
};
async function saveForm() {
  document.activeElement?.blur(); // 금액을 쓰던 중에 바로 저장을 눌러도 나머지 금액 칸을 맞춤
  try { await orderLookup; } catch { await (orderLookup = retarget($('#form').order_no.value.replace(/\D/g, ''))); } // 찾다가 오류가 났으면 한 번 더
  // 접수번호를 고치고 바로 저장을 눌러도 기존 기록을 찾은 뒤 합침
  if (!pending) return;
  const v = readForm();
  const bad = [...MONEY].find(k => $('#form')[k].value.trim() && v[k] == null);
  if (bad) { toast(`${LABELS[bad]}: 숫자로 적어 주세요`); $('#form')[bad].focus(); return; }
  if (!v.order_no && !v.phone_last4) {
    toast('접수번호나 전화 뒤 4자리 중 하나는 있어야 해요');
    return;
  }
  if (v.phone_last4 && v.phone_last4.length !== 4) {
    toast('전화번호 뒤 4자리를 확인해 주세요');
    return;
  }
  if (v.order_no && v.order_no.length !== 6 && v.order_no !== pending.target?.order_no) { toast('접수번호 6자리를 확인해 주세요'); $('#form').order_no.focus(); return; }
  const other = otherCustomer();
  if (other) {
    const a = await askOther(other);
    if (a === 'left' || !pending) return;
    if (a === 'fix') { pending.yellow.add('order_no'); const n = $('#form').order_no; n.classList.add('unsure'); n.focus(); n.select(); return; }
    v.phone_last4 = other.phone_last4; v.address = pending.filledAddress = other.address; pending.addrOk = other.ok;
  }
  const { rec, revived } = buildRecord(v); setCheck(rec, seenKeys());
  // 수정 화면에서 접번을 이미 있는 번호로 바꾸면 그 기록과 합침 (같은 접번이 2건 생겼음)
  const same = pending.mode === 'edit' && v.order_no !== pending.target.order_no ? await findByOrderNo(v.order_no) : null;
  if (same && same.id !== rec.id) {
    const one = joinRecords(same, rec, pending.typed), lost = lostValues(same, rec, one);
    if (!confirm(`접수번호 ${v.order_no} 기록이 이미 있어요.\n(${[same.phone_last4, same.address || same.symptom].filter(Boolean).join(' · ') || '내용 없음'})\n두 기록을 하나로 합칠까요?` + (lost.length ? `\n\n없어지는 값: ${lost.join(', ')}` : ''))) return;
    one.updated_at = Date.now();
    await replaceRecords(one, rec.id);
    await fixShot(pending.target, one, fixedKeys()).catch(() => {});
    toast('두 기록을 합쳤어요');
    backToHome();
    return;
  }
  await storeRecord(rec);
  toast(revived ? '기존 기록에 합치고 정상 접수로 되돌렸어요' : pending.target ? '기존 기록에 합쳤어요' : '저장했어요');
  pending = null;
  const l = openPhoto?.item;
  await finishPhoto(true);
  // 저장 후에는 첫 화면(검색)으로. 방금 저장한 기록이 최근 기록 맨 위에 보임
  $('#q').value = '';
  leavePhoto(l);
}
/* 확인 필요(check): 노란 채로 한꺼번에 저장한 칸 이름들. 다음 사진에서 확실하게 읽히거나 사람이 확인하면 지움 */
function setCheck(rec, keys) { const c = [...new Set(keys.filter(k => k && (k !== 'phone' || rec.phone)))]; if (c.length) rec.check = c; else delete rec.check; }
// 목록에서 한꺼번에 저장할 때: 전에 남은 것 중 이번에 확실히 읽은 칸은 빼고, 이번에 노란 칸을 더함
function unseenKeys(rec, more) {
  const { extracted: ex, unsure, target } = pending;
  const sure = k => (!empty(ex[k]) || (k === 'call_type' && ex.call_plain)) && !unsure.has(k) && !(ex.unsure || []).includes(k) && String(rec[k] ?? '') === String(ex[k]);
  return [...(target?.check || []).filter(k => !sure(k)), ...[...unsure], ...more, ex.done_tab && !ex.action && 'action', ex.remark_tab && !ex.remark && 'remark', ex.screen_type === 'unknown' && 'order_no'];
}
// 확인 화면에서 저장: 사람이 본 칸은 확인된 것. 새 사진을 합칠 때 화면에 안 나온 칸(이 사진에 없던 값)은 그대로 둠
const seenKeys = () => (pending.mode === 'edit' ? (pending.target?.check || []).filter(k => k === 'phone') : // 수정 화면에는 휴대폰 칸이 없음
  (pending.target?.check || []).filter(k => empty(pending.extracted[k]) && !(k === 'call_type' && pending.extracted.call_plain) && !(k in pending.typed)));
// 문자에서 넣은 휴대폰번호인데 뒤 4자리가 바로잡혔으면 남의 번호임
function dropTel(rec) {
  if (rec.phone_src !== 'sms' || !rec.phone_last4 || String(rec.phone || '').endsWith(rec.phone_last4)) return;
  rec.phone = null; delete rec.phone_src; setCheck(rec, (rec.check || []).filter(k => k !== 'phone'));
}
// 확인 화면의 값(v)으로 저장할 기록을 만듦. revived: 취소였던 오더가 되살아남
function buildRecord(v) {
  // 날짜 칸에 안 보이는 예전 꼴(12/14)의 방문일은 고치지 않았으면 그대로 둠
  if (!v.visit_date && pending.target?.visit_date && !('visit_date' in pending.typed)) v.visit_date = pending.target.visit_date;
  // 원본 사진은 저장하지 않음 (인식·확인 화면에서만 메모리로 사용)
  const rec = pending.target ? { ...pending.target, ...v } : { ...v, created_at: Date.now() };
  // 주소 확인 여부: 확인된 주소 그대로이거나, 사람이 직접 고쳐 쓴 주소면 확인된 것으로 봄
  rec.address_ok = !v.address ? false : v.address !== pending.filledAddress ? true : !!pending.addrOk;
  // 주소 출처: 접수·결제 화면이나 사람이 쓴 주소. 예전 정산 주소를 그대로 둔 경우만 settle 유지
  if (!v.address) delete rec.address_src;
  else if (!(pending.target?.address_src === 'settle' && v.address === pending.target.address)) rec.address_src = 'intake';
  if ((v.settle_seen ?? null) !== (pending.target?.settle_seen ?? null)) { rec.settle_manual = !!v.settle_seen; delete rec.settle_next; }
  if ('call_type' in pending.typed) rec.call_t = Date.now(); // 직접 고른 콜 구분은 그 뒤에 찍은 사진만 바꿈
  else if (pending.mode === 'capture') { // 사진으로 정한 콜 구분은 찍은 시각을 남김 (정산 화면과 같은 규칙)
    const c = photoCall(pending.extracted, pending.target);
    if (c !== undefined && c === (v.call_type || null)) rec.call_t = pending.shot.t;
  }
  dropTel(rec);
  // 취소였던 오더의 화면을 새로 찍어 합치면 다시 살아난 오더 → 정상으로 (수정 화면에서 고친 경우는 그대로)
  const revived = pending.mode === 'capture' && pending.target && isCanceledRec(pending.target);
  if (pending.target && (v.pay_method || null) !== (pending.target.pay_method || null)) delete rec.pay_guess; // 결제를 직접 고침
  if (revived) rec.canceled = false;
  else if (pending.target && isCanceledRec(pending.target)) rec.canceled = true; // 예전 기록(status만 취소)을 수정해도 취소 유지
  return { rec, revived };
}
// 확인 화면에서 읽은 값과 저장한 값. 인터넷·API 키 문제 등으로 아예 읽지 못한 사진은 인식 문제가 아니라서 뺌
function confirmLog(rec, unseen) {
  const { extracted: ex, typed, yellow, engine, error, target } = pending;
  if (!shotsMode() || error) return null;
  const absent = k => ['phone_last4', 'address'].includes(k) && ['complete', 'payment'].includes(ex.screen_type) && empty(ex[k]); // 원래 이 화면에 없는 칸
  const fields = FIELDS.filter(k => k !== 'memo' && k !== 'settle_seen' && (!empty(ex[k]) || k in typed || yellow.has(k)))
    .map(k => {
      const kept = k === 'amount' && target?.amount_src === 'settle' && !(k in typed) && !empty(ex[k]) && ex[k] !== rec[k];
      return { k, no: rec.order_no, rid: rec.id, read: ex[k] ?? null, saved: rec[k] ?? null, yellow: (yellow.has(k) || (kept && (ex.unsure || []).includes(k))) && !absent(k), typed: k in typed, unseen, kept };
    });
  return { screen: ex.screen_type || 'unknown', engine: engineName(engine), app: APP_VERSION, address_read: ex.address_read, fields };
}
const engineName = e => (e === 'claude' ? `Claude (${settings.model})` : e === 'ocr-fallback' ? '무료 OCR (Claude 실패)' : '무료 OCR');
// 정산 화면: 저장에 넣은 줄마다. 부가세는 매출을 고치면 따라 바뀌므로 매출이 그대로일 때만 봄
function batchLog(used) {
  if (!shotsMode()) return null;
  const fields = [];
  for (const [i, r] of batch.rows.entries()) {
    const was = batch.read[i], flags = was.flags || [], flag = re => flags.some(f => re.test(f)), off = !!was.line; // off: 확인하라고 꺼 둔 줄
    if (!used.has(r)) { if (off) fields.push({ k: 'rows', no: was.order_no, read: ['저장 안 한 줄', ...flags].join(', '), saved: null, yellow: true, kind: 'B' }); continue; }
    const add = (k, yellow, read = was[k], saved = r[k], typed = true) => fields.push({ k, no: r.order_no, rid: used.get(r), unseen: !!batch.auto, read: read ?? null, saved: saved ?? null, yellow, typed });
    const noDoubt = !/^\d{6}$/.test(was.order_no || '') || flag(/접번|^주소 다름/) || (off && flag(/보정/));
    add('order_no', noDoubt, was.order_ocr, r.order_no, noDoubt || r.order_no !== was.order_no); // 앱이 기존 기록과 맞춰 스스로 바로잡은 접번은 틀린 것으로 치지 않음
    add('sales', was.sales == null || flag(/금액|매출/));
    if (was.sales === r.sales) add('vat', was.vat == null || flag(/부가/));
    add('material', was.material == null || flag(/자재/));
    if (!was.pay_guess && !was.pay_kept) add('pay_method', flag(/결제/));
    add('call_type', flag(/콜 구분/), was.call_type || '일반', r.call_type || '일반');
    add('action', !!was.action_odd);
    if (was.visit_date || r.visit_date) add('visit_date', flag(/방문일/));
  }
  if (batch.missing) fields.push({ k: 'rows', read: `${batch.missing}줄 못 읽음`, saved: null, yellow: true, kind: 'B' });
  return { screen: 'settlement', engine: engineName(batch.engine), app: APP_VERSION, fields };
}
// 상세에서 고친 칸. 부가세·처리금액을 고치면 매출도 따라 바뀜
const fixedKeys = () => { const t = Object.keys(pending.typed); return t.some(k => k === 'vat' || k === 'amount') ? [...t, 'sales'] : t; };
async function storeRecord(rec, unseen = false) {
  rec.status = computeStatus(rec);
  rec.updated_at = Date.now();
  rec.id = await saveRecord(rec);
  if (pending.mode === 'edit') await fixShot(pending.target, rec, fixedKeys()).catch(() => {});
  else {
    if (!unseen && pending.target?.check && !rec.check) await fixShot(pending.target, rec, []).catch(() => {}); // 새 사진을 보며 확인함
    shotLog = confirmLog(rec, unseen);
  }
  // 무료 OCR이 읽은 글자를 사람이 고쳤으면 기억 (다음에 같은 글자를 또 틀리면 자동으로 고침)
  if (pending.mode === 'capture' && pending.engine !== 'claude')
    for (const k of ['address', 'symptom', 'remark', 'action']) if (pending.extracted?.[k] && rec[k]) learn(pending.extracted[k], rec[k]);
}

// 확인 화면 → 첫 화면. (상세에서 수정으로 들어온 경우에도 첫 화면까지 돌아감)
// 어떤 작업(저장·취소·삭제·메모·설정 등)을 마쳐도 첫 화면으로
function backToHome() {
  pending = null;
  $('#q').value = '';
  unwindHome();
  refreshHome();
  show('viewHome');
}

/* ---------- 홈: 검색 ---------- */
const q = $('#q');
let blurTimer;
q.addEventListener('input', () => {
  q.value = q.value.replace(/\D/g, '').slice(0, 6);
  clearTimeout(blurTimer);
  refreshHome(true);
});

let bandNow = null; // 이번에 찍은 사진의 띠. 띠 사진 다음에 정산 화면을 저장하면 그 기록까지 넣어 다시 맞춤
// 첫 화면 맨 위 카드: 이번 달 기사순익·단가. 저장·삭제·취소 뒤 첫 화면으로 올 때마다 다시 계산
async function refreshEarn() {
  const all = await allRecords();
  if (bandNow && useBand(bandNow, all)) bandNow = null; // 딱 맞았으면 끝. 그 뒤에 바뀐 기록은 monthStats가 더하고 뺌
  const s = monthStats(all);
  // 빠짐 방지: 마지막 정산 촬영일과, 정산 화면에 아직 안 나온 오더
  const last = [localStorage.lastSettleShot, ...all.map(r => (r.settle_seen && r.settle_next ? addDay(r.settle_seen, -1) : r.settle_seen))].filter(d => d && d <= today()).sort().pop();
  const days = last ? Math.round((Date.parse(today()) - Date.parse(last)) / 86400e3) : null;
  const pend = pendingSettle(all), old = pend.filter(r => r.old).length;
  const el = $('#settleInfo');
  el.className = 'earn-sub settle-info' + (days == null || days >= 12 || old ? ' bad' : days >= 4 ? ' warn' : '');
  el.innerHTML = (last ? `마지막 정산 촬영 ${last.slice(5).replace('-', '/')} (${days ? days + '일 전' : '오늘'})` : '정산 화면을 아직 안 찍었어요')
    + (pend.length ? `<br><u>정산에 아직 안 나온 오더 ${pend.length}건${old ? ` (13일 넘음 ${old}건)` : ''} ›</u>` : '');
  $('#earnMonth').textContent = `${s.month}월 기사순익`;
  $('#earnSum').textContent = won(s.earn);
  $('#earnUnit').textContent = s.unitPrice != null ? won(s.unitPrice) : '-';
}

// 정산 화면에 아직 안 나온 오더: 취소 아님 + 정산 금액 없음 + 최근 45일 안. old = 방문(저장) 13일 넘음 → 지난정산에서 곧 사라짐
function pendingSettle(all) {
  const now = Date.parse(today() + 'T00:00:00');
  return all.filter(r => r.status !== 'canceled' && r.canceled !== true && !isSettled(r) && now - _rt(r) < 45 * 86400e3)
    .map(r => Object.assign(r, { old: now - _rt(r) > 13 * 86400e3 }));
}
let pendingMode = false, checkMode = false; // 홈 목록을 정산에 안 나온 오더 / 확인할 기록만 보기
$('#checkNudge').onclick = () => { checkMode = !checkMode; pendingMode = false; refreshHome(); };

let homeTurn = 0;
async function refreshHome(typing = false) {
  const turn = ++homeTurn, stale = () => turn !== homeTurn; // 빨리 이어 치면 먼저 시작한 검색이 늦게 끝나 새 결과를 덮는 것을 막음
  refreshEarn();
  refreshBackupNudge();
  refreshPendingNudge();
  const v = q.value;
  let list, title;
  const qa = $('#qAddr').hidden ? '' : $('#qAddr').value.replace(/\s/g, '');
  if (qa.length >= 2 && !v) {
    list = (await allRecords()).filter(r => [r.address, r.tech_address].some(a => String(a || '').replace(/\s/g, '').includes(qa)))
      .sort((x, y) => _rt(y) - _rt(x));
    if (stale()) return;
    $('#homeFilter').hidden = true;
    $('#resultTitle').textContent = list.length ? `주소 '${$('#qAddr').value.trim()}' · ${list.length}건 (최근 순)` : `주소 '${$('#qAddr').value.trim()}' 기록 없음`;
    $('#results').innerHTML = list.map(itemHTML).join('');
    return;
  }
  const checks = (await allRecords()).filter(r => r.check), nudge = $('#checkNudge');
  if (stale()) return;
  nudge.hidden = !checks.length; if (!checks.length) checkMode = false;
  nudge.textContent = checkMode ? '모든 기록 보기' : `🟡 확인할 기록 ${checks.length}건 ›`;
  if (checkMode && v.length !== 4 && v.length !== 6) {
    $('#homeFilter').hidden = true;
    $('#resultTitle').textContent = `확인할 기록 ${checks.length}건`;
    $('#results').innerHTML = byOrderNo(checks).map(itemHTML).join('');
    return;
  }
  if (pendingMode && v.length !== 4 && v.length !== 6) {
    list = pendingSettle(await allRecords());
    if (stale()) return;
    title = list.length ? `정산에 아직 안 나온 오더 ${list.length}건` : '정산에 안 나온 오더가 없어요.';
    $('#homeFilter').hidden = true;
    $('#resultTitle').textContent = title;
    $('#results').innerHTML = byOrderNo(list).map(r => itemHTML(r, true)).join('');
    return;
  }
  if (v.length === 4) {
    list = await searchByLast4(v);
    if (stale()) return;
    title = list.length ? `전화 뒤 ${v} · ${list.length}건` : `${v} 기록 없음 (접수번호는 6자리로 검색)`;
    // 키보드 내려서 결과 보이게. 접수번호 6자리를 이어서 치는 중일 수 있어 1초 기다림
    if (list.length && typing) blurTimer = setTimeout(() => { if (q.value === v) q.blur(); }, 1000);
  } else if (v.length === 6) {
    list = await searchByOrderNo(v);
    if (stale()) return;
    title = list.length ? `접수번호 ${v}` : `접수번호 ${v} 기록 없음`;
    if (list.length) q.blur();
  } else {
    // 미결(접수)은 달이 지나도 끝날 때까지 모두 보임(사용자 2027.1.1). 완료·취소는 체크하면 이번 달 1일부터의 것만
    const now = new Date(), from = new Date(now.getFullYear(), now.getMonth(), 1).getTime(), m = now.getMonth() + 1;
    // 상태 값이 옛것인 기록도 조치·금액이 있으면 끝난 것으로 봄. 취소는 이번 달에 표시한 것도 보임(지난달 미결을 잘못 취소해도 되살릴 수 있게)
    const isOpen = r => r.status !== 'complete' && !isCanceledRec(r) && computeStatus(r) === 'received';
    const all = (await allRecords()).filter(r => isOpen(r) || recordTime(r) >= from || (isCanceledRec(r) && r.updated_at >= from));
    if (stale()) return;
    const cxs = all.filter(isCanceledRec), open = all.filter(isOpen), dones = all.filter(r => !isCanceledRec(r) && !isOpen(r));
    const on = [], off = [];
    for (const [name, l, box] of [['완료', dones, '#showDone'], ['취소', cxs, '#showCanceled']]) if (l.length) ($(box).checked ? on : off).push([name, l]);
    const say = l => l.map(([name, x]) => `${name} ${x.length}건`).join(' · ');
    list = [...open, ...on.flatMap(([, l]) => l)];
    title = all.length
      ? [`미결 ${open.length}건`, ...(on.length ? [say(on)] : [])].join(' · ') + (off.length ? ` (${m}월 ${say(off)} 숨김)` : '')
      : '미결 오더가 없어요. 아래 버튼으로 오더 화면을 넣어주세요.';
  }
  $('#homeFilter').hidden = v.length === 4 || v.length === 6;
  $('#resultTitle').textContent = title;
  $('#results').innerHTML = byOrderNo(list).map(itemHTML).join('');
}

// 기록 날짜: 방문일이 있으면 방문일, 없으면 저장한 때
function recordTime(r) {
  const t = r.visit_date ? new Date(r.visit_date + 'T00:00:00').getTime() : NaN;
  return Number.isFinite(t) ? t : (r.created_at || 0);
}
// 접수번호 오름차순(오래된 오더가 위). 접수번호가 없는 기록은 맨 아래, 저장한 순서대로
function byOrderNo(list) {
  return [...list].sort((a, b) => {
    const x = a.order_no ? Number(a.order_no) : Infinity, y = b.order_no ? Number(b.order_no) : Infinity;
    return x !== y ? x - y : (a.created_at || 0) - (b.created_at || 0);
  });
}
$('#showDone').onchange = $('#showCanceled').onchange = () => refreshHome();
$('#btnAddrSearch').onclick = () => {
  const i = $('#qAddr'), open = i.hidden;
  i.hidden = !open; i.value = ''; q.value = '';
  $('#btnAddrSearch').textContent = open ? '✕ 주소 찾기 닫기' : '🏢 주소로 찾기';
  if (open) i.focus();
  refreshHome();
};
$('#qAddr').addEventListener('input', () => { if (q.value) q.value = ''; refreshHome(); });
q.addEventListener('focus', () => { if (!$('#qAddr').hidden && $('#qAddr').value) { $('#qAddr').value = ''; refreshHome(); } });

function updateLearnInfo() {
  const n = learnedCount();
  $('#learnInfo').innerHTML = n ? `무료 OCR: 내가 고친 글자 ${n}개를 기억하고 있어요. 같은 글자를 또 틀리면 자동으로 고쳐요. <button id="btnClearLearn" class="linkbtn" type="button">기억 지우기</button>` : '무료 OCR: 확인 화면에서 글자를 고쳐 저장하면 기억해 두고, 다음에 같은 글자를 또 틀리면 자동으로 고쳐요.';
  const b = $('#btnClearLearn'); if (b) b.onclick = () => { if (confirm('기억한 고친 글자를 모두 지울까요?')) { clearLearned(); updateLearnInfo(); toast('지웠어요'); } };
}
/* 백업 알림: 한 달에 한 번. 이번 달에 백업한 적이 없고 7일이 지났으면(한 번도 안 했으면 기록 10건부터) 홈에 알림 */
const ymOf = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
async function refreshBackupNudge() {
  const n = (await allRecords()).length, last = Number(localStorage.getItem('lastBackupAt') || 0);
  const days = last ? Math.floor((Date.now() - last) / 86400e3) : null;
  const b = $('#backupNudge');
  let need = last ? ymOf(last) !== ymNow() && days >= 7 && n > 0 : n >= 10;
  // 자동으로 보내는 폰: 저절로 가므로 달이 바뀌고 이레가 지나도록 못 보냈을 때만. 마지막 백업 뒤로 바뀐 것이 없으면 알릴 일이 아님
  if (need && last && autoBackupCfg()) need = (new Date().getDate() > 7 || ymOf(last) !== ymNow(-1)) && localStorage.getItem('lastBackupSig') !== await backupSig();
  b.hidden = !need;
  if (need) b.textContent = last ? `💾 백업한 지 ${days}일 됐어요 · 지금 백업하기` : `💾 기록 ${n}건 · 아직 백업 안 했어요 · 지금 백업하기`;
}
$('#backupNudge').onclick = () => { openSettings(); setTimeout(() => $('#btnBackSend').scrollIntoView({ block: 'center' }), 60); };
$('#settleInfo').onclick = () => { pendingMode = !pendingMode; checkMode = false; refreshHome(); };

const STATUS_BADGE = {
  complete: '<span class="badge complete">완료</span>',
  received: '<span class="badge received">접수</span>',
  canceled: '<span class="badge canceled">취소</span>',
};
// 날짜 표시: 방문일이 있으면 방문일(26.11.28), 없으면 저장일시
const shortDate = r => (r.visit_date ? r.visit_date.slice(2).replace(/-/g, '.') : fmtDate(r.created_at));

// 결제 표시. 결제 칸이 안 보여 기본값으로 넣은 것은 '통장(추정)'
const payText = r => (r.pay_method ? r.pay_method + (r.pay_guess ? '(추정)' : '') : '');
const checkNames = r => r.check.map(k => LABELS[k] || k).join(', ');
// cancelBtn: '정산에 아직 안 나온 오더' 목록에서만 줄마다 취소 표시 버튼 (취소가 빠지면 단가가 회사보다 높게 나옴)
function itemHTML(r, cancelBtn) {
  const e = earnOf(r);
  const money = [r.amount != null ? won(r.amount) : '', r.material ? `자재 ${won(r.material)}` : '', e != null ? `기사순익 ${won(e)}` : '', payText(r)]
    .filter(Boolean).join(' · ');
  return `<div class="item ${r.status === 'canceled' ? 'is-canceled' : ''}${cancelBtn === true ? ' has-cancel' : ''}" data-id="${r.id}">
    <div class="top"><span>${shortDate(r)} · ${esc(r.phone_last4 || '----')} · #${esc(r.order_no || '')}${r.call_type ? `<span class="callbadge">${esc(r.call_type)}콜</span>` : ''}</span>${STATUS_BADGE[r.status] || ''}</div>
    ${r.check ? `<div class="checkline">확인: ${checkNames(r)}</div>` : ''}
    <div class="addr">${esc(r.address || '(주소 없음)')}</div>
    ${r.tech_address ? `<div class="muted">기사 입력: ${esc(r.tech_address)}</div>` : ''}
    <div class="muted">${esc(r.symptom || '')}${r.action ? ' · 조치 ' + esc(r.action) : ''}${money ? ' · ' + money : ''}</div>
    ${r.remark ? `<div class="muted remark">비고 ${esc(r.remark)}</div>` : ''}
    ${cancelBtn === true ? '<button class="item-cancel" type="button">취소 표시</button>' : ''}
  </div>`;
}

/* ---------- 월별 내역 (정산일 기준) ---------- */
const monthView = { month: '', filter: 'all', y: 0, mode: 'list', sort: 'settle', dir: 1, sx: 0, sy: 0 };
const WD = '일월화수목금토';
const md = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} (${WD[d.getDay()]})`; };
async function renderMonth(month) {
  const months = await reportMonths(), sel = $('#monthSel');
  month = months.includes(month) ? month : months[0];
  monthView.month = month;
  sel.innerHTML = months.map(m => `<option value="${m}">${ymLabel(m)}</option>`).join('');
  sel.value = month;
  $('#btnMonthPrev').disabled = months.indexOf(month) >= months.length - 1;
  $('#btnMonthNext').disabled = months.indexOf(month) <= 0;
  const d = await monthData(month), s = d.st;
  const special = d.settled.filter(r => r.call_type && ['P', 'N', 'PC'].includes(r.call_type)).length;
  $('#monthSum').innerHTML = `
    <div class="earn-row"><div><div class="earn-label">${d.m}월 기사순익</div><div class="earn-big">${won(s.earn)}</div></div>
      <div class="earn-right"><div class="earn-label">단가</div><div class="earn-big">${s.unitPrice != null ? won(s.unitPrice) : '-'}</div></div></div>
    <div class="mgrid">
      <div><span>정산 오더</span><b>${d.settled.length}건</b><small>${special || s.canceled ? [`일반 ${s.normal}`, special && `P·N·PC ${special}`, s.canceled && `취소 ${s.canceled}`].filter(Boolean).join(' · ') : ''}</small>${s.company ? `<small>업무폰 단가에 맞춤</small>` : ''}</div>
      <div><span>매출</span><b>${won(d.sales)}</b></div>
      <div><span>자재</span><b>${won(d.material)}</b></div>
      <div><span>처리금액</span><b>${won(d.amount)}</b><small>부가세 포함</small></div>
    </div>`;
  $('#monthStrip').innerHTML = `<span><small>${d.m}월 기사순익</small><b>${won(s.earn)}</b></span><span><small>단가</small><b>${s.unitPrice != null ? won(s.unitPrice) : '-'}</b></span>`
    + `<span><small>정산</small><b>${d.settled.length}건</b></span><button id="btnStripMail" aria-label="엑셀 메일">📧</button>`;
  const table = monthView.mode === 'table';
  $('#monthSum').hidden = table; $('#monthStrip').hidden = !table;
  document.querySelectorAll('.mtabs button').forEach(b => b.classList.toggle('on', b.dataset.mode === monthView.mode));
  $('#viewMonth').classList.toggle('is-table', table);
  const groups = { all: d.list, settled: d.settled, pend: d.pend, canceled: d.canceled };
  if (!groups[monthView.filter]?.length && monthView.filter !== 'all') monthView.filter = 'all';
  const names = { all: '전체', settled: '정산됨', pend: '정산 전', canceled: '취소' };
  $('#monthChips').innerHTML = Object.keys(names).filter(k => k === 'all' || groups[k].length)
    .map(k => `<button data-f="${k}" class="chip${monthView.filter === k ? ' on' : ''}">${names[k]} ${groups[k].length}</button>`).join('');
  const list = groups[monthView.filter];
  if (!list.length) { $('#monthList').innerHTML = `<p class="muted center">${ymLabel(month)} 기록이 없어요.</p>`; return; }
  if (table) { renderSheet(list, d); return; }
  // 정산일별로 묶음 (최근 날짜가 위). 정산 전·취소는 따로 맨 아래
  const by = new Map();
  for (const r of list) {
    const k = d.pend.includes(r) ? 'pend' : d.canceled.includes(r) ? 'cancel' : String(new Date(settleTimeOf(r)).setHours(0, 0, 0, 0));
    if (!by.has(k)) by.set(k, []); by.get(k).push(r);
  }
  const keys = [...by.keys()].filter(k => k !== 'pend' && k !== 'cancel').sort((a, b) => b - a)
    .concat(['pend', 'cancel'].filter(k => by.has(k)));
  $('#monthList').innerHTML = keys.map(k => {
    const rs = byOrderNo(by.get(k)), e = rs.reduce((t, r) => t + (earnOf(r) || 0), 0);
    const title = k === 'pend' ? `정산 전 · ${rs.length}건 <small>정산 화면에 아직 안 나옴</small>` : k === 'cancel' ? `취소 · ${rs.length}건`
      : `${md(Number(k))} 정산 · ${rs.length}건${e ? ` · 기사순익 ${won(e)}` : ''}`;
    return `<h3 class="mgroup">${title}</h3>` + rs.map(itemHTML).join('');
  }).join('');
}
// 표 보기: 엑셀처럼 한 줄에 한 오더. 머리줄·정산일·뒤4는 고정, 아래 합계줄 고정, 제목 누르면 정렬
const num = n => (n == null || n === '' ? '' : Math.round(n).toLocaleString('ko-KR'));
const mdd = t => { const x = new Date(t); return `${x.getMonth() + 1}/${x.getDate()}`; };
const SHEET = [
  // [제목, 칸 class, 보이는 값, 정렬 값]
  ['정산일', 'c-date fz1', (r, k) => k === 'pend' ? '<i class="t-pend">정산 전</i>' : k === 'cancel' ? '<i class="t-cancel">취소</i>' : mdd(settleTimeOf(r)), (r, k) => (k === 'pend' ? 9e15 : k === 'cancel' ? 9.1e15 : settleTimeOf(r))],
  ['뒤4', 'c-p4 fz2', r => esc(r.phone_last4 || ''), r => r.phone_last4 || ''],
  ['방문', 'c-date', r => (/^\d{4}-\d\d-\d\d$/.test(r.visit_date || '') ? mdd(r.visit_date + 'T00:00:00') : esc(r.visit_date || '')), r => r.visit_date || ''],
  ['접수번호', 'c-no', r => esc(r.order_no || ''), r => Number(r.order_no) || 0],
  ['주소', 'c-addr', r => esc(r.address || ''), r => r.address || ''],
  ['조치', 'c-act', r => esc(r.action || r.symptom || ''), r => r.action || r.symptom || ''],
  ['콜', 'c-call', r => esc(r.call_type || ''), r => r.call_type || ''],
  ['매출', 'c-n', r => num(salesOf(r)), r => salesOf(r) ?? -1],
  ['자재', 'c-n', r => num(r.material), r => r.material ?? -1],
  ['기사순익', 'c-n c-earn', r => num(earnOf(r)), r => earnOf(r) ?? -1],
  ['결제', 'c-pay', r => esc(payText(r)), r => r.pay_method || ''],
  // 빈 칸이 많은 열이라 제목을 한 번 누르면 값이 있는 줄부터 보이게 함
  ['휴대폰', 'c-tel', r => esc(fmtPhone(String(r.phone || ''))), r => String(r.phone || '\uffff')],
  ['비고', 'c-rem', r => esc(r.remark || ''), r => String(r.remark || '\uffff')],
];
function renderSheet(list, d) {
  const kind = r => (d.pend.includes(r) ? 'pend' : d.canceled.includes(r) ? 'cancel' : '');
  const ci = Math.max(0, SHEET.findIndex(c => c[0] === monthView.sort)), dir = monthView.dir;
  const rows = [...list].sort((a, b) => {
    const x = SHEET[ci][3](a, kind(a)), y = SHEET[ci][3](b, kind(b));
    return (x < y ? -1 : x > y ? 1 : 0) * dir || (Number(a.order_no) || 0) - (Number(b.order_no) || 0);
  });
  // 합계는 위 요약·엑셀과 같게 정산된 오더만 ('정산 전'만 골라 볼 때는 보이는 오더의 합)
  const live = rows.filter(r => kind(r) !== 'cancel' && (monthView.filter === 'pend' || earnOf(r) != null)), sum = f => live.reduce((t, r) => t + (f(r) || 0), 0);
  const foot = { '정산일': `합계`, '뒤4': `${rows.length}건`, '매출': num(sum(salesOf)), '자재': num(sum(r => r.material)), '기사순익': num(sum(earnOf)) };
  $('#monthList').innerHTML = `<div class="xsheet" id="sheet"><table>
    <thead><tr>${SHEET.map(([t, c], i) => `<th class="${c}" data-sort="${t}">${t}${i === ci ? (dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r, n) => { const k = kind(r); return `<tr data-id="${r.id}" class="${k ? 'k-' + k : ''}${n % 2 ? ' odd' : ''}">${SHEET.map(([, c, f]) => `<td class="${c}">${f(r, k)}</td>`).join('')}</tr>`; }).join('')}</tbody>
    <tfoot><tr>${SHEET.map(([t, c]) => `<td class="${c}">${foot[t] ?? ''}</td>`).join('')}</tr></tfoot>
  </table></div><p class="muted xsheet-hint">← 옆으로 밀면 금액이 보여요 · 줄을 누르면 상세 · 제목을 누르면 정렬</p>`;
  fitSheet();
}
// 표가 화면 아래까지만 차게 (페이지는 안 움직이고 표 안에서 위아래·옆으로 스크롤)
function fitSheet() {
  const s = $('#sheet'); if (!s || $('#viewMonth').hidden) return;
  // 두 번째 고정 칸(뒤4)은 첫 칸 실제 너비만큼 띄움 (화면에 보일 때만 잴 수 있음)
  const f1 = s.querySelector('th.fz1'); if (f1) s.style.setProperty('--fz2', f1.offsetWidth + 'px');
  const tb = $('#tabBar').hidden ? 0 : $('#tabBar').offsetHeight;
  s.style.maxHeight = Math.max(240, innerHeight - s.getBoundingClientRect().top - tb - 30) + 'px';
}
addEventListener('resize', fitSheet);
async function openMonth(month, mode = 'list') {
  monthView.filter = 'all'; monthView.y = 0; monthView.mode = mode; monthView.sx = monthView.sy = 0;
  await renderMonth(month || ymNow(0));
  goTab('viewMonth', { month: monthView.month });
  fitSheet();
}
const moveMonth = async step => {
  const months = await reportMonths(), i = months.indexOf(monthView.month) - step;
  if (months[i]) { await renderMonth(months[i]); replaceView({ view: 'viewMonth', month: months[i] }); scrollTo(0, 0); }
};
$('#monthSel').onchange = async e => { await renderMonth(e.target.value); replaceView({ view: 'viewMonth', month: monthView.month }); scrollTo(0, 0); };
$('#btnRepList').onclick = () => openMonth($('#repMonth').value, localStorage.getItem('monthMode') || 'list');
$('#btnMonthPrev').onclick = () => moveMonth(-1);
$('#btnMonthNext').onclick = () => moveMonth(1);
$('#monthChips').onclick = e => { const b = e.target.closest('[data-f]'); if (!b) return; monthView.filter = b.dataset.f; renderMonth(monthView.month); };
$('#monthList').addEventListener('click', e => {
  const th = e.target.closest('th[data-sort]');
  if (th) {
    const t = th.dataset.sort, x = $('#sheet').scrollLeft, at = th.offsetLeft;
    monthView.dir = monthView.sort === t ? -monthView.dir : 1; monthView.sort = t;
    // 표를 새로 그려도 누른 제목이 같은 자리에 있게 함 (▲가 옮겨 가면 칸 너비가 조금 바뀜. 고정 칸은 민 만큼만 되돌림)
    renderMonth(monthView.month).then(() => {
      const s = $('#sheet'), n = s?.querySelector(`th[data-sort="${t}"]`); if (!n) return;
      s.scrollLeft = x + (n.matches('.fz1, .fz2') ? 0 : n.offsetLeft - at);
    });
    return;
  }
  const el = e.target.closest('.item, tr[data-id]'); if (!el) return;
  monthView.y = scrollY;
  const sh = $('#sheet'); if (sh) { monthView.sx = sh.scrollLeft; monthView.sy = sh.scrollTop; }
  const id = Number(el.dataset.id);
  renderDetail(id).then(() => go('viewDetail', { id }));
});
document.querySelector('.mtabs').onclick = e => {
  const b = e.target.closest('[data-mode]'); if (!b || b.dataset.mode === monthView.mode) return;
  monthView.mode = b.dataset.mode; monthView.sx = monthView.sy = 0; localStorage.setItem('monthMode', monthView.mode);
  scrollTo(0, 0); renderMonth(monthView.month);
};
$('#monthStrip').onclick = e => { if (e.target.closest('#btnStripMail')) $('#btnMonthMail').click(); };
$('#btnMonthMail').onclick = () => openSend(monthView.month);
$('#earnCard').addEventListener('click', e => { if (e.target.closest('#settleInfo')) return; openMonth(ymNow(0), localStorage.getItem('monthMode') || 'list'); });

$('#results').addEventListener('click', e => {
  const el = e.target.closest('.item');
  if (!el) return;
  const id = Number(el.dataset.id);
  const cb = e.target.closest('.item-cancel');
  if (cb) { toggleCancel(id, el, cb); return; }
  renderDetail(id).then(() => go('viewDetail', { id }));
});

// 목록에서 바로 취소 표시 / 되돌리기. 줄은 그 자리에 두어 다음 줄을 잘못 누르지 않게 함 (목록을 다시 열면 빠짐)
async function toggleCancel(id, el, btn) {
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    const r = await getRecord(id);
    if (!r) return;
    r.canceled = !el.classList.contains('is-canceled');
    r.status = computeStatus(r);
    r.updated_at = Date.now();
    await saveRecord(r);
    el.classList.toggle('is-canceled', r.canceled);
    btn.textContent = r.canceled ? '되돌리기' : '취소 표시';
    await refreshEarn();
  } finally { setTimeout(() => { btn.disabled = false; }, 800); } // 두 번 톡 눌러 바로 되돌아가지 않게
}

/* ---------- 상세 ---------- */
// 01012345678 → 010-1234-5678, 0212345678 → 02-1234-5678
function fmtPhone(p) {
  const d = (p || '').replace(/\D/g, '');
  if (/^02/.test(d)) return d.replace(/^(02)(\d{3,4})(\d{4})$/, '$1-$2-$3');
  return d.replace(/^(0\d{2})(\d{3,4})(\d{4})$/, '$1-$2-$3');
}

let detailDraft = null; // 상세에서 쓰는 중인 내용 { id, dirty(), save() }
async function renderDetail(id) {
  const r = await getRecord(id);
  const box = $('#viewDetail');
  if (!r) { box.innerHTML = '<p class="muted">기록이 없어요.</p>'; return; }

  const rows = FIELDS.filter(k => k !== 'memo' && k !== 'settle_seen').map(k => {
    let val = MONEY.has(k) ? won(r[k]) : esc(k === 'pay_method' ? payText(r) : r[k] ?? '');
    if (k === 'address' && r.address) {
      val += ` <a href="https://map.naver.com/p/search/${encodeURIComponent(r.address)}" target="_blank" rel="noopener">지도</a>`;
    }
    return `<div><dt>${LABELS[k]}</dt><dd>${r.check?.includes(k) ? `<mark>${val || '못 읽음'}</mark>` : val || '<span class="muted">-</span>'}</dd></div>`;
  }).join('') + (r.phone ? `<div><dt>고객 휴대폰</dt><dd>${r.check?.includes('phone') ? `<mark>${esc(fmtPhone(r.phone))}</mark>` : esc(fmtPhone(r.phone))} <a href="tel:${esc(r.phone)}">📞 전화</a></dd></div>` : '')
            + `<div><dt>상태</dt><dd>${STATUS_BADGE[r.status] || ''}</dd></div>`
            + `<div><dt>저장일시</dt><dd>${fmtDate(r.created_at)}</dd></div>`;

  const cx = isCanceledRec(r);
  box.innerHTML = `
    ${cx ? `<div class="cancel-banner"><b>🚫 취소된 오더예요</b><span>금액은 빠지고, 단가의 오더 수에는 들어가요.</span>
      <button class="big primary" id="btnUncancel">↩ 정상 접수로 되돌리기</button></div>` : ''}
    ${r.check ? `<div class="check-banner"><b>확인: ${checkNames(r)}</b><button class="big primary" id="btnChecked">맞아요</button></div>` : ''}
    <dl class="detail">${rows}</dl>
    <label>메모 (직접 작성)
      <textarea id="detailMemo" rows="4" placeholder="현장 메모, 부품, 다음 방문 시 참고할 내용">${esc(r.memo ?? '')}</textarea>
    </label>
    <button class="big voice" id="btnVoiceDetail" hidden>🎤 말로 입력</button>
    <label>고객 휴대폰 번호 (직접 입력, 숫자만)
      <input id="detailPhone" type="tel" inputmode="numeric" autocomplete="off" placeholder="01012345678" value="${esc(r.phone ?? '')}">
    </label>
    <label>정산일 <span class="muted">(이 날짜의 달 실적으로 셈 · 처리실적은 다음 날, 지난정산은 처음 보인 촬영일)</span>
      <input id="detailSettle" type="date" value="${esc(r.settle_seen ?? '')}">
    </label>
    <div class="detail-btns">
      <button class="big primary" id="btnMemo" hidden>저장</button>
      <div id="detailActions">
        <div class="row">
          <button class="big danger" id="btnDelete">삭제</button>
          <button class="big primary" id="btnEdit">접수·금액 수정</button>
        </div>
        ${cx ? '' : '<button class="big" id="btnCancelMark">이 오더 취소로 표시</button>'}
      </div>
    </div>`;

  // 메모·휴대폰 번호·정산일을 고치는 동안에는 저장 버튼만 보임 (다른 버튼을 누르면 쓰던 내용이 저장되지 않고 사라졌음)
  const memoBox = $('#detailMemo');
  const phoneBox = $('#detailPhone');
  const settleBox = $('#detailSettle');
  const btnMemo = $('#btnMemo'), others = [$('#detailActions'), $('#btnUncancel')].filter(Boolean);
  const now = () => [memoBox.value.trim(), phoneBox.value.replace(/\D/g, ''), settleBox.value].join('\n');
  const before = now();
  const changed = () => {
    const same = now() === before;
    btnMemo.hidden = same;
    for (const el of others) el.style.visibility = same ? '' : 'hidden'; // 자리는 남겨서 쓰는 도중 화면이 밀리지 않게 함
  };
  settleBox.oninput = settleBox.onchange = changed;
  memoBox.oninput = changed;
  // 휴대폰 번호: 숫자 말고는 입력 즉시 지움 (하이픈·공백 붙여넣기도 숫자만 남김)
  phoneBox.oninput = () => { const d = phoneBox.value.replace(/\D/g, '').slice(0, 11); if (d !== phoneBox.value) phoneBox.value = d; changed(); };
  attachVoice($('#btnVoiceDetail'), memoBox, changed);
  const save = async () => {
    const phone = phoneBox.value.replace(/\D/g, ''), was = { ...r };
    if (phone && !/^(01\d{8,9}|02\d{7,8}|0[3-9]\d{8,9})$/.test(phone)) { toast('전화번호 자릿수를 확인해 주세요 (휴대폰 10~11자리)'); phoneBox.focus(); return false; }
    stopVoice();
    r.memo = memoBox.value.trim() || null;
    if ((phone || null) !== (r.phone || null)) { delete r.phone_src; setCheck(r, (r.check || []).filter(k => k !== 'phone')); }
    r.phone = phone || null;
    // 전화 뒤 4자리가 비어 있으면 입력한 번호로 채움 (뒤 4자리 검색에 걸리도록). 업무폰에서 읽은 값은 바꾸지 않음
    if (phone && empty(r.phone_last4)) { r.phone_last4 = phone.slice(-4); setCheck(r, (r.check || []).filter(k => k !== 'phone_last4')); }
    // 정산일을 직접 고치면 그 값을 고정 (나중에 정산 화면을 다시 찍어도 바꾸지 않음). 비우면 다시 자동
    if (settleBox.value !== (r.settle_seen ?? '')) {
      r.settle_seen = settleBox.value || null; r.settle_manual = !!settleBox.value; delete r.settle_next; setCheck(r, (r.check || []).filter(k => k !== 'settle_seen'));
    }
    r.updated_at = Date.now();
    await saveRecord(r);
    if ((was.phone || null) !== r.phone) await fixShot(was, r, ['phone']).catch(() => {});
    toast('저장했어요');
    return true;
  };
  btnMemo.onclick = async () => { if (await save()) backToHome(); };
  detailDraft = { id, dirty: () => now() !== before, save };

  $('#btnEdit').onclick = () => openConfirm({ mode: 'edit', target: r });
  if ($('#btnChecked')) $('#btnChecked').onclick = async () => {
    if (detailDraft?.dirty() && !await detailDraft.save()) return; // 쓰던 메모가 있으면 같이 저장
    delete r.check; r.updated_at = Date.now();
    await saveRecord(r); await fixShot(r, r, []).catch(() => {});
    toast('확인했어요'); await renderDetail(r.id); scrollTo(0, 0);
  };
  if ($('#btnCancelMark')) $('#btnCancelMark').onclick = async () => {
    if (!confirm('이 오더를 취소로 표시할까요?\n(나중에 상세에서 정상 접수로 되돌릴 수 있어요)')) return;
    r.canceled = true;
    r.status = computeStatus(r);
    r.updated_at = Date.now();
    await saveRecord(r);
    toast('취소로 표시했어요');
    backToHome();
  };
  // 취소 → 정상 접수로 되돌리기: 조치내역·금액이 있으면 '완료', 없으면 '접수'로. 상세 화면에 그대로 머물러 바뀐 상태를 보여 줌
  if ($('#btnUncancel')) $('#btnUncancel').onclick = async () => {
    stopVoice();
    r.canceled = false;
    r.status = computeStatus(r);
    r.updated_at = Date.now();
    await saveRecord(r);
    toast(r.status === 'complete' ? '↩ 정상으로 되돌렸어요 (처리 완료 상태)' : '↩ 정상 접수로 되돌렸어요');
    await renderDetail(r.id);
    window.scrollTo(0, 0);
  };
  $('#btnDelete').onclick = async () => {
    if (!confirm('이 기록을 삭제할까요? 되돌릴 수 없어요.')) return;
    await deleteRecord(r);
    toast('삭제했어요');
    backToHome();
  };
}

/* ---------- 정산 표 일괄 반영 (지난정산·처리실적) ---------- */
let batch = null; // { rows, engine, shot }
let fromCamera = false; // 방금 찍은 한 장이면 저장 뒤 '다음 페이지 찍기'를 보여 줌
const PAYS = ['', '카드', '통장', '현금', '미수'];

const openBatch = res => alone(async () => {
  fromCamera = false;
  await prepBatch(res);
  await go('viewBatch');
});
// 정산 화면의 줄을 채움 (화면은 띄우지 않음)
async function prepBatch({ extracted, used: engine, shot }) {
  const { rows = [], missing = 0, claude_fail: fail = '' } = extracted;
  batch = { rows: rows.map(r => ({ ...r, action_read: r.action, order_ocr: r.order_no })), engine, missing, fail, shot: { ...shot }, shotDay: shot.date, next: !!extracted.today };
  if (batch.next) batch.shot.date = settleNext(shot); // 처리실적 화면: 정산일은 다음 날. 실제로 찍은 날은 shotDay
  // 결제 칸이 화면 밖이라 한 줄도 안 보이면 (사용자 결정 2026.12.24): 이미 저장된 결제가 있으면 그대로, 없으면 '통장'으로 채우고
  // '추정' 표시(pay_guess). 나중에 결제가 보이는 사진을 찍으면 그 값으로 바뀜
  batch.pay_hidden = rows.length > 0 && rows.every(r => !r.pay_method);
  for (const r of batch.rows) for (const k of ['address', 'addr_raw', 'address_ocr']) if (r[k]) r[k] = stripJibun(r[k]);
  await matchExisting(batch.rows);
  await crossCheckAddress(batch.rows);
  if (batch.pay_hidden) for (const r of batch.rows) {
    const ex = r.order_no && await findByOrderNo(r.order_no);
    r.pay_method = ex?.pay_method || '통장'; r.pay_guess = !ex?.pay_method || !!ex.pay_guess;
    r.pay_kept = !!ex?.pay_method; // 저장된 값을 보여 주는 것뿐 → 저장할 때 덮어쓰지 않음
    r.flags = (r.flags || []).filter(f => f !== '결제 확인');
  }
  await renderBatch();
  batch.read = batch.rows.map(r => ({ ...r, flags: [...(r.flags || [])] })); // 사람이 고치기 전 값
}

// 정산 표의 접번을 이미 저장된 기록과 맞춤. 접번을 잘못 읽어 기록과 안 맞는 줄은
// 문자 칸 코드(접번 뒤 4자리) 또는 한 자리만 다른 접번으로 기존 기록을 찾아, 딱 하나면 그 접번으로 고침
async function matchExisting(rows) {
  const all = await allRecords();
  const known = new Set(all.map(r => r.order_no).filter(Boolean));
  const used = new Set(rows.map(r => r.order_no).filter(n => n && known.has(n)));
  const oneOff = (a, b) => a.length === b.length && [...a].filter((c, i) => c !== b[i]).length === 1;
  // 같은 표의 접번들은 15일 안의 오더라 서로 가까움 → 가운데 값에서 3000 넘게 떨어진 기존 기록은 후보에서 뺌
  // (예전에 잘못 읽혀 저장된 엉뚱한 기록 900741에 700741이 끌려가던 문제, 2026.12.13)
  const nos = rows.map(r => Number(r.order_no)).filter(Boolean).sort((x, y) => x - y);
  const mid = nos.length ? nos[Math.floor(nos.length / 2)] : null;
  const near = n => mid == null || Math.abs(Number(n) - mid) <= 3000;
  for (const r of rows) {
    if (r.order_no && known.has(r.order_no)) continue; // 이미 맞는 기록이 있으면 그대로 (코드와 어긋나면 읽을 때 이미 표시됨)
    // 6자리 접번과 문자 칸 코드가 서로 맞으면 그 접번은 그대로 둠 — 아직 기록이 없는 새 오더일 뿐
    // (검수 2026.12.15: 700691이 한 자리 차이 기존 기록 701691로 바뀌어 다른 고객 기록에 금액·주소가 들어가던 문제)
    if (r.order_no && r.code4 && r.order_no.endsWith(r.code4)) continue;
    // 코드를 못 읽었거나(Claude 인식은 코드를 안 넘기던 때가 있음) 코드가 없으면, 6자리로 읽힌 접번은 바꾸지 않음.
    // 접번이 틀렸다는 근거가 없는데 한 자리 차이 기존 기록으로 바꾸면 다른 오더에 금액·조치가 들어감 (검수 2026.12.15)
    if (r.order_no?.length === 6 && !r.code4) continue;
    // 주의: 문자 칸 코드도 같은 글꼴이라 접번과 같은 자리를 똑같이 잘못 읽음(700116/0116) → 일치해도 독립 근거가 아님
    let cand = [];
    if (r.code4) cand = [...known].filter(n => n.endsWith(r.code4) && !used.has(n) && near(n));
    // 코드가 읽혔으면 코드와 끝 4자리가 다른 기록은 후보가 될 수 없음
    if (!cand.length && r.order_no) cand = [...known].filter(n => oneOff(n, r.order_no) && !used.has(n) && near(n) && (!r.code4 || n.endsWith(r.code4)));
    // 코드와 한 자리 차이를 둘 다 만족하면 더 확실함
    if (cand.length > 1 && r.order_no) cand = cand.filter(n => oneOff(n, r.order_no));
    if (cand.length === 1) {
      const read = r.order_no || '못 읽음';
      r.order_no = cand[0]; used.add(cand[0]);
      // 표시 문구에 '접번'을 넣지 않음(넣으면 체크가 꺼짐). 기존 기록과 두 가지가 맞아서 고친 것이라 체크 유지
      r.flags = (r.flags || []).filter(f => f !== '접번 확인').concat(`기존 기록과 맞춤 (읽은 번호 ${read})`);
    }
  }
}

// 정산 줄의 접번을 기존 접수 기록 주소로 확인 (사용자 요청 2026.12.15: 정산에서는 접번이 가장 중요 —
// 기존 접수와 맞아야 금액·조치가 맞는 오더에 들어감). 문자 칸 주소는 접번·코드와 다른 칸이라 독립된 근거임.
// - 같은 접번 기존 기록의 주소와 닮았으면 '주소 일치' 표시(체크 유지)
// - 확실히 다르면 '접번 확인: 기존 기록 주소와 달라요' (체크 끔) — 접번을 잘못 읽었거나 엉뚱한 기록에 맞춰진 것
// - 기존 기록이 없거나 주소가 다르면, 주소가 닮고 번호도 그럴듯한(한 자리 차이·코드 일치) 기존 기록을 찾아 제안(체크 끔)
// 주의: 같은 건물에서 오더가 여러 번 나옴(큰 아파트·상가 등) → 주소만으로 번호를 정하지 않고 번호 근거와 함께 씀
const ADDR_SAME = 0.55, ADDR_DIFF = 0.25;
// 정산 문자 칸은 도로명 주소 뒤에 지번이 붙어 나옴("…2층 사무실괴안동99-42") → 대조·표시 전에 뗌 (붙어 있으면 닮은 정도가 낮게 나옴)
export function stripJibun(s) {
  const t = String(s || '').replace(/\s*[가-힣]{2}동\s?\d{1,4}(?:-\d{1,4})?\s*$/, '');
  return /(로|길)\s?\d/.test(t) ? t : s;
}
async function crossCheckAddress(rows, { manual = false } = {}) {
  const all = await allRecords();
  const byNo = new Map(all.map(x => [x.order_no, x]));
  const oneOff = (a, b) => !!a && !!b && a.length === b.length && [...a].filter((c, i) => c !== b[i]).length === 1;
  const nos = rows.map(r => Number(r.order_no)).filter(Boolean).sort((x, y) => x - y);
  const mid = nos.length ? nos[Math.floor(nos.length / 2)] : null;
  const near = n => mid == null || Math.abs(Number(n) - mid) <= 3000;
  const taken = new Set(rows.map(r => r.order_no).filter(Boolean));
  // 길 이름이 같으면 글자가 많이 겹쳐 닮아 보이므로, 건물 번호가 확실히 다른 주소는 '애매'까지만 봄 (행복로 9 ↔ 행복로 123)
  const one = (raw, addr) => { const s = addrSim(raw, addr) ?? -1; return s >= ADDR_SAME && otherBuilding(raw, addr) ? ADDR_DIFF : s; };
  const sim = (raw, rec) => Math.max(one(raw, rec.address), one(raw, rec.tech_address));
  for (const r of rows) {
    r.flags = (r.flags || []).filter(f => !f.startsWith('접번 확인: ')); r.addr_match = false; r.addr_note = 'none';
    const raw = r.addr_raw || r.address_ocr || r.address;
    if (!raw) continue;
    const ex = r.order_no && byNo.get(r.order_no);
    if (ex && (ex.address || ex.tech_address)) {
      const s = sim(raw, ex);
      if (s >= ADDR_SAME) { r.addr_match = true; continue; }
      if (s >= ADDR_DIFF || s < 0) { r.addr_note = 'unsure'; continue; } // 애매하면 경고는 안 하고 '주소 애매'만
    } else if (ex) continue; // 기존 기록에 주소가 없으면 확인할 수 없음
    // 기존 기록이 없거나 주소가 확실히 다름 → 주소가 닮고 번호도 그럴듯한 다른 기존 기록 찾기
    const cand = all.filter(x => x.order_no && x.order_no !== r.order_no && !taken.has(x.order_no) && near(x.order_no)
      && sim(raw, x) >= ADDR_SAME && (!r.order_no || oneOff(x.order_no, r.order_no) || (r.code4 && x.order_no.endsWith(r.code4))));
    if (cand.length === 1 && !manual) {
      const read = r.order_no || '못 읽음';
      r.order_no = cand[0].order_no; taken.add(r.order_no); r.addr_match = true;
      r.flags.push(`접번 확인: 주소가 같은 기존 기록으로 바꿨어요 (읽은 번호 ${read}, 기존 주소 ${cand[0].address || cand[0].tech_address})`);
    } else if (ex) {
      r.addr_note = 'diff';
      r.flags.push(`접번 확인: 기존 기록 주소와 달라요 (기존: ${ex.address || ex.tech_address})`);
    }
  }
}

// 줄 상태 표시. 접번 상태와 주소 대조 결과를 따로 보여줌 (한 줄로 붙이면 폰 화면 밖으로 나갔음)
//  - 기존 기록에 반영: 같은 접번 기록이 이미 있어 거기에 금액·조치를 넣음 (번호로만 맞춘 것)
//  - 주소 일치: 정산 문자 칸 주소가 그 기록의 접수 주소와도 닮음 → 번호가 맞다는 두 번째 근거
//  - 주소 대조 못 함: 기존 기록이나 정산 줄에 주소가 없음 / 주소 애매: 닮은 정도가 어중간함
async function rowState(r) {
  if (!r.order_no || !/^\d{6}$/.test(r.order_no)) return { cls: 'warn', text: '접번 확인' };
  const ex = await findByOrderNo(r.order_no);
  if (!ex) return { cls: 'new', text: '새 기록' };
  const addr = r.addr_match ? { cls: 'ok solid', text: '주소 일치' }
    : r.addr_note === 'diff' ? { cls: 'warn', text: '주소 다름' }
    : r.addr_note === 'unsure' ? { cls: 'muted', text: '주소 애매' } : { cls: 'muted', text: '주소 대조 못 함' };
  return { cls: 'ok', text: '기존 기록에 반영', addr };
}
const stateHtml = st => `<span class="bstate ${st.cls}">${st.text}</span>` + (st.addr ? `<span class="bstate ${st.addr.cls}">${st.addr.text}</span>` : '');

// 접번·금액·자재가 의심스러운 줄인지 → 값을 보고 '맞아요'를 눌러야 저장
const isRisky = (r, st) => (r.flags || []).some(f => /접번|금액|자재|매출|부가|^주소 다름/.test(f)) || (st.text === '새 기록' && (r.flags || []).some(f => /보정/.test(f)));
const flagText = r => esc([r.line && `표 ${r.line}째 줄`, ...(r.flags || []).map(f => ({ '금액 확인': '금액이 맞나요?', '자재 확인': '자재금액이 맞나요?', '접번 확인': '접수번호가 맞나요?' }[f] || f)), r.action_odd && '조치 글자 확인'].filter(Boolean).join(', '));
// 비어 있어서 꼭 적어야 하는 칸
const needs = r => (!/^\d{6}$/.test(r.order_no || '') ? 'order_no' : r.sales == null ? 'sales' : r.vat == null ? 'vat' : r.material == null ? 'material' : null);
const okText = r => (needs(r) ? `${LABELS[needs(r)]} 적기` : '맞아요, 저장에 넣기');
// 이 줄을 저장하면 콜 구분이 무엇이 되는지. undefined면 저장된 값을 그대로 둠
//  - 표식이 안 보이면 그대로 둠. ⓢ·ⓞ를 읽었으면(call_plain) 전에 P·PC콜로 잘못 저장된 것을 일반으로 되돌림 (사용자 2026.12.27: 앱에서 고치지 않고 다시 찍어 바로잡음)
//  - S콜이 나중에 P콜로 바뀌기도 하므로, 콜 구분을 정한 사진(call_t: 찍은 시각)보다 먼저 찍은 사진은 바꾸지 않음. call_t가 없는 옛 기록은 저장한 날과 견줌
function callNow(r, ex, shot = batch.shot) {
  const day = t => { const d = new Date(t || 0), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
  if (r.call_type_manual) return r.call_type || null;
  if (ex?.call_t > shot.t) return undefined;
  if (r.call_type) return r.call_type;
  if (!r.call_plain || shot.src === 'now' || ex?.call_type === 'N') return undefined;
  return ex?.call_type && !ex.call_t && shot.date < day(ex.updated_at) ? undefined : null;
}
// 접수 화면에서 읽은 콜 구분도 같은 규칙. 단, 찍은 시각을 모르는 옛 기록의 콜 구분은 저장한 날보다 먼저 찍은 사진으로 바꾸지 않음
function photoCall(r, ex) {
  const s = pending.shot;
  return ex?.call_type && !ex.call_t && s.t < new Date(ex.updated_at || 0).setHours(0, 0, 0, 0) ? undefined : callNow(r, ex, s);
}
// 접힌 줄에 보이는 요약: 접번·주소·금액. 배지는 평소와 다른 것만 (새 기록, 추정 결제, 콜 구분, 바뀌는 금액, 취소였던 오더)
async function sumHtml(r) {
  const ex = r.order_no && await findByOrderNo(r.order_no), tag = (c, t) => `<i class="bstate ${c}">${t}</i>`, m = n => (n == null ? '못 읽음' : num(n) || '0');
  // 합치면 바뀌는 값 (저장할 때 쓰는 규칙과 같게: 안 보인 결제와 띄어쓰기만 다른 조치는 바뀌지 않음)
  const was = ['sales', 'material', 'pay_method', 'action', 'call_type'].filter(k => ex && !empty(ex[k]) && (k === 'call_type' ? ![undefined, ex[k]].includes(callNow(r, ex)) : !empty(r[k]) && r[k] !== ex[k])
    && !(k === 'pay_method' && r.pay_kept) && !(k === 'action' && batch.engine !== 'claude' && sameRemark(ex.action, r.action)))
    .map(k => `${LABELS[k]} ${MONEY.has(k) ? num(ex[k]) || '0' : esc(ex[k])}`);
  const oddVat = r.sales != null && r.vat != null && Math.abs(r.vat - Math.round(r.sales / 10)) > 1;
  const doubt = (r.flags || []).some(f => f.startsWith('접번 확인: ')); // 주소가 다르다는 줄은 정산 표의 주소를 보여 줌 (기존 주소는 확인 문구에 있음)
  return `<span class="b1"><b>${esc(r.order_no || '접번 못 읽음')}</b>${tag('muted off-tag', '저장 안 됨')}${ex ? '' : tag('new', '접수 기록 없음')}${r.call_type ? tag('', esc(r.call_type) + '콜') : ''}${ex && isCanceledRec(ex) && r.amount != null ? tag('warn', '취소 → 정상') : ''}<em>고치기</em></span>
    <span class="b2">${esc((doubt ? r.address || ex?.address : ex?.address || r.address) || '')}</span>
    <span class="b3">매출 <b>${m(r.sales)}</b> ${oddVat ? ` · 부가세 <b>${m(r.vat)}</b>` : ''} · 자재 <b>${m(r.material)}</b>${r.pay_method ? ' · ' + esc(r.pay_method) + (r.pay_guess ? '(추정)' : '') : ''}</span>${was.length ? `<span class="was">바뀌기 전: ${was.join(' · ')}</span>` : ''}`;
}

async function renderBatch() {
  const n = $('#batchNotice');
  const rows = batch.rows;
  n.textContent = rows.length
    ? [batch.missing ? `⚠ 사이에 ${batch.missing}줄을 못 읽은 것 같아요. 빠진 오더는 다시 찍어 주세요.` : '',
       batch.pay_hidden ? "결제 칸이 안 보여서 '통장'으로 넣었어요." : '',
       batch.engine === 'ocr-fallback' ? `⚠ Claude 인식이 안 돼서(${batch.fail || '이유 모름'}) 무료 OCR로 읽었어요.` : ''].filter(Boolean).join('\n')
    : '접번·금액 글자를 읽지 못했어요. 업무폰 화면을 꽉 차게, 흔들리지 않게 다시 찍어 주세요.';
  n.classList.toggle('error', !rows.length);
  // 정산일(촬영일): 이 표에서 처음 보이는 오더의 정산일. 사진 날짜가 틀렸으면 여기서 바꿈
  if (rows.length) {
    const sd = document.createElement('label'); sd.className = 'shotdate' + (batch.shot.src === 'now' ? ' unsure' : '');
    const late = d => (d.slice(0, 7) !== today().slice(0, 7) ? `${Number(d.slice(5, 7))}월 실적으로 들어가요` : '');
    sd.innerHTML = `<span>정산일${batch.shot.src === 'now' ? ` (찍은 날을 몰라 ${batch.next ? '내일' : '오늘'}로)` : ''}</span><input type="date" id="batchShot" value="${batch.shot.date}"><small id="batchShotNote">${late(batch.shot.date)}</small>`;
    n.appendChild(sd);
    $('#batchShot').onchange = e => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) { e.target.value = batch.shot.date; return; }
      batch.shot = { date: e.target.value, src: 'manual' }; batch.shotDay = batch.next ? addDay(e.target.value, -1) : e.target.value;
      sd.classList.remove('unsure'); $('#batchShotNote').textContent = late(e.target.value);
    };
  }

  const html = [];
  for (const [i, r] of rows.entries()) {
    const st = await rowState(r);
    // 접번·금액·자재가 의심스러운 줄은 체크를 꺼 둠 → 값을 보고 직접 체크해야 저장 (결제·방문일 빈칸은 저장해도 기존 값 유지라 체크 유지)
    // 글자를 고쳐 읽은 줄은, 기존 기록과 맞았을 때만 체크해 둠. 기존 기록이 없으면(새 기록) 접번까지 같이 잘못 읽었을 수 있어서 체크를 끔
    // (예: ₩750,000의 7과 접번 700716의 네 번째 자리 7을 둘 다 1로 읽은 경우 → 700116이라는 엉뚱한 새 기록이 생길 뻔함)
    const use = !!r.order_no && !isRisky(r, st);
    if (!use) r.line = i + 1; // 맨 위로 올린 줄은 표에서 몇째 줄인지 같이 보여 줌
    html.push(`<div class="brow ${r.flags?.length ? 'flagged' : ''} ${use ? '' : 'off first' + (needs(r) ? ' open' : '')}" data-i="${i}">
      <div class="bline"><input type="checkbox" data-k="use" aria-label="저장" ${use ? 'checked' : ''}><button type="button" class="btext" data-open>${await sumHtml(r)}</button></div>
      <div class="bflags">${flagText(r)}</div>
      <button type="button" class="bok" data-ok>${okText(r)}</button>
      <div class="bbody">
      <div class="bhead"><label>접수번호<input class="bno" data-k="order_no" inputmode="numeric" maxlength="6" value="${esc(r.order_no || '')}" placeholder="못 읽음"></label>
        <span class="bstates">${stateHtml(st)}</span></div>
      <div class="bgrid">
        <label class="wide">정산 표의 주소<input data-k="address" value="${esc(r.address || '')}" placeholder="(주소 없음)"></label>
        <label>방문일<input data-k="visit_date" type="date" value="${esc(r.visit_date || '')}"></label>
        <label>결제${r.pay_guess ? ' <span class="muted" data-guess>(안 보여 추정)</span>' : ''}<select data-k="pay_method">${PAYS.map(p => `<option ${p === (r.pay_method || '') ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
        <label>콜 구분<select data-k="call_type">${['', 'P', 'N', 'PC'].map(v => `<option value="${v}" ${(r.call_type || '') === v ? 'selected' : ''}>${v ? v + '콜' : '일반'}</option>`).join('')}</select></label>
        <label class="wide">조치내역${r.action_odd ? ' <span class="addrq">(글자 확인)</span>' : ''}<input data-k="action" class="${r.action_odd ? 'unsure' : ''}" value="${esc(r.action || '')}" placeholder="(못 읽음)"></label>
        <label>매출<input data-k="sales" inputmode="numeric" value="${r.sales ?? ''}"></label>
        <label>부가세<input data-k="vat" inputmode="numeric" value="${r.vat ?? ''}"></label>
        <label>자재금액<input data-k="material" inputmode="numeric" value="${r.material ?? ''}"></label>
        <div class="bsum">처리금액(매출+부가) <b data-sum>${r.amount != null ? won(r.amount) : '-'}</b></div>
      </div></div>
    </div>`);
  }
  $('#batchList').innerHTML = html.join('');
  updateBatchCount();
}

function updateBatchCount() {
  const rows = [...$('#batchList').querySelectorAll('.brow')], on = rows.filter(b => b.querySelector('input[data-k=use]').checked).length;
  for (const b of rows) b.classList.toggle('off', !b.querySelector('input[data-k=use]').checked);
  $('#btnBatchSave').textContent = `${on}건 저장` + (rows.length > on ? ` · ${rows.length - on}건 빠짐` : '');
}
$('#batchList').addEventListener('click', e => {
  const box = e.target.closest('.brow'); if (!box) return;
  if (e.target.closest('[data-open]')) box.classList.toggle('open');
  if (e.target.closest('[data-ok]')) {
    const r = batch.rows[Number(box.dataset.i)];
    if (needs(r)) return openRow(box, needs(r));
    r.out = false; box.querySelector('input[data-k=use]').checked = true; box.classList.remove('open'); updateBatchCount();
  }
});
function openRow(box, k, msg = `${LABELS[k]} 칸을 적어 주세요`) {
  box.classList.add('open'); toast(msg);
  const el = box.querySelector(`[data-k=${k}]`); el.scrollIntoView({ block: 'center' }); el.focus({ preventScroll: true });
}
// 부가세가 10%와 안 맞아 비워 둔 처리금액: 화면에 보인 매출·부가세를 사람이 맞다고 했으면 그 합으로 채움 (안 채우면 매출까지 저장에서 빠짐)
const fillAmount = r => { if (r.amount == null && r.sales != null && r.vat != null) r.amount = r.sales + r.vat; };
let rowWork = Promise.resolve(); // 줄을 고친 뒤 다시 확인하는 중인 일. 저장은 이것이 끝난 뒤
const track = p => { rowWork = Promise.all([rowWork, p]).catch(() => {}); };
// 줄 값을 고친 뒤: 요약과 확인할 것 다시 그리기. 확인할 것이 다 없어졌으면 저장에 넣음
async function refreshRow(box, r, recheck) {
  const st = await rowState(r);
  box.querySelector('.bstates').innerHTML = stateHtml(st);
  box.querySelector('.btext').innerHTML = await sumHtml(r);
  box.querySelector('.bflags').innerHTML = flagText(r);
  box.classList.toggle('flagged', !!r.flags?.length);
  box.querySelector('.bok').textContent = okText(r);
  if (recheck && !r.out && !needs(r) && !isRisky(r, st)) box.querySelector('input[data-k=use]').checked = true;
  updateBatchCount();
}

$('#batchList').addEventListener('input', e => track(editRow(e)));
async function editRow(e) {
  const box = e.target.closest('.brow');
  if (!box) return;
  const r = batch.rows[Number(box.dataset.i)];
  const k = e.target.dataset.k;
  if (k === 'use') {
    if (e.target.checked && needs(r)) { e.target.checked = false; openRow(box, needs(r)); }
    r.out = !e.target.checked; // 일부러 뺀 줄은 값을 고쳐도 다시 넣지 않음
    return updateBatchCount();
  }
  if (k === 'order_no') {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
    r.order_no = e.target.value || null;
    // 직접 고친 번호도 기존 기록 주소와 대조 (번호를 다른 기록으로 바꾸지는 않고 표시만)
    if (r.order_no?.length === 6) await crossCheckAddress([r], { manual: true });
    // 직접 고친 번호는 이전에 붙은 '접번 확인'·'기존 기록과 맞춤' 문구가 더는 맞지 않음 → 지우고 표시 문구를 다시 그림
    r.flags = (r.flags || []).filter(f => !/^접번 확인(?!: 기존 기록 주소와)|^기존 기록과 맞춤/.test(f));
    // 접번 말고 다른 의심 표시(금액·자재 등)가 남아 있으면 저장에 넣지 않음 — 값을 보고 직접 (검수 2026.12.15)
    const other = (r.flags || []).some(f => /금액|자재|매출|부가|^주소 다름|보정|^접번 확인: 기존 기록 주소와/.test(f));
    if (r.order_no?.length === 6 && !other && !r.out && !needs(r)) box.querySelector('input[data-k=use]').checked = true;
    await refreshRow(box, r);
  } else if (MONEY.has(k)) {
    r[k] = parseAmount(e.target.value);
    // 매출·부가세를 고치면 처리금액 = 매출 + 부가세
    // 매출을 고치면 부가세(10%)도 맞춤 (확인 화면과 같게. 부가세가 빈 줄은 매출을 적어도 금액이 저장되지 않았음)
    if (k === 'sales' || k === 'vat') {
      if (k === 'sales' && r.sales != null) { r.vat = Math.round(r.sales / 10); box.querySelector('[data-k=vat]').value = r.vat; }
      r.amount = r.sales != null ? r.sales + (r.vat || 0) : null;
      box.querySelector('[data-sum]').textContent = r.amount != null ? won(r.amount) : '-';
    }
  }
  else {
    r[k] = e.target.value.trim() || null;
    if (k === 'pay_method') { r.pay_guess = r.pay_kept = false; box.querySelector('[data-guess]')?.remove(); } // 직접 고르면 추정 아님
    if (k === 'call_type') {
      r.call_type_manual = true; // 직접 골랐으면 확인 표시를 지움
      r.flags = (r.flags || []).filter(f => f !== '콜 구분 확인');
    }
    // 일괄 화면 주소는 접번 확인용 — 고치면 다시 대조만 하고 저장은 안 함
    if (k === 'action') r.action_odd = false;
    if (k === 'address') { r.address_manual = !!r[k] && r[k] !== r.address_ocr; r.address_ok = r.address_manual || (r[k] === r.address_ocr && !!r.address_juso); }
    await refreshRow(box, r);
  }
}
$('#batchList').addEventListener('change', e => {
  const k = e.target.dataset.k;
  if (MONEY.has(k)) {
    const n = parseAmount(e.target.value); if (n != null) e.target.value = n; // '5만' → 50000
    // 금액을 사람이 고쳤으면 그 칸의 의심 표시를 지움 (고쳤는데도 저장에서 빠져 순익에서 새던 문제)
    const box = e.target.closest('.brow'), r = batch.rows[Number(box.dataset.i)];
    const done = k === 'material' ? r.material != null && /^자재/ : r.sales != null && /^(금액|매출|부가)/;
    if (done) r.flags = (r.flags || []).filter(f => !done.test(f));
    track(refreshRow(box, r, true));
  }
});

$('#btnBatchCancel').onclick = async () => { if (saving) return; const l = openPhoto?.item; if (!dropAsk(l)) return; await finishPhoto(false); leavePhoto(l); };
$('#btnBatchSave').onclick = async () => {
  if (saving || !batch) return;
  saving = true;
  try { await saveBatch(); } finally { saving = false; }
};
async function saveBatch() {
  document.activeElement?.blur(); // 금액을 쓰던 중에 바로 저장을 눌러도 고친 값까지 반영
  await rowWork;
  const bad = badRow();
  if (bad) return openRow(...bad);
  const { merged, created, skipped } = await commitBatch(), l = openPhoto?.item, next = fromCamera;
  batch = null;
  await finishPhoto(true);
  toast(`기존 기록 반영 ${merged}건 · 새 기록 ${created}건` + (skipped ? ` · ${skipped}건 저장 안 됨` : ''), 4000);
  leavePhoto(l);
  // 카메라로 한 장 찍은 정산 화면이면 다음 페이지를 바로 찍을 수 있게
  if (next && !l) showNextShot();
}
// 목록에서 한꺼번에 저장할 때: 꺼 둔 줄도 넣고 무엇을 확인할지(doubts) 적어 둠.
// 접번·금액 칸이 비었거나, 접번이 의심스러운데 이미 있는 기록에 들어가는 줄(남의 기록일 수 있음)만 꺼 둔 채로
async function useAll() {
  batch.auto = true;
  for (const box of $('#batchList').querySelectorAll('.brow')) {
    const r = batch.rows[Number(box.dataset.i)], use = box.querySelector('input[data-k=use]'), has = re => (r.flags || []).some(f => re.test(f));
    if (use.checked) continue;
    const no = has(/접번|^주소 다름/), ex = r.order_no && await findByOrderNo(r.order_no);
    if (needs(r) || (no && ex && (!r.addr_match || has(/바꿨어요/)))) continue; // 앱이 주소만 보고 바꾼 접번은 같은 건물의 다른 오더일 수 있음
    use.checked = true;
    r.doubts = [(no || (!ex && has(/보정/))) && 'order_no', has(/금액|매출|부가|보정/) && 'sales', has(/자재/) && 'material'].filter(Boolean);
  }
}
// 저장에 넣은 줄에 틀린 칸이 있으면 그 줄 [줄, 칸, 알림] (말없이 빠지거나 금액 없이 저장되지 않게)
function badRow() {
  const nos = new Set();
  for (const box of $('#batchList').querySelectorAll('.brow')) {
    if (!box.querySelector('input[data-k=use]').checked) continue;
    const r = batch.rows[Number(box.dataset.i)];
    const bad = [...box.querySelectorAll('input[data-k]')].find(i => MONEY.has(i.dataset.k) && i.value.trim() && parseAmount(i.value) == null);
    if (bad) return [box, bad.dataset.k, `${LABELS[bad.dataset.k]}: 숫자로 적어 주세요`];
    if (needs(r)) return [box, needs(r)];
    if (nos.has(r.order_no)) return [box, 'order_no', `접수번호 ${r.order_no} 줄이 두 개예요`];
    nos.add(r.order_no);
    fillAmount(r);
  }
  return null;
}
async function commitBatch() {
  let merged = 0, created = 0, skipped = 0; const used = new Map(); // 저장한 줄 → 기록 id
  const now = Date.now();
  for (const box of $('#batchList').querySelectorAll('.brow')) {
    const r = batch.rows[Number(box.dataset.i)];
    if (!box.querySelector('input[data-k=use]').checked || !/^\d{6}$/.test(r.order_no || '')) { skipped++; continue; }
    // 매출·부가세는 처리금액이 있을 때만 저장(부가세 10% 검사를 통과했거나 사람이 고친 값) — 의심스러운 낱개 값은 넣지 않음
    const ok = r.amount != null;
    const incoming = { order_no: r.order_no, visit_date: r.visit_date || null, amount: r.amount ?? null,
                       sales: ok ? r.sales ?? null : null, vat: ok ? r.vat ?? null : null,
                       material: r.material ?? null, pay_method: r.pay_method || null, action: r.action || null };
    // 콜 구분: P/N/PC 표시는 정산 화면에 나중에 붙기도 함 → 찍을 때마다 다시 반영. 표식이 안 보이면(일반) 기존 구분 유지,
    // 사람이 일괄 화면에서 고르면 그대로
    const ex = await findByOrderNo(r.order_no);
    // 사람이 보지 않은 의심스러운 금액은 이미 있는 금액을 덮지 않음. 다르면 확인할 칸으로만 남김
    let doubts = batch.auto ? r.doubts || [] : [];
    for (const [k, all] of [['sales', ['sales', 'vat', 'amount']], ['material', ['material']]]) if (doubts.includes(k) && ex && (!empty(ex[k]) || (k === 'sales' && !empty(ex.amount)))) {
      if (ex[k] === r[k]) doubts = doubts.filter(x => x !== k);
      for (const x of all) incoming[x] = null;
    }
    if (r.pay_kept) incoming.pay_method = null; // 결제 칸이 안 보인 사진 → 저장된 결제 유지
    const call = callNow(r, ex);
    // 저장된 P·PC콜이 확실하지 않은 표식으로 일반이 되면(단가의 오더 수에 들어감) 확인할 칸으로 남김
    if (batch.auto && call === null && ex?.call_type && !r.call_type_manual && (r.flags || []).includes('콜 구분 확인')) doubts = [...doubts, 'call_type'];
    let rec;
    // 완료내역에서 먼저 저장된 조치와 같은 글이면 저장된 쪽을 지킴 (이 화면에서 직접 고친 값은 그대로 반영)
    if (ex && batch.engine !== 'claude' && r.action === (r.action_read ?? r.action) && sameRemark(ex.action, r.action) && !rejoined(ex.action, r.action)) incoming.action = null;
    if (ex) { rec = merge(ex, incoming); merged++; }
    else { rec = { ...incoming, created_at: now }; created++; }
    if (incoming.pay_method) { if (r.pay_guess) rec.pay_guess = true; else delete rec.pay_guess; }
    if (call !== undefined) { rec.call_type = call; rec.call_t = r.call_type_manual ? Date.now() : batch.shot.t; }
    if (incoming.amount != null) rec.amount_src = 'settle'; // 정산 금액 표시 — 접수·결제 화면 금액으로 덮지 않음
    // 정산 확인일 (사용자 결정 2026.12.21): 지난정산 화면에 이 오더가 처음 보인 사진의 촬영일. 실적월은 이 날짜로 정함.
    // 나중에 다시 찍어도 더 이른 날짜를 유지 (지난정산은 15일 동안 계속 보이므로). 방문일보다 앞설 수는 없음
    if (rec.amount != null) {
      let d = batch.shot.date;
      const first = rec.visit_date && (batch.next && batch.shot.src !== 'manual' ? addDay(rec.visit_date, 1) : rec.visit_date);
      if (first && d < first) d = first;
      // 처리실적(마감 전) 화면은 정산일이 다음 날 (사용자 결정 2026.12.28). settle_next: 그렇게 정한 정산일
      //    'guess' = 찍은 날을 몰라 오늘로 짐작한 것
      //  - 처리실적: 이미 있는 정산일은 하루까지만 늦춤(예전 버전이 찍은 날로 저장한 것이 바로잡힘). 마감을 미뤄 며칠 뒤 다시 찍은 것은
      //    촬영 시각이 분명할 때 7일까지. 옛 사진을 나중에 다시 넣거나 화면을 잘못 가려도 실적 달이 바뀌지 않게 함
      //  - 지난정산: 마감한 날 저녁에 바로 찍어도 앞당기지 않음. 이틀 넘게 이르면 처리실적 쪽 날짜가 틀린 것
      if (rec.settle_manual) { /* 직접 고친 값 유지 */ }
      else if (batch.next) {
        const had = rec.settle_seen, src = batch.shot.src, most = had && addDay(had, rec.settle_next && src === 'exif' ? 7 : 1);
        if (src === 'manual') { rec.settle_seen = d; rec.settle_manual = true; delete rec.settle_next; }
        else if (!had || (src !== 'now' && (d < had ? rec.settle_next !== true : d <= most))) { rec.settle_seen = d; rec.settle_next = src === 'now' ? 'guess' : true; }
      } else if (!rec.settle_seen || d < (rec.settle_next ? addDay(rec.settle_seen, -1) : rec.settle_seen)) { rec.settle_seen = d; delete rec.settle_next; }
    }
    const sure = k => (k === 'call_type' ? call !== undefined && !(r.flags || []).includes('콜 구분 확인') : !empty(incoming[k]) && String(rec[k]) === String(incoming[k]));
    setCheck(rec, [...(ex?.check || []).filter(k => !sure(k)), ...(batch.auto ? [...doubts, batch.shot.src === 'now' && rec.settle_seen !== ex?.settle_seen && 'settle_seen'] : [])]);
    // 주소 (2026.12.16-2 사용자 결정): 주소 기준은 접수 화면. 정산 화면 주소는 접번 확인 대조에만 쓰고 저장하지 않음
    // (정산 문자 칸은 시·도 없이 도로명부터 나와서 전체 주소가 아님)
    if (rec.amount != null) rec.canceled = false; // 정산에 금액이 있으면 실제로 처리된 오더
    rec.status = computeStatus(rec);
    rec.updated_at = now;
    used.set(r, await saveRecord(rec));
    if (batch.engine !== 'claude' && r.action_read && r.action) learn(r.action_read, r.action);
  }
  try { if (!localStorage.lastSettleShot || batch.shotDay > localStorage.lastSettleShot) localStorage.lastSettleShot = batch.shotDay; } catch {}
  shotLog = batchLog(used);
  return { merged, created, skipped, ids: [...used.values()] };
}

/* ---------- 설정 ---------- */
function openSettings() {
  $('#setKey').value = settings.apiKey;
  $('#setModel').value = settings.model;
  $('#setEngine').value = settings.engine;
  updateUse();
  $('#setKeep').checked = localStorage.getItem('keepShots') === '1';
  $('#setShots').value = shotsMode(); updateShots();
  $('#setEmail').value = localStorage.getItem('backupEmail') || '';
  $('#setScriptUrl').value = localStorage.getItem('mailScriptUrl') || '';
  $('#setScriptToken').value = localStorage.getItem('mailScriptToken') || '';
  gmailBackup = null; $('#backGmailNext').hidden = true;
  updateBackupInfo();
  updateLearnInfo();
  goTab('viewSettings');
}
function updateUse() {
  const u = useNow();
  $('#useInfo').hidden = !settings.apiKey && !u.n;
  $('#useInfo').textContent = `이번 달 Claude ${u.n}장, 약 ${u.won.toLocaleString('ko-KR')}원`;
}
// 📧 보내기 화면 (달을 정해서 열 수 있음)
async function openSend(month) {
  $('#setScriptUrl').value = localStorage.getItem('mailScriptUrl') || '';
  $('#setScriptToken').value = localStorage.getItem('mailScriptToken') || '';
  await fillReport(month);
  goTab('viewSend');
}
// 아래 메뉴
$('#tabBar').onclick = e => {
  const b = e.target.closest('[data-tab]'); if (!b) return;
  const t = b.dataset.tab;
  if (t === 'viewHome') { pendingMode = false; goTab('viewHome'); } // 미정산 목록을 보던 중이면 원래 목록으로
  else if (t === 'viewMonth') openMonth(history.state?.view === 'viewMonth' ? monthView.month : ymNow(0), localStorage.getItem('monthMode') || 'list');
  else if (t === 'viewSend') openSend(history.state?.view === 'viewSend' ? $('#repMonth').value : undefined);
  else openSettings();
};

/* ---------- 월 내역 엑셀 (정산일 기준) ---------- */
const ymNow = (k = 0) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + k); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const ymLabel = m => `${m.slice(0, 4)}년 ${Number(m.slice(5))}월`;
const scriptCfg = () => ({ url: ($('#setScriptUrl').value || localStorage.getItem('mailScriptUrl') || '').trim(),
                           token: ($('#setScriptToken').value || localStorage.getItem('mailScriptToken') || '').trim() });
async function fillReport(pick) {
  const months = await reportMonths(), sel = $('#repMonth');
  sel.innerHTML = months.map(m => `<option value="${m}">${ymLabel(m)}${localStorage.getItem('reportSent_' + m) ? ' (보냄)' : ''}</option>`).join('');
  sel.value = pick && months.includes(pick) ? pick : months.find(m => m <= today().slice(0, 7)) || months[0]; // 말일의 처리실적은 다음 달 것이라 맨 앞에 와도 고르지 않음
  // 받는 메일: 설정에 저장한 주소가 기본
  $('#repEmail').value = localStorage.getItem('backupEmail') || '';
  updateRepInfo();
}
async function updateRepInfo() {
  const r = await buildMonthReport($('#repMonth').value);
  $('#repInfo').textContent = `${r.month}: 기록 ${r.count}건 · 기사순익 ${won(r.stats.earn)} · 단가 ${r.stats.unitPrice != null ? won(r.stats.unitPrice) : '-'}`
    + (r.pending ? ` · 정산 전 ${r.pending}건` : '');
  const c = scriptCfg(), ready = !!(c.url && c.token);
  $('#btnRepSend').textContent = ready ? '⚡ 바로 발송' : '⚡ 바로 발송 (설정 필요)';
  $('#btnRepSend').classList.toggle('primary', ready);
  $('#repDirectNote').textContent = ready ? '버튼 한 번이면 내 Gmail에서 바로 나가요.' : '버튼 한 번이면 끝. 처음 한 번 설정이 필요해요 (아래 \'바로 발송 설정하기\').';
}
$('#repMonth').onchange = updateRepInfo;
$('#setScriptUrl').oninput = $('#setScriptToken').oninput = () => {
  localStorage.setItem('mailScriptUrl', $('#setScriptUrl').value.trim());
  localStorage.setItem('mailScriptToken', $('#setScriptToken').value.trim());
  updateRepInfo();
};
const validEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
function reportEmail() {
  const email = $('#repEmail').value.trim();
  if (!validEmail(email)) { toast('받는 메일 주소를 확인해 주세요'); $('#repEmail').focus(); return null; }
  if (!localStorage.getItem('backupEmail')) { localStorage.setItem('backupEmail', email); $('#setEmail').value = email; } // 처음 쓴 주소는 기본 주소로
  return email;
}
async function makeReport() {
  busy(true, '엑셀 만드는 중…');
  try { return await buildMonthReport($('#repMonth').value); }
  catch (e) { toast('엑셀을 못 만들었어요: ' + e.message, 4000); return null; }
  finally { busy(false); }
}
const markSent = m => { localStorage.setItem('reportSent_' + m, String(Date.now())); fillReport(m); refreshHome(); };
function openAutoMail() { $('#autoMail').open = true; $('#autoMail').scrollIntoView({ behavior: 'smooth' }); toast('처음 한 번 설정이 필요해요. 1번부터 차례로 해 주세요.', 4000); }
// ⚡ 바로 발송 (구글 스크립트). 설정이 안 됐으면 설정 칸을 열어 줌
$('#btnRepSend').onclick = async () => {
  const c = scriptCfg();
  if (!(c.url && c.token)) { openAutoMail(); return; }
  const email = reportEmail(); if (!email) return;
  const month = $('#repMonth').value, r = await makeReport(); if (!r) return;
  busy(true, '메일 보내는 중…');
  try {
    const out = await sendReportByScript(r, { ...c, email });
    busy(false);
    toast(`✅ ${email}(으)로 ${r.month} 내역을 보냈어요.` + (out.left != null ? ` (오늘 남은 발송 ${out.left}회)` : ''), 4000);
    markSent(month);
  } catch (e) {
    busy(false);
    if (confirm(`바로 발송이 안 됐어요.\n${e.message}\n\nGmail로 보낼까요? (엑셀 저장 → Gmail 열기)`)) $('#btnRepGmail').click();
  }
};
// ✉️ Gmail로 보내기 — 두 단계: ① 엑셀 저장(다운로드 확인 창) → 다 받은 뒤 ② Gmail 열기
let gmailReport = null;
const hideGmailNext = () => { gmailReport = null; $('#repGmailNext').hidden = true; };
$('#btnRepGmail').onclick = async () => {
  const email = reportEmail(); if (!email) return;
  const r = await makeReport(); if (!r) return;
  gmailReport = { r, email, month: $('#repMonth').value };
  downloadFile(r.file);
  $('#repGmailNext').hidden = false;
  $('#repGmailNext').scrollIntoView({ behavior: 'smooth', block: 'center' });
};
$('#btnRepGmailAgain').onclick = () => { if (gmailReport) downloadFile(gmailReport.r.file); };
$('#btnRepGmail2').onclick = () => {
  if (!gmailReport) return;
  const { r, email, month } = gmailReport;
  const to = $('#repEmail').value.trim(); // 그사이 주소를 고쳤으면 고친 주소로
  hideGmailNext();
  markSent(month);
  toast(`Gmail에서 📎 → 파일 첨부 → '${r.file.name}' 고르고 보내세요.`, 6000);
  openMailCompose(r, validEmail(to) ? to : email);
};
$('#repMonth').addEventListener('change', hideGmailNext);
// 📤 공유창
$('#btnRepShare').onclick = async () => {
  const email = reportEmail(); if (!email) return;
  const month = $('#repMonth').value, r = await makeReport(); if (!r) return;
  const how = await shareReport(r, email);
  if (how === 'cancel') return;
  if (how === 'download') toast('공유창을 쓸 수 없어 엑셀만 저장했어요. ✉️ Gmail로 보내기를 이용해 주세요.', 5000);
  if (how === 'share') toast('Gmail 고르고, 받는 사람 칸을 길게 눌러 붙여넣기 하세요. (주소가 복사되어 있어요)', 5000);
  markSent(month);
};
$('#btnRepSave').onclick = async () => {
  try { downloadFile((await buildMonthReport($('#repMonth').value)).file); toast('다운로드 폴더에 저장했어요'); }
  catch (e) { toast('엑셀을 못 만들었어요: ' + e.message, 4000); }
};
// 발송 코드: 비밀번호를 앱이 만들어 코드에 넣음. 누르는 즉시(기다림 없이) 복사해야 폰에서 복사 권한이 유지됨
function scriptCode() {
  let token = ($('#setScriptToken').value || '').trim();
  if (!token) {
    const a = new Uint8Array(12); crypto.getRandomValues(a);
    token = 'rh-' + [...a].map(x => x.toString(36).padStart(2, '0')).join('').slice(0, 16);
    $('#setScriptToken').value = token; localStorage.setItem('mailScriptToken', token);
  }
  const code = MAIL_SCRIPT.replace('%TOKEN%', token);
  const box = $('#scriptCode'); box.value = code; box.hidden = false; // 복사가 안 되는 폰은 여기서 길게 눌러 복사
  return code;
}
// 1) 숨은 칸을 선택해 execCommand로 복사(누른 순간 바로 됨) 2) 클립보드 API도 함께
function copyNow(text, box) {
  let ok = false;
  try { box.removeAttribute('readonly'); box.focus(); box.select(); box.setSelectionRange(0, text.length); ok = document.execCommand('copy'); }
  catch {} finally { box.setAttribute('readonly', ''); box.blur(); }
  const p = navigator.clipboard?.writeText ? navigator.clipboard.writeText(text).then(() => true, () => ok) : Promise.resolve(ok);
  return p;
}
$('#btnCopyScript').onclick = async () => {
  const code = scriptCode(), btn = $('#btnCopyScript');
  const ok = await copyNow(code, $('#scriptCode'));
  btn.textContent = ok ? '✅ 복사됨 — 2번으로' : '1. 📋 발송 코드 복사 (아래 칸에서 직접 복사)';
  toast(ok ? '✅ 코드를 복사했어요. 2번 버튼을 눌러 새 프로젝트에 붙여넣으세요.' : '복사가 막혔어요. 아래 칸을 길게 눌러 → 모두 선택 → 복사 해 주세요.', 5000);
};
$('#btnShareScript').onclick = async () => {
  const code = scriptCode();
  if (navigator.share) {
    try { await navigator.share({ text: code }); /* 제목을 넣으면 카톡이 코드 앞에 붙여 붙여넣을 때 오류가 났음 */ return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  toast('공유가 안 돼요. 아래 칸을 길게 눌러 복사해 주세요.', 4000);
};
// 웹 앱 주소 꺼내기: 앞뒤 글·줄바꿈이 섞여 있어도 주소만 뽑고, 틀린 종류면 이유를 알려 줌
function pickScriptUrl(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return { err: '5번 칸이 비어 있어요. 배포를 마치면 나오는 \'웹 앱\' 주소를 복사해서 붙여넣어 주세요.' };
  const m = t.match(/https:\/\/script\.google\.com\/(?:a\/macros\/[^\/\s]+|macros)\/s\/[A-Za-z0-9_-]+\/exec/);
  if (m) return { url: m[0] };
  if (/\/dev\b/.test(t)) return { err: '이건 \'테스트 배포\' 주소(/dev)예요. [배포] → [새 배포]로 만든 웹 앱 주소(/exec)를 넣어 주세요.' };
  if (/script\.google\.com\/(home|d\/)/.test(t)) return { err: '이건 코드 편집 화면 주소예요. [배포] → [새 배포] → [배포]를 누른 뒤 나오는 \'웹 앱\' 주소를 복사해 주세요.' };
  if (/script\.googleusercontent\.com/.test(t)) return { err: '이건 실행 결과 화면 주소예요. 배포 화면의 \'웹 앱\' 주소(…/exec)를 복사해 주세요.' };
  if (/^[A-Za-z0-9_-]{30,}$/.test(t)) return { err: '이건 \'배포 ID\'예요. 그 아래 \'웹 앱\' 주소(https://…/exec) 옆 [복사]를 눌러 주세요.' };
  return { err: '웹 앱 주소가 아니에요. 배포 화면의 \'웹 앱\' 주소(https://script.google.com/macros/s/…/exec) 옆 [복사]를 눌러 주세요.' };
}
$('#btnPasteUrl').onclick = async () => {
  try {
    const p = pickScriptUrl(await navigator.clipboard.readText());
    if (p.err) { toast(p.err, 6000); return; }
    const t = p.url; $('#setScriptUrl').value = t; localStorage.setItem('mailScriptUrl', t); updateRepInfo(); toast('✅ 주소를 넣었어요. 6번 시험 발송을 눌러 주세요.');
  } catch { toast('붙여넣기 권한이 없어요. 주소 칸을 길게 눌러 붙여넣기 해 주세요.', 4000); }
};
$('#btnTestScript').onclick = async () => {
  const email = reportEmail(); if (!email) return;
  const p = pickScriptUrl($('#setScriptUrl').value || localStorage.getItem('mailScriptUrl'));
  if (p.err) { toast(p.err, 6000); $('#setScriptUrl').focus(); return; }
  $('#setScriptUrl').value = p.url; localStorage.setItem('mailScriptUrl', p.url);
  const c = scriptCfg();
  if (!c.token) { toast('1번 \'발송 코드 복사\'부터 해 주세요 (비밀번호가 그때 만들어져요)', 4000); return; }
  busy(true, '시험 발송 중…');
  try {
    const r = await buildMonthReport($('#repMonth').value);
    r.month = '[시험] ' + r.month;
    const out = await sendReportByScript(r, { ...c, email });
    toast(`✅ 시험 메일을 보냈어요. 메일함을 확인해 주세요. 이제 '⚡ 바로 발송'을 쓰면 돼요.` + (out.left != null ? ` (오늘 남은 발송 ${out.left}회)` : ''), 5000);
  } catch (e) { toast('시험 발송 실패: ' + e.message + (/비밀번호/.test(e.message) ? ' → 1번 코드를 다시 복사해 붙여넣고, 3번 배포를 \'새 버전\'으로 다시 해 주세요.' : ''), 8000); }
  finally { busy(false); }
};
async function updateBackupInfo() {
  const n = (await allRecords()).length;
  const last = localStorage.getItem('lastBackupAt');
  $('#backupInfo').textContent = `저장된 기록 ${n}건 · 마지막 백업 ${last ? fmtDate(Number(last)) : '없음'}`;
  const c = scriptCfg(), ready = !!(c.url && c.token);
  $('#btnBackSend').textContent = ready ? '⚡ 바로 발송' : '⚡ 바로 발송 (설정 필요)';
  showAutoBack();
  $('#btnBackSend').classList.toggle('primary', ready); $('#btnMailBackup').classList.toggle('primary', !ready); // 설정 전에는 예전처럼 공유창이 기본
}

// 백업 보내기: 월 내역 엑셀과 같은 네 가지 방법, 같은 '바로 발송' 설정
// 설정의 받을 이메일을 바꿔 저장: 그 주소로 자동 백업을 받던 폰이면 새 주소로 따라감
function setMail(email) {
  const old = localStorage.getItem('backupEmail');
  if (old && validEmail(email) && localStorage.getItem('autoBackupTo') === old) localStorage.setItem('autoBackupTo', email);
  localStorage.setItem('backupEmail', email);
}
function backupEmail() {
  const email = $('#setEmail').value.trim();
  if (!validEmail(email)) { toast('이메일 주소를 확인해 주세요'); $('#setEmail').focus(); return null; }
  setMail(email);
  return email;
}
async function makeBackup() {
  busy(true, '백업 파일 만드는 중…'); // 연달아 눌러 두 번 저장되지 않게
  try { return await makeBackupFile(); }
  catch (e) { toast('백업 실패: ' + e.message, 4000); return null; }
  finally { busy(false); }
}
const noteBackup = b => { const sent = b ? Date.now() : lastSent(); if (sent) localStorage.setItem('lastBackupSent', String(sent)); localStorage.setItem('lastBackupAt', String(Date.now())); localStorage.setItem('lastBackupSig', b?.sig || ''); updateBackupInfo(); }; // sig는 실제로 보낸 것이 확인된 바로 발송만
const markBackup = b => { noteBackup(b); refreshHome(); };

/* 자동 백업: 바로 발송을 설정한 폰은 앱을 열 때(다시 볼 때도) 한 달에 한 번, 지난달까지의 기록을 조용히 보냄(사용자 결정 2026.12.28).
   이번 달에 이미 바로 발송으로 보냈거나 마지막 백업 뒤로 바뀐 것이 없으면 안 보냄. 파일은 전체 기록이라 마지막 메일 하나로 모두 복원됨.
   받는 곳(autoBackupTo)은 설정에서 자동을 켜거나 ⚡ 바로 발송으로 백업을 보낸 주소만. 백업에는 고객 주소가 있어, 월 내역을 남에게 보내며 적은 주소로는 가지 않게 함.
   실패해도 하던 일을 막지 않음. 계속 안 되면 8일부터 홈의 백업 알림이 뜸 */
let autoSending = false;
const autoTo = () => localStorage.getItem('autoBackupTo'); // null = 아직 안 정함, '' = 끔
function autoBackupCfg() {
  const email = localStorage.getItem('backupEmail') || '';
  const { url } = pickScriptUrl(localStorage.getItem('mailScriptUrl')), token = localStorage.getItem('mailScriptToken'); // 구글 스크립트 주소가 확실할 때만
  return backupSig && url && token && validEmail(email) && autoTo() === email ? { url, token, email } : null;
}
// 바로 발송으로 실제로 간 때. 공유창·Gmail은 보냈는지 알 수 없어 치지 않음 (2026.12.28-5 전에는 이 값이 없어, sig가 있으면 마지막 백업이 바로 발송이었음)
const lastSent = () => Number(localStorage.getItem('lastBackupSent') || (localStorage.getItem('lastBackupSig') && localStorage.getItem('lastBackupAt')) || 0);
async function autoBackup() {
  const c = autoBackupCfg(), today = new Date().toDateString(), day = k => new Date(Number(localStorage.getItem(k) || 0)).toDateString();
  if (!c || autoSending || MIXED || !navigator.onLine || document.hidden || !$('#busy').hidden || ymOf(lastSent()) === ymNow()) return;
  const ago = Date.now() - Number(localStorage.getItem('autoBackupTry') || 0); if (ago >= 0 && ago < 3600e3) return;
  autoSending = true;
  try {
    const b = await makeBackupFile();
    if (!b.count || b.sig === localStorage.getItem('lastBackupSig')) return;
    // 답을 못 받고 끊긴 것은 메일이 이미 갔을 수 있으니, 같은 내용은 오늘 또 보내지 않음
    if (day('autoBackupTry') === today && b.sig === localStorage.getItem('autoBackupTrySig')) return;
    localStorage.setItem('autoBackupTry', String(Date.now())); localStorage.setItem('autoBackupTrySig', b.sig);
    await sendFileByScript({ ...b, subject: `[수리이력 백업] ${ymLabel(ymNow(-1))}까지 (전체 ${b.count}건)` }, c);
    noteBackup(b); refreshBackupNudge();
  } catch (e) {
    if (e.refused) localStorage.setItem('autoBackupTrySig', ''); // 스크립트가 못 보냈다고 답함: 한 시간 뒤 다시
    console.warn('자동 백업 실패', e);
  } finally { autoSending = false; }
}
function showAutoBack() {
  const box = $('#setAutoBack'); if (!box) return; // 옛 index.html과 섞였을 때
  const c = scriptCfg(), email = $('#setEmail').value.trim();
  $('#autoBackRow').hidden = !(c.url && c.token);
  box.checked = !!email && autoTo() === email;
  $('#autoBackTo').textContent = validEmail(email) ? email : '';
}
if ($('#setAutoBack')) $('#setAutoBack').onchange = e => { // 바로 적용
  if (!e.target.checked) localStorage.setItem('autoBackupTo', '');
  else { const email = backupEmail(); if (email) localStorage.setItem('autoBackupTo', email); }
  showAutoBack();
};
$('#setEmail').addEventListener('input', showAutoBack);
$('#btnBackSend').onclick = async () => {
  const c = scriptCfg();
  if (!(c.url && c.token)) { await openSend(); openAutoMail(); return; }
  const email = backupEmail(); if (!email) return;
  const b = await makeBackup(); if (!b) return;
  busy(true, '백업 보내는 중…');
  try {
    const out = await sendFileByScript(b, { ...c, email });
    busy(false);
    if (autoTo() !== '') localStorage.setItem('autoBackupTo', email); // 백업이 실제로 간 내 주소: 끄지 않았으면 다음부터 자동
    markBackup(b);
    toast(`✅ ${email}(으)로 백업 ${b.count}건을 보냈어요.` + (out.left != null ? ` (오늘 남은 발송 ${out.left}회)` : ''), 4000);
  } catch (e) {
    busy(false);
    if (confirm(`바로 발송이 안 됐어요.\n${e.message}\n\nGmail로 보낼까요? (백업 파일 저장 → Gmail 열기)`)) { if (history.state?.view !== 'viewSettings') openSettings(); $('#btnBackGmail').click(); }
  }
};
let gmailBackup = null;
$('#btnBackGmail').onclick = async () => {
  if (!backupEmail()) return;
  const b = await makeBackup(); if (!b) return;
  gmailBackup = b;
  downloadFile(b.file);
  $('#backGmailNext').hidden = false;
  $('#backGmailNext').scrollIntoView({ behavior: 'smooth', block: 'center' });
};
$('#btnBackGmailAgain').onclick = () => { if (gmailBackup) downloadFile(gmailBackup.file); };
$('#btnBackGmail2').onclick = () => {
  if (!gmailBackup) return;
  const email = backupEmail(); if (!email) return;
  const b = gmailBackup;
  gmailBackup = null; $('#backGmailNext').hidden = true;
  markBackup();
  toast(`Gmail에서 📎 → 파일 첨부 → '${b.file.name}' 고르고 보내세요.`, 6000);
  composeFile(b, email);
};
$('#btnMailBackup').onclick = async () => {
  const email = backupEmail(); if (!email) return;
  const b = await makeBackup(); if (!b) return;
  const how = await shareFile(b, email);
  if (how === 'cancel') return;
  if (how === 'download') toast('공유창을 쓸 수 없어 백업 파일만 저장했어요. ✉️ Gmail로 보내기를 이용해 주세요.', 5000);
  if (how === 'share') toast('Gmail 고르고, 받는 사람 칸을 길게 눌러 붙여넣기 하세요. (주소가 복사되어 있어요)', 5000);
  markBackup();
};
$('#btnBackSave').onclick = async () => {
  const b = await makeBackup(); if (!b) return;
  downloadFile(b.file); toast('다운로드 폴더에 저장했어요'); // 폰 밖으로 나간 것이 아니니 '마지막 백업'은 그대로
};

$('#btnRestore').onclick = () => $('#fileRestore').click();
$('#fileRestore').addEventListener('change', async e => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  if (!confirm(`${file.name}\n이 백업으로 복원할까요?\n같은 접수번호는 더 최근에 수정된 기록이 남아요.`)) return;
  try {
    const r = await restoreFromFile(file);
    toast(`복원 완료: 추가 ${r.added} · 갱신 ${r.updated} · 유지 ${r.skipped}`, 4000);
    backToHome();
  } catch (err) {
    toast('복원 실패: ' + err.message, 4000);
  }
});
$('#setKeep').onchange = e => localStorage.setItem('keepShots', e.target.checked ? '1' : ''); // 바로 적용
// 틀리게 읽은 사진 모으기
async function updateShots() {
  const { fresh, sent } = await shotCount(), b = $('#btnShots');
  b.hidden = !fresh && !sent;
  b.textContent = fresh ? `📤 모은 사진 ${fresh}장 보내기` : `📤 보낸 사진 ${sent}장 다시 보내기`;
}
$('#setShots').onchange = async e => {
  const v = e.target.value, { any } = await shotCount();
  if (!v && any) {
    if (!confirm(`모아 둔 사진 ${any}장을 지울까요?`)) { e.target.value = shotsMode(); return; }
  }
  localStorage.setItem('collectShots', v); // 지우기 전에 바꿔야 그 사이 넣던 사진이 되살아나지 않음
  if (!v) await clearShots().catch(() => {});
  updateShots();
};
// 보내기 창: 찍은 날짜별로 고름. 안 보낸 날짜가 골라져 있어 바로 보낼 수 있음
let shotSel = null; // { ids: 이번에 보낼 것, pack: 미리 묶어 둔 파일, turn }
const dayText = d => new Date(+d.slice(0, 4), d.slice(4, 6) - 1, +d.slice(6)).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric', weekday: 'short' });
$('#btnShots').onclick = async () => {
  const days = await shotDays().catch(() => []); if (!days.length || !$('#shotSheet').hidden) return;
  const first = !days[0].sent;
  $('#shotDays').innerHTML = days.map(d => `<label class="check"><input type="checkbox" data-ids="${d.ids.join()}" ${first && !d.sent ? 'checked' : ''}><b>${dayText(d.day)}</b><span>${d.ids.length}장${d.sent ? ' · 보냄' : ''}</span></label>`).join('');
  $('#shotSheet').hidden = false;
  pushView({ view: 'viewSettings', shots: true }); // 뒤로가기 = 이 창만 닫기
  packShots();
};
// 누른 뒤에 묶으면 큰 사진에서 공유창을 열 수 있는 시간이 지나므로 고를 때 미리 묶어 둠
async function packShots() {
  const ids = [...$('#shotDays').querySelectorAll('input:checked')].flatMap(el => el.dataset.ids.split(',').map(Number)), me = shotSel = { ids, pack: null };
  const b = $('#btnShotSend'); b.disabled = true; b.textContent = ids.length ? '사진 묶는 중…' : '날짜를 골라 주세요';
  if (!ids.length) return;
  try {
    const pack = await bundle(ids, { ...LABELS, rows: '빠진 줄' }, n => { if (shotSel !== me) return false; if (n) b.textContent = `사진 묶는 중… ${n}장`; });
    if (shotSel !== me) return;
    if (!pack) { closeShots(); return updateShots(); } // 고른 사진이 그 사이 지워짐
    me.pack = pack; b.disabled = false;
    b.textContent = pack.count < ids.length ? `${ids.length}장 중 ${pack.count}장 보내기` : `${ids.length}장 보내기`;
  } catch (e) { if (shotSel === me) b.textContent = '사진을 묶지 못했어요'; }
}
$('#shotDays').onchange = packShots;
const closeShots = () => { if (!$('#shotSheet').hidden) history.back(); };
$('#btnShotClose').onclick = closeShots;
$('#btnShotSend').onclick = async () => {
  const me = shotSel, pack = me?.pack; if (!pack) return;
  $('#btnShotSend').disabled = true;
  const how = await shareFile({ file: pack.file, subject: '수리이력 모은 사진', body: `사진 ${pack.count}장` });
  if (how === 'cancel') { if (shotSel === me) $('#btnShotSend').disabled = false; return; } // 취소하면 안 보낸 것으로 둠
  await markShotsSent(pack.ids).catch(() => {});
  await updateShots();
  toast(how === 'share' ? `${pack.count}장을 보냈어요` : `${pack.count}장을 다운로드 폴더에 저장했어요`, 5000);
  if (shotSel !== me) return;
  // 한 번에 다 못 보냈으면 창을 그대로 두고 나머지를 묶음
  const done = new Set(pack.ids);
  for (const el of $('#shotDays').querySelectorAll('input:checked')) {
    const left = el.dataset.ids.split(',').filter(id => !done.has(Number(id)));
    if (left.length) { el.dataset.ids = left.join(); el.parentNode.querySelector('span').textContent = `${left.length}장`; } else el.parentNode.remove();
  }
  if ($('#shotDays').querySelector('input:checked')) packShots(); else closeShots();
};
$('#btnSaveSettings').onclick = () => {
  if (MIXED) return toast('업데이트 중이에요. 앱을 닫았다 다시 열어 주세요.', 4000); // 없는 칸을 빈 값으로 저장하지 않게
  localStorage.setItem('apiKey', $('#setKey').value.trim());
  localStorage.setItem('model', $('#setModel').value);
  localStorage.setItem('engine', $('#setEngine').value);
  setMail($('#setEmail').value.trim()); showAutoBack();
  localStorage.setItem('mailScriptUrl', $('#setScriptUrl').value.trim());
  localStorage.setItem('mailScriptToken', $('#setScriptToken').value.trim());
  updateUse();
  toast('✅ 설정을 저장했어요');
};

attachVoice($('#btnVoiceForm'), $('#form').memo);

/* ---------- 설치 / 실행 환경 안내 ---------- */
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isSamsung = /SamsungBrowser/i.test(navigator.userAgent);
const isInApp = /KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|Line\/|DaumApps|everytimeApp|; wv\)/i.test(navigator.userAgent);

// 크롬이 "설치 가능"이라고 알려주면 설치 창을 바로 띄울 수 있음
let installEvent = null;
window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installEvent = e;
  $('#btnInstall').hidden = false;
  renderInstallGuide();
});
window.addEventListener('appinstalled', () => {
  installEvent = null;
  $('#btnInstall').hidden = true;
  $('#installBanner').hidden = true;
  renderInstallGuide();
  toast('홈 화면에 설치했어요. 이제 수리이력 아이콘으로 여세요.', 4000);
});

async function doInstall() {
  if (installEvent) {
    installEvent.prompt();
    const { outcome } = await installEvent.userChoice;
    if (outcome === 'accepted') { installEvent = null; $('#btnInstall').hidden = true; }
    return;
  }
  // 설치 창을 바로 못 띄우는 경우 → 메뉴 위치 안내로
  openSettings();
  setTimeout(() => $('#installSection').scrollIntoView({ block: 'start' }), 50);
}
$('#btnInstall').onclick = doInstall;
$('#btnInstallBanner').onclick = doInstall;
$('#btnInstallSettings').onclick = doInstall;

// 설치 안내: 브라우저마다 메뉴 위치를 그대로 보여줌. 설치 신호(beforeinstallprompt)가 없어도 항상 설치 가능
function renderInstallGuide() {
  const g = $('#installGuide');
  $('#btnInstallSettings').hidden = !installEvent || isStandalone();
  if (isStandalone()) { g.innerHTML = '✅ 설치된 앱으로 실행 중이에요.'; return; }
  if (isInApp) {
    g.innerHTML = '카카오톡·네이버 앱 안에서는 설치가 안 돼요.<ol><li>오른쪽 위 <b>⋮</b> 또는 <b>⋯</b></li><li><b>다른 브라우저로 열기</b> → <b>Chrome</b></li><li>크롬에서 이 화면의 안내대로 설치</li></ol>';
    return;
  }
  if (isSamsung) {
    g.innerHTML = '<ol><li>아래쪽 <b>≡</b>(메뉴)</li><li><b>현재 페이지 추가</b></li><li><b>홈 화면</b></li></ol>';
    return;
  }
  g.innerHTML = (installEvent ? '아래 <b>📲 지금 설치하기</b>를 누르거나, 크롬 메뉴로 설치하세요.' : '크롬 메뉴로 설치하세요.')
    + '<ol><li>주소창 오른쪽 <b>⋮</b>(점 세 개)</li><li><b>홈 화면에 추가</b> (또는 <b>앱 설치</b>)</li>'
    + '<li>뜨는 창에서 <b>설치</b> 선택 (바로가기 만들기 ✕)</li></ol>'
    + '설치 뒤에는 홈 화면의 파란 <b>수리이력</b> 아이콘으로 여세요.';
}

// 앱으로 설치되지 않은 상태면 홈 위쪽에 설치 안내 띠 (닫기 없이 항상, 설치하면 사라짐)
if (!isStandalone() && !isInApp) $('#installBanner').hidden = false;
$('#appVersion').textContent = `앱 버전 ${APP_VERSION}${pp.testLanes ? ` · 시험 ${pp.testLanes > 1 ? '두' : '한'} 장씩 읽기` : ''}`;
renderInstallGuide();

// 카카오톡·네이버 등 앱 안의 브라우저는 저장 공간이 크롬과 따로라서 기록이 안 보이거나 사라질 수 있음
(function checkEnv() {
  const n = $('#envNotice');
  if (isInApp) {
    n.textContent = '⚠ 카카오톡·네이버 같은 앱 안에서 열려 있어요.\n여기서 저장한 기록은 크롬에서 안 보여요. 오른쪽 위 메뉴에서 "다른 브라우저로 열기 → Chrome"을 눌러주세요.';
    n.hidden = false;
  }
})();

/* ---------- 인터넷 필수: 끊기면 화면을 막고, 다시 연결되면 풀어줌 ---------- */
function updateOnline() {
  const off = !navigator.onLine;
  $('#offline').hidden = !off;
  if (off) { busy(false); pendingCount().then(n => { $('#keepInfo').textContent = n ? `찍어 둔 사진 ${n}장 · 연결되면 홈에서 읽어요` : ''; }); }
  else refreshPendingNudge();
}
window.addEventListener('online', updateOnline);
window.addEventListener('offline', updateOnline);
updateOnline();

/* ---------- 시작 ---------- */
const wasMulti = Date.now() - Number(localStorage.getItem('multiOpen') || 0) < 30 * 60000; // 여러 장 목록을 보던 중에 앱이 다시 열림
unwindHome(); // 다른 화면을 보다 앱이 새로 열렸으면 그 기록도 치움
show('viewHome'); // 아래 메뉴 '홈' 표시
if (wasMulti) (async () => {
  diag(`목록을 보다 다시 열림 (${performance.getEntriesByType('navigation')[0]?.type || ''}${document.wasDiscarded ? ', 크롬이 닫음' : ''})`);
  if (navigator.onLine && await pendingCount() && !(pickEngine() === 'claude' && !settings.apiKey)) await openMulti();
})();
// 한 번만: 12.16-1에서 정산 화면으로 채운 주소(address_src=settle)는 지움 — 주소는 접수 화면 것만 씀
(async () => {
  try {
    if (localStorage.getItem('mig_settle_addr') !== '1') {
      for (const r of await allRecords()) {
        if (r.address_src !== 'settle') continue;
        delete r.address; delete r.address_src; r.address_ok = false;
        await saveRecord(r);
      }
      localStorage.setItem('mig_settle_addr', '1');
    }
  } catch {}
  // (2026.12.21-2) 정산 확인일이 생기기 전에 정산 금액이 들어간 기록: 그 금액을 저장한 날을 정산 확인일로 한 번만 넣음.
  // 안 넣으면 다음 달 초에 같은 오더를 다시 찍었을 때 다음 달 실적으로 넘어감
  try {
    if (!localStorage.getItem('mig_settle_seen')) {
      const d2 = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
      for (const r of await allRecords()) {
        if (r.settle_seen || !isSettled(r) || !(r.updated_at || r.created_at)) continue;
        let d = d2(r.updated_at || r.created_at);
        if (r.visit_date && d < r.visit_date) d = r.visit_date;
        r.settle_seen = d;
        await saveRecord(r);
      }
      localStorage.setItem('mig_settle_seen', '1');
    }
  } catch {}
  // 예전 '처리결과' 칸 → 조치내역·비고로 옮김 (한 번)
  try { if (!localStorage.getItem('mig_remark')) { await migrateAll(); localStorage.setItem('mig_remark', '1'); } } catch {}
  refreshHome();
})();
navigator.storage?.persist?.(); // 브라우저가 저장 데이터를 임의로 지우지 않도록 요청
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // 예전 버전이 돌던 중에 새 버전이 깔리면 한 번만 새로고침해서 바로 새 화면으로
    // 사진을 다루는 중이면 그대로 둠 (하던 일이 사라짐. 다음에 열 때 새 화면이 됨)
    if (hadController && !reloaded && !$('#viewHome').hidden && $('#tray').hidden && $('#busy').hidden) { reloaded = true; location.reload(); }
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then(reg => reg.update())
    .catch(() => {});
}
setTimeout(autoBackup, 5000); // 시작 작업과 새 버전 새로고침이 끝난 뒤
document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(autoBackup, 3000); });
window.appStarted = APP_VERSION; // index.html이 시작에 실패했는지 봄
if (!MIXED) fresh.set(0); // 끝까지 켜진 뒤에만 지움 (먼저 지우면 시작하다 오류가 날 때 끝없이 다시 열림)
