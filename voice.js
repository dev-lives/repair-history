// 음성 메모: 크롬 Web Speech API (한국어). 말한 내용을 메모 칸 끝에 이어붙임.
// 지원 안 되는 브라우저에서는 버튼을 숨김.
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
export const voiceSupported = !!SR;

let active = null; // 듣는 중인 { rec, button, textarea, onEdit }. 동시에 하나만

// 듣기를 바로 끝냄. 늦게 오는 결과가 다른 오더의 메모 칸에 쓰이지 않게 연결부터 끊음. 이미 칸에 적힌 글은 그대로 둠
export function stopVoice() {
  if (!active) return;
  const { rec } = active;
  rec.onresult = rec.onerror = rec.onend = null;
  finish();
  rec.abort();
}

function finish() {
  const { button, textarea, onEdit } = active;
  active = null;
  textarea.removeEventListener('input', onEdit);
  button.classList.remove('listening');
  button.textContent = '🎤 말로 입력';
}

export function attachVoice(button, textarea, onText) {
  if (!SR) { button.hidden = true; return; }
  button.hidden = false;
  button.onclick = () => {
    if (active) { active.rec.stop(); return; } // 듣는 중에 다시 누르면 멈춤
    start(button, textarea, onText);
  };
}

// 앞에서부터 같은 글자 수. 중간에 달라지면 그 낱말의 처음까지만 (고쳐 들린 낱말은 다시 적음)
function samePrefix(a, b) {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  if (n < a.length && n < b.length) while (n > 0 && !/\s/.test(a[n - 1])) n--;
  return n;
}

function start(button, textarea, onText) {
  const rec = new SR();
  rec.lang = 'ko-KR';
  rec.interimResults = true;   // 말하는 중에도 글자가 보이게
  rec.continuous = true;       // 잠깐 쉬어도 계속 듣기 (버튼 다시 누르거나 침묵이 길면 종료)
  rec.maxAlternatives = 1;

  let base = textarea.value.trim();
  let finalText = '';
  let hearing = ''; // 아직 확정 안 된 말
  let kept = '';    // 그중 손으로 고칠 때 이미 칸에 있던 글 (다시 붙이지 않음)

  const render = interim => {
    const spoken = (finalText + interim).trim();
    const next = base + (base && spoken && !/\s$/.test(base) ? ' ' : '') + spoken;
    if (textarea.value !== next) textarea.value = next;
    onText?.(); // 듣는 중에도 바로 알림 (상세 화면의 저장 버튼)
  };
  // 듣는 중에 손으로 고치면 칸에 보이는 글을 그대로 두고, 그 뒤에 한 말만 이어붙임
  const onEdit = () => { base = textarea.value; finalText = ''; kept = hearing; };

  rec.onresult = e => {
    let interim = '', had = kept;
    hearing = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const heard = e.results[i][0].transcript, n = samePrefix(had, heard);
      had = n === had.length || n === heard.length ? had.slice(n) : '';
      if (e.results[i].isFinal) { finalText += heard.slice(n) + ' '; kept = had; }
      else { interim += heard.slice(n); hearing += heard; }
    }
    render(interim);
  };
  rec.onerror = e => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      alert('마이크 권한을 허용해 주세요. (주소창 왼쪽 자물쇠 → 권한)');
    }
  };
  rec.onend = () => {
    render('');
    finish();
  };

  active = { rec, button, textarea, onEdit };
  textarea.addEventListener('input', onEdit);
  button.classList.add('listening');
  button.textContent = '■ 듣는 중… (누르면 끝)';
  rec.start();
}
