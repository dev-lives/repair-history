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
export function findQuad(g, w, h) {
  const T = otsu(g);
  let m = new Uint8Array(g.length); for (let i = 0; i < g.length; i++) m[i] = g[i] > T ? 1 : 0;
  m = morph(morph(m, w, h, 3, true), w, h, 3, false);   // 닫기: 글자 구멍 메우기
  m = morph(morph(m, w, h, 1, false), w, h, 1, true);   // 열기: 잔점 지우기
  const comp = largestFilled(m, w, h);
  if (!comp) return null;
  let area = 0; for (const v of comp) area += v;
  if (area / comp.length < 0.04) return null;
  const er = morph(comp, w, h, 1, false);
  const P = []; let tl, tr, br, bl, smin = 1e9, smax = -1e9, dmin = 1e9, dmax = -1e9;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x; if (!comp[i]) continue;
    const s = x + y, d = x - y;
    if (s < smin) { smin = s; tl = [x, y]; } if (s > smax) { smax = s; br = [x, y]; }
    if (d > dmax) { dmax = d; tr = [x, y]; } if (d < dmin) { dmin = d; bl = [x, y]; }
    if (!er[i]) P.push([x, y]);
  }
  const diag = Math.hypot(w, h), rand = rng(1);
  const fit = (a, b) => {
    const vx = b[0] - a[0], vy = b[1] - a[1], L = Math.hypot(vx, vy) || 1, ux = vx / L, uy = vy / L;
    let Q = P.filter(([x, y]) => { const t = (x - a[0]) * ux + (y - a[1]) * uy, dd = Math.abs(-(x - a[0]) * uy + (y - a[1]) * ux);
      return t > 0.1 * L && t < 0.9 * L && dd < 0.06 * diag; });
    if (Q.length < 10) return [a, [ux, uy]];
    // 손가락·반사로 튀어나온 경계는 버리고 가장 많은 점이 놓인 직선
    let best = null, bestN = 0;
    for (let k = 0; k < 150; k++) {
      const A = Q[Math.floor(rand() * Q.length)], B = Q[Math.floor(rand() * Q.length)];
      const dx = B[0] - A[0], dy = B[1] - A[1], n = Math.hypot(dx, dy);
      if (n < 0.2 * L) continue;
      const nx = -dy / n, ny = dx / n; let c = 0;
      for (const [x, y] of Q) if (Math.abs((x - A[0]) * nx + (y - A[1]) * ny) < 1.5) c++;
      if (c > bestN) { bestN = c; best = [A, nx, ny]; }
    }
    if (best && bestN >= 10) { const [A, nx, ny] = best; Q = Q.filter(([x, y]) => Math.abs((x - A[0]) * nx + (y - A[1]) * ny) < 1.5); }
    return lineFit(Q);
  };
  const top = fit(tl, tr), right = fit(tr, br), bot = fit(br, bl), left = fit(bl, tl);
  const q = [intersect(left, top), intersect(top, right), intersect(right, bot), intersect(bot, left)];
  if (q.some(p => !p)) return null;
  return quadOk(q, w, h) ? q : null;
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

// 브라우저: 비트맵 → 펴낸 흑백 캔버스(폭 1300) 또는 null
export function rectifyScreen(bmp) {
  const ph = Math.max(1, Math.round(bmp.height * PW / bmp.width));
  const sc = document.createElement('canvas'); sc.width = PW; sc.height = ph;
  const sctx = sc.getContext('2d', { willReadFrequently: true });
  sctx.drawImage(bmp, 0, 0, PW, ph);
  const sd = sctx.getImageData(0, 0, PW, ph).data, g = new Uint8Array(PW * ph);
  for (let i = 0; i < g.length; i++) g[i] = Math.round(0.299 * sd[i * 4] + 0.587 * sd[i * 4 + 1] + 0.114 * sd[i * 4 + 2]);
  const q = findQuad(g, PW, ph);
  if (!q) return null;

  // 원본(긴 변 최대 3200px)에서 픽셀을 가져와 폄
  const k0 = Math.min(1, 3200 / Math.max(bmp.width, bmp.height));
  const SW = Math.round(bmp.width * k0), SH = Math.round(bmp.height * k0);
  const fc = document.createElement('canvas'); fc.width = SW; fc.height = SH;
  const fctx = fc.getContext('2d', { willReadFrequently: true });
  fctx.drawImage(bmp, 0, 0, SW, SH);
  const fd = fctx.getImageData(0, 0, SW, SH).data, G = new Float32Array(SW * SH);
  for (let i = 0; i < G.length; i++) G[i] = 0.299 * fd[i * 4] + 0.587 * fd[i * 4 + 1] + 0.114 * fd[i * 4 + 2];

  const ks = SW / PW, Q = q.map(([x, y]) => [x * ks, y * ks]);
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const w = (d(Q[0], Q[1]) + d(Q[3], Q[2])) / 2, h = (d(Q[0], Q[3]) + d(Q[1], Q[2])) / 2;
  const OW = OUT_W, OH = Math.round(OW * h / w);
  const H = homography([[0, 0], [OW, 0], [OW, OH], [0, OH]], Q);
  const out = document.createElement('canvas'); out.width = OW; out.height = OH;
  const octx = out.getContext('2d', { willReadFrequently: true });
  const img = octx.createImageData(OW, OH), od = img.data;
  for (let y = 0; y < OH; y++) for (let x = 0; x < OW; x++) {
    const z = H[6] * x + H[7] * y + 1, X = (H[0] * x + H[1] * y + H[2]) / z, Y = (H[3] * x + H[4] * y + H[5]) / z;
    let v = 255;
    if (X >= 0 && Y >= 0 && X < SW - 1 && Y < SH - 1) {
      const x0 = X | 0, y0 = Y | 0, fx = X - x0, fy = Y - y0, i = y0 * SW + x0;
      v = (G[i] * (1 - fx) + G[i + 1] * fx) * (1 - fy) + (G[i + SW] * (1 - fx) + G[i + SW + 1] * fx) * fy;
    }
    const o = (y * OW + x) * 4; od[o] = od[o + 1] = od[o + 2] = v; od[o + 3] = 255;
  }
  octx.putImageData(img, 0, 0);
  // 폰 화면 좌우 테두리가 모두 사진 안에 보였는지 (그래야 화면 안 가로 위치 비율을 믿을 수 있음)
  out.fullWidth = q.every(([x]) => x > PW * 0.01 && x < PW * 0.99);
  return out;
}
