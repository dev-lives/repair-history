// 음성 메모: 크롬 Web Speech API (한국어). 말한 내용을 메모 칸 끝에 이어붙임.
// 지원 안 되는 브라우저에서는 버튼을 숨김.
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
export const voiceSupported = !!SR;

let active = null; // 듣는 중인 { rec, button }. 동시에 하나만

// 듣기를 바로 끝냄. 늦게 오는 결과가 다른 오더의 메모 칸에 쓰이지 않게 연결부터 끊음. 이미 칸에 적힌 글은 그대로 둠
export function stopVoice() {
  if (!active) return;
  const { rec, button } = active;
  rec.onresult = rec.onerror = rec.onend = null;
  finish(button);
  rec.abort();
}

function finish(button) {
  active = null;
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

function start(button, textarea, onText) {
  const rec = new SR();
  rec.lang = 'ko-KR';
  rec.interimResults = true;   // 말하는 중에도 글자가 보이게
  rec.continuous = true;       // 잠깐 쉬어도 계속 듣기 (버튼 다시 누르거나 침묵이 길면 종료)
  rec.maxAlternatives = 1;

  const base = textarea.value.trim();
  let finalText = '';

  const render = interim => {
    const spoken = (finalText + interim).trim();
    textarea.value = [base, spoken].filter(Boolean).join(base && spoken ? ' ' : '');
    onText?.(); // 듣는 중에도 바로 알림 (상세 화면의 저장 버튼)
  };

  rec.onresult = e => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript;
      if (e.results[i].isFinal) finalText += t + ' ';
      else interim += t;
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
    finish(button);
  };

  active = { rec, button };
  button.classList.add('listening');
  button.textContent = '■ 듣는 중… (누르면 끝)';
  rec.start();
}
