// 이번 달 Claude 사용 금액 (이 폰에서 부른 것만, 응답에 적혀 오는 토큰 수로 셈)
const KEY = 'claudeUse';
// 달러, 100만 토큰당 [입력, 출력] (공식 가격표, 2026.12.27 확인)
const PRICE = [[/haiku/, 0.1, 0.5], [/opus/, 4, 20], [/./, 2, 10]];
// 1달러 = 1,500원: 환율(12월 말 1,335원)에 부가세 10%를 더하고 조금 넉넉히 올린 어림값
const WON = 1500;
const month = () => { const d = new Date(globalThis.__today || Date.now()); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { return {}; } };

// 한 번 부른 값. 시간 초과로 끊은 것은 토큰 수를 못 받지만 요금은 나갈 수 있어 보통 한 장 값(입력 1만2천, 출력 2천)으로 셈
export const LOST = { input_tokens: 12000, output_tokens: 2000 };
export function addUse(model, u, shot) {
  const [, pin, pout] = PRICE.find(p => p[0].test(model || ''));
  const usd = ((u.input_tokens || 0) * pin + (u.output_tokens || 0) * pout) / 1e6;
  if (!(usd > 0)) return;
  const all = load(), m = month(), c = all[m] || { n: 0, usd: 0 };
  if (!shot.counted) { shot.counted = true; c.n++; } // 한 장을 두 번 불러도 한 장
  c.usd += usd; all[m] = c;
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* 공간이 모자라도 인식은 그대로 */ }
}
export function useNow() {
  const c = load()[month()] || { n: 0, usd: 0 };
  return { n: c.n, won: Math.ceil(c.usd * WON / 10) * 10 };
}
