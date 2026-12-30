// 화면 펴기: 사진 속 업무폰 화면(밝은 사각형)의 네 모서리를 찾아 반듯한 직사각형으로 펴서 흑백 캔버스로 돌려줌.
// 기울기·원근·거리 차이를 읽기 전에 없애서, 뒤의 OCR 규칙이 늘 같은 모양의 화면을 받게 하는 게 목적.
// 못 찾거나 모양이 이상하면 null → 기존 방식으로 읽음.
// 순수 계산 함수들은 export 해서 Node 시험에서도 씀.

const PW = 360;          // 모서리 찾기용 축소 폭
const OUT_W = 1300;      // 펴낸 화면 폭 (기존 1차 읽기에서 화면 폭이 1000~1250px였음)

export function otsu(g) {
  const h = new Float64Array(256);
  for (let i = 0; i < g.length; i++) h[g[i]]++;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * h[i];
  let wB = 0, sumB = 0, best = 0, T = 127;
  for (let t = 0; t < 256; t++) {
    wB += h[t]; if (!wB) continue;
    const wF = g.length - wB; if (!wF) break;
    sumB += t * h[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF, v = wB * wF * (mB - mF) ** 2;
    if (v > best) { best = v; T = t; }
  }
  return T;
}

// 정사각 창 최대/최소 필터 (가로·세로 따로)
function morph(m, w, h, r, isMax) {
  const tmp = new Uint8Array(m.length), out = new Uint8Array(m.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = isMax ? 0 : 1;
    for (let k = -r; k <= r; k++) { const xx = x + k; const b = xx < 0 || xx >= w ? (isMax ? 0 : 1) : m[y * w + xx]; v = isMax ? (v | b) : (v & b); }
    tmp[y * w + x] = v;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let v = isMax ? 0 : 1;
    for (let k = -r; k <= r; k++) { const yy = y + k; const b = yy < 0 || yy >= h ? (isMax ? 0 : 1) : tmp[yy * w + x]; v = isMax ? (v | b) : (v & b); }
    out[y * w + x] = v;
  }
  return out;
}

// 가장 큰 덩어리만 남기고 안쪽 구멍(글자)은 채움
function largestFilled(m, w, h) {
  const lab = new Int32Array(m.length); let best = 0, bestN = 0, id = 0;
  const st = [];
  for (let i = 0; i < m.length; i++) {
    if (!m[i] || lab[i]) continue;
    id++; let n = 0; st.push(i); lab[i] = id;
    while (st.length) {
      const p = st.pop(); n++; const x = p % w, y = (p - x) / w;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1])
        if (q >= 0 && m[q] && !lab[q]) { lab[q] = id; st.push(q); }
    }
    if (n > bestN) { bestN = n; best = id; }
  }
  if (!best) return null;
  // 바깥 배경을 테두리에서부터 채워 보고, 닿지 않는 곳은 화면 안쪽으로 봄
  const outside = new Uint8Array(m.length);
  for (let x = 0; x < w; x++) for (const y of [0, h - 1]) { const p = y * w + x; if (lab[p] !== best && !outside[p]) { outside[p] = 1; st.push(p); } }
  for (let y = 0; y < h; y++) for (const x of [0, w - 1]) { const p = y * w + x; if (lab[p] !== best && !outside[p]) { outside[p] = 1; st.push(p); } }
  while (st.length) {
    const p = st.pop(); const x = p % w, y = (p - x) / w;
    for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1])
      if (q >= 0 && lab[q] !== best && !outside[q]) { outside[q] = 1; st.push(q); }
  }
  const comp = new Uint8Array(m.length);
  for (let i = 0; i < m.length; i++) comp[i] = outside[i] ? 0 : 1;
  return comp;
}

// 고정 시드 난수 (같은 사진이면 늘 같은 결과)
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

// 점들에 직선 맞추기(주성분 방향). 반환: [중심점, 방향 단위벡터]
function lineFit(Q) {
  let cx = 0, cy = 0; for (const [x, y] of Q) { cx += x; cy += y; } cx /= Q.length; cy /= Q.length;
  let sxx = 0, sxy = 0, syy = 0; for (const [x, y] of Q) { const dx = x - cx, dy = y - cy; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
  const th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  return [[cx, cy], [Math.cos(th), Math.sin(th)]];
}

function intersect([p, u], [q, v]) {
  const det = u[0] * -v[1] - -v[0] * u[1];
  if (Math.abs(det) < 1e-6) return null;
  const bx = q[0] - p[0], by = q[1] - p[1];
  const t = (bx * -v[1] - -v[0] * by) / det;
  return [p[0] + t * u[0], p[1] + t * u[1]];
}

// 축소 흑백 배열(g, w×h)에서 화면 네 모서리 [tl,tr,br,bl] (축소 좌표). 못 찾으면 null
// 밝기 기준과 조각 나누는 세기를 바꿔 가며 후보를 여러 개 만들고, 가장 그럴듯한 것을 고름.
// (2026.12.17-2: 한 가지 기준만 쓰면 뒤의 노트북과 붙거나, 남색 표 머리줄에서 화면이 끝난 것으로 봐서 비스듬히 잘렸음)
export function findQuad(g, w, h) {
  const T0 = otsu(g);
  let best = null;
  for (const dT of [0, 20, 40, -20]) for (const open of [1, 3]) {
    const T = Math.max(40, Math.min(230, T0 + dT));
    let m = new Uint8Array(g.length); for (let i = 0; i < g.length; i++) m[i] = g[i] > T ? 1 : 0;
    m = morph(morph(m, w, h, 3, true), w, h, 3, false);       // 닫기: 글자 구멍 메우기
    m = morph(morph(m, w, h, open, false), w, h, open, true); // 열기: 잔점 지우기 / 노트북과 이어진 가는 다리 끊기
    for (const comp of bigComponents(m, w, h)) {
      const c = quadOf(comp, g, w, h);
      if (c && (!best || c.score > best.score)) best = c;
    }
  }
  return best && best.q;
}

// 사진의 4% 이상을 차지하는 밝은 덩어리들 (안쪽 구멍은 채움), 큰 것부터 3개
function bigComponents(m, w, h) {
  const out = [], rest = Uint8Array.from(m);
  for (let k = 0; k < 3; k++) {
    const c = largestFilled(rest, w, h);
    if (!c) break;
    let area = 0; for (const v of c) area += v;
    if (area / c.length < 0.04) break;
    out.push(c);
    for (let i = 0; i < rest.length; i++) if (c[i]) rest[i] = 0;
  }
  return out;
}

// 덩어리 하나 → 네 모서리와 점수. 화면 좌우의 긴 테두리를 먼저 믿고, 위·아래는 거기에 맞춤
function quadOf(comp, g, w, h) {
  const er = morph(comp, w, h, 1, false);
  const P = []; let tl, tr, br, bl, smin = 1e9, smax = -1e9, dmin = 1e9, dmax = -1e9;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (!comp[i]) continue;
    const s = x + y, d = x - y;
    if (s < smin) { smin = s; tl = [x, y]; } if (s > smax) { smax = s; br = [x, y]; }
    if (d > dmax) { dmax = d; tr = [x, y]; } if (d < dmin) { dmin = d; bl = [x, y]; }
    if (!er[i]) P.push([x, y]);
  }
  if (!tl) return null;
  const diag = Math.hypot(w, h), rand = rng(1);
  // 반환: [점, 방향, 그 변에서 직선 위에 놓인 길이 비율]
  const fit = (a, b) => {
    const vx = b[0] - a[0], vy = b[1] - a[1], L = Math.hypot(vx, vy) || 1, ux = vx / L, uy = vy / L;
    let Q = P.filter(([x, y]) => { const t = (x - a[0]) * ux + (y - a[1]) * uy, dd = Math.abs(-(x - a[0]) * uy + (y - a[1]) * ux);
      return t > 0.1 * L && t < 0.9 * L && dd < 0.06 * diag; });
    if (Q.length < 10) return [a, [ux, uy], 0];
    // 손가락·반사로 튀어나온 경계는 버리고 가장 많은 점이 놓인 직선
    let bestL = null, bestN = 0;
    for (let k = 0; k < 150; k++) {
      const A = Q[Math.floor(rand() * Q.length)], B = Q[Math.floor(rand() * Q.length)];
      const dx = B[0] - A[0], dy = B[1] - A[1], n = Math.hypot(dx, dy);
      if (n < 0.2 * L) continue;
      const nx = -dy / n, ny = dx / n; let c = 0;
      for (const [x, y] of Q) if (Math.abs((x - A[0]) * nx + (y - A[1]) * ny) < 1.5) c++;
      if (c > bestN) { bestN = c; bestL = [A, nx, ny]; }
    }
    if (bestL && bestN >= 10) { const [A, nx, ny] = bestL; Q = Q.filter(([x, y]) => Math.abs((x - A[0]) * nx + (y - A[1]) * ny) < 1.5); }
    const [c, u] = lineFit(Q);
    const on = new Set(Q.map(([x, y]) => Math.round((x - a[0]) * ux + (y - a[1]) * uy)));
    return [c, u, Math.min(1, on.size / (0.8 * L))];
  };
  const down = l => (l[1][1] < 0 ? [l[0], [-l[1][0], -l[1][1]], l[2]] : l);
  const right0 = l => (l[1][0] < 0 ? [l[0], [-l[1][0], -l[1][1]], l[2]] : l);
  const left = down(fit(bl, tl)), right = down(fit(tr, br));
  let top = right0(fit(tl, tr)), bot = right0(fit(br, bl));
  // 화면의 세로축(좌우 테두리의 가운데 방향)과 그에 수직인 가로 방향
  let ax = left[1][0] + right[1][0], ay = left[1][1] + right[1][1]; const an = Math.hypot(ax, ay) || 1; ax /= an; ay /= an;
  const hx = ay, hy = -ax;
  const tilt = l => Math.abs(Math.asin(Math.max(-1, Math.min(1, l[1][0] * hy - l[1][1] * hx)))) * 180 / Math.PI;
  // 위·아래 변이 가로 방향에서 2.5도 넘게 틀어졌으면(표 머리줄·손가락·그림자에 걸린 것) 수직 방향으로 다시 놓음.
  // 위치는 덩어리의 맨 끝까지 — 내용이 잘리는 것보다 여백이 들어가는 게 나음
  let lo = 1e9, hi = -1e9, pl, ph2;
  for (const [x, y] of P) { const t = x * ax + y * ay; if (t < lo) { lo = t; pl = [x, y]; } if (t > hi) { hi = t; ph2 = [x, y]; } }
  if (tilt(top) > 2.5) top = [pl, [hx, hy], 0];
  if (tilt(bot) > 2.5) bot = [ph2, [hx, hy], 0];
  // 표 머리줄(남색 띠)에서 끊겼을 수 있음 → 좌우 테두리 사이를 아래·위로 더 따라가며 밝은 줄이 이어지면 넓힘
  const extend = (line, dir) => {
    let [p] = line, gap = 0, last = 0;
    // 아래쪽은 두 줄짜리 머리줄까지 건너뜀. 위쪽은 폰 테두리 너머 밝은 책상·키보드로 넘어가지 않게 좁게
    const gapMax = dir > 0 ? h * 0.06 : h * 0.012;
    for (let s = 1; s < h; s++) {
      const at = [p[0] + dir * s * ax, p[1] + dir * s * ay];
      const A = intersect(left, [at, line[1]]), B = intersect(right, [at, line[1]]);
      if (!A || !B) break;
      let n = 0, inside = 0, lum = 0;
      for (let k = 1; k < 20; k++) {
        const x = Math.round(A[0] + (B[0] - A[0]) * k / 20), y = Math.round(A[1] + (B[1] - A[1]) * k / 20);
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        inside++; lum += g[y * w + x]; if (g[y * w + x] > extendT) n++;
      }
      if (inside < 10) { last = s - 1; break; } // 사진 끝까지 화면임
      if (lum / inside < extendT * 0.3) break; // 거의 검은 줄 = 폰 테두리 → 화면 끝
      if (n / inside > 0.5) { last = s; gap = 0; } else if (++gap > gapMax) break;
    }
    return last ? [[p[0] + dir * last * ax, p[1] + dir * last * ay], line[1], line[2]] : line;
  };
  let sum = 0, cnt = 0; for (let i = 0; i < g.length; i += 3) if (comp[i]) { sum += g[i]; cnt++; }
  const extendT = (sum / cnt) * 0.62; // 화면 평균 밝기의 62%보다 밝으면 화면 (검은 테두리·나무 책상은 훨씬 어두움)
  bot = extend(bot, 1); top = extend(top, -1);
  const q = [intersect(left, top), intersect(top, right), intersect(right, bot), intersect(bot, left)];
  if (q.some(p => !p) || !quadOk(q, w, h)) return null;
  // 점수: 좌우 테두리가 곧게 이어진 정도 + 사각형 안이 덩어리로 채워진 정도 + 사진 가운데 있는 정도
  const cx = (q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4 / w;
  let inQ = 0, fill = 0;
  const side = (a, b, x, y) => (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
  let out = 0, tot = 0;
  for (let y = 0; y < h; y += 2) for (let x = 0; x < w; x += 2) {
    const c = comp[y * w + x], ins = side(q[0], q[1], x, y) >= 0 && side(q[1], q[2], x, y) >= 0 && side(q[2], q[3], x, y) >= 0 && side(q[3], q[0], x, y) >= 0;
    if (ins) { inQ++; if (c) fill++; }
    if (c) { tot++; if (!ins) out++; }
  }
  const par = Math.abs(Math.asin(Math.max(-1, Math.min(1, left[1][0] * right[1][1] - left[1][1] * right[1][0])))) * 180 / Math.PI;
  const score = left[2] + right[2] + (inQ ? fill / inQ : 0) - 2 * (tot ? out / tot : 1) - Math.abs(cx - 0.5) - par * 0.05 + inQ * 4 / (w * h) * 0.5;
  return { q, score };
}

export function quadOk(q, W, H) {
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const [tl, tr, br, bl] = q;
  const ww = (dist(tl, tr) + dist(bl, br)) / 2, hh = (dist(tl, bl) + dist(tr, br)) / 2;
  if (!(ww / hh > 0.35 && ww / hh < 0.8)) return false;           // 세로로 긴 폰 화면 비율
  for (let i = 0; i < 4; i++) {
    const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4];
    const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
    const ang = Math.acos(Math.max(-1, Math.min(1, (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2))))) * 180 / Math.PI;
    if (ang < 65 || ang > 115) return false;
  }
  // 화면 끝이 사진 밖으로 조금 나간 경우(가까이 찍음)도 받아 줌. 밖은 흰색으로 채워짐
  return q.every(([x, y]) => x > -0.15 * W && x < 1.15 * W && y > -0.15 * H && y < 1.15 * H);
}

// 출력 좌표 → 입력 좌표 변환행렬 (8원 연립방정식)
export function homography(dst, src) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = dst[i], [u, v] = src[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  for (let c = 0; c < 8; c++) {
    let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < 8; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; }
  }
  return b.map((v, i) => v / A[i][i]);
}

// 폰 화면 캡처(스크린샷)인지: 폰처럼 길쭉하고 좌우 끝이 바로 밝은 화면. 이미 반듯하므로 펴지 않음(펴면 오히려 잘림)
export function isCapture(g, w, h) {
  if (w / h > 0.55) return false; // 카메라 사진은 3:4(0.75)나 9:16(0.5625)
  const bright = x => { let n = 0; for (let y = 0; y < h; y++) if (g[y * w + x] > 120) n++; return n / h; };
  return [1, 4, w - 5, w - 2].every(x => bright(x) > 0.6);
}

// 사진에서 업무폰 화면 네 모서리 (원본 픽셀 좌표, 좌우는 조금 넉넉히). 못 찾으면 null
export function screenQuad(bmp) {
  const ph = Math.max(1, Math.round(bmp.height * PW / bmp.width));
  const sc = document.createElement('canvas'); sc.width = PW; sc.height = ph;
  const sctx = sc.getContext('2d', { willReadFrequently: true });
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(bmp, 0, 0, PW, ph);
  const sd = sctx.getImageData(0, 0, PW, ph).data, g = new Uint8Array(PW * ph);
  for (let i = 0; i < g.length; i++) g[i] = Math.round(0.299 * sd[i * 4] + 0.587 * sd[i * 4 + 1] + 0.114 * sd[i * 4 + 2]);
  if (isCapture(g, PW, ph)) return null;
  const q = findQuad(g, PW, ph);
  if (!q) return null;
  const fullWidth = q.every(([x]) => x > PW * 0.01 && x < PW * 0.99);
  // 덩어리 경계는 실제 화면보다 1~2점 안쪽에 잡힘 → 오른쪽 끝 금액("₩33,000"의 끝 0)이 잘리지 않게 폭의 1%만큼 넓힘
  const grow = (a, b, f) => [a[0] + (a[0] - b[0]) * f, a[1] + (a[1] - b[1]) * f];
  const [tl, tr, br, bl] = q, f = 0.01;
  const k = bmp.width / PW;
  return { quad: [grow(tl, tr, f), grow(tr, tl, f), grow(br, bl, f), grow(bl, br, f)].map(([x, y]) => [(x + 0.5) * k, (y + 0.5) * k]), fullWidth };
}

const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// 브라우저: 비트맵 → 펴낸 캔버스 또는 null
// width: 펼 폭, color: 색 유지(Claude 인식용), fit: 화면 크기(원본 px)를 받아 결과 크기를 정하는 함수
export function rectifyScreen(bmp, { width = OUT_W, color = false, fit = null } = {}) {
  const found = screenQuad(bmp);
  if (!found) return null;
  const { fullWidth } = found; let { quad } = found;
  // Claude에 보낼 사진은 위아래를 조금 넉넉히: 어두운 머리 부분이나 금 때문에 화면 끝이 안쪽에 잡혀 접번 줄이 잘리는 것을 막음
  if (color) quad = [[0, 3], [1, 2], [2, 1], [3, 0]].map(([i, j]) => found.quad[i].map((v, a) => v + (v - found.quad[j][a]) * 0.02));
  const w = (dist2(quad[0], quad[1]) + dist2(quad[3], quad[2])) / 2, h = (dist2(quad[0], quad[3]) + dist2(quad[1], quad[2])) / 2;
  let OW = width, OH = Math.round(OW * h / w);
  if (fit) ({ w: OW, h: OH } = fit(w, h));

  // 원본에서 화면 부분만 가져옴. 결과보다 원본이 훨씬 크면 먼저 줄여서 글자가 깨지지(앨리어싱) 않게 함
  const xs = quad.map(p => p[0]), ys = quad.map(p => p[1]);
  const bx = Math.max(0, Math.floor(Math.min(...xs)) - 2), by = Math.max(0, Math.floor(Math.min(...ys)) - 2);
  const bw = Math.min(bmp.width, Math.ceil(Math.max(...xs)) + 2) - bx, bh = Math.min(bmp.height, Math.ceil(Math.max(...ys)) + 2) - by;
  const k = Math.min(1, OW * 1.25 / w);
  const SW = Math.round(bw * k), SH = Math.round(bh * k);
  const fc = document.createElement('canvas'); fc.width = SW; fc.height = SH;
  const fctx = fc.getContext('2d', { willReadFrequently: true });
  fctx.imageSmoothingQuality = 'high';
  fctx.drawImage(bmp, bx, by, bw, bh, 0, 0, SW, SH);
  const S = fctx.getImageData(0, 0, SW, SH).data;
  const Q = quad.map(([x, y]) => [(x - bx) * SW / bw, (y - by) * SH / bh]);
  const H = homography([[0, 0], [OW, 0], [OW, OH], [0, OH]], Q);

  const out = document.createElement('canvas'); out.width = OW; out.height = OH;
  const octx = out.getContext('2d', { willReadFrequently: true });
  const img = octx.createImageData(OW, OH), od = img.data, row = SW * 4, green = new Uint16Array(OH), g0 = OW * 0.48, g1 = OW * 0.66, navy = new Uint16Array(OH);
  for (let y = 0, o = 0; y < OH; y++) for (let x = 0; x < OW; x++, o += 4) {
    const z = H[6] * x + H[7] * y + 1, X = (H[0] * x + H[1] * y + H[2]) / z, Y = (H[3] * x + H[4] * y + H[5]) / z;
    od[o + 3] = 255;
    if (!(X >= 0 && Y >= 0 && X < SW - 1 && Y < SH - 1)) { od[o] = od[o + 1] = od[o + 2] = 255; continue; }
    const x0 = X | 0, y0 = Y | 0, fx = X - x0, fy = Y - y0, i = y0 * row + x0 * 4;
    const a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, d = fx * fy;
    const R = S[i] * a + S[i + 4] * b + S[i + row] * c + S[i + row + 4] * d;
    const Gr = S[i + 1] * a + S[i + 5] * b + S[i + row + 1] * c + S[i + row + 5] * d;
    const B = S[i + 2] * a + S[i + 6] * b + S[i + row + 2] * c + S[i + row + 6] * d;
    if (color) { od[o] = R; od[o + 1] = Gr; od[o + 2] = B; }
    else {
      od[o] = od[o + 1] = od[o + 2] = 0.299 * R + 0.587 * Gr + 0.114 * B;
      if (x > g0 && x < g1 && B > 50 && B > R * 1.5 && B > Gr * 1.2) navy[y]++;
      if (x > g0 && x < g1 && Gr > 70 && Gr > R * 1.1 && Gr > B * 1.6) green[y]++;
    }
  }
  octx.putImageData(img, 0, 0);
  // 폰 화면 좌우 테두리가 모두 사진 안에 보였는지 (그래야 화면 안 가로 위치 비율을 믿을 수 있음)
  out.fullWidth = fullWidth;
  out.navy = navy.filter(n => n > (g1 - g0) * 0.6).length > OW * 0.015; // 정산 표의 남색 머리줄처럼 넓게 남색인 줄이 있는지
  out.green = green; // 줄마다 가운데의 초록 점 수 (접수 화면의 '통화 연결' 단추 자리)
  return out;
}
