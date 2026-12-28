// 사진을 찍은 날 (정산 실적월 판단용, 사용자 결정 2026.12.21: 촬영일자 기준)
//  1) 카메라 사진: EXIF 촬영 시각(DateTimeOriginal)
//  2) 캡처·EXIF 없는 사진: 파일 시각(lastModified)
//  3) 둘 다 이상하면(미래, 60일 넘게 지난 값): 지금
// 반환: date 'YYYY-MM-DD'(폰의 지역 시각 기준), t 찍은 시각

const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const today = () => ymd(globalThis.__today ? new Date(globalThis.__today + 'T12:00:00') : new Date());

// 'YYYY-MM-DD'에서 n일 뒤 (달력 그대로, 주말·공휴일은 따지지 않음)
export const addDay = (date, n) => { const d = new Date(date + 'T12:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
// 처리실적 화면(오늘 처리하고 아직 마감 전인 오더)의 정산일 = 처리한 날의 다음 날 (사용자 결정 2026.12.28)
// 자정을 넘겨 새벽 5시 전에 찍은 사진은 전날 처리한 것으로 봄
export const settleNext = shot => addDay(shot.src === 'now' ? shot.date : ymd(new Date(shot.t - 5 * 3600e3)), 1);

export async function exifTime(file) {
  try {
    const buf = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
    if (buf.getUint16(0) !== 0xFFD8) return null;
    let p = 2;
    while (p + 4 < buf.byteLength) {
      const marker = buf.getUint16(p), len = buf.getUint16(p + 2);
      if (marker === 0xFFE1 && buf.getUint32(p + 4) === 0x45786966) { // "Exif"
        const t = p + 10, le = buf.getUint16(t) === 0x4949;
        const u16 = o => buf.getUint16(t + o, le), u32 = o => buf.getUint32(t + o, le);
        const tags = ifd => { const n = u16(ifd), out = {}; for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; out[u16(e)] = e; } return out; };
        const ascii = e => { let s = ''; const off = u32(e + 8); for (let i = 0; i < 19; i++) s += String.fromCharCode(buf.getUint8(t + off + i)); return s; };
        const ifd0 = tags(u32(4));
        let s = null;
        if (ifd0[0x8769]) { const ex = tags(u32(ifd0[0x8769] + 8)); if (ex[0x9003]) s = ascii(ex[0x9003]); }
        if (!s && ifd0[0x0132]) s = ascii(ifd0[0x0132]);
        const m = s && s.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2})(?::(\d{2}))?/);
        return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) : null;
      }
      if ((marker & 0xFF00) !== 0xFF00) break;
      p += 2 + len;
    }
  } catch { /* EXIF를 못 읽으면 다음 방법 */ }
  return null;
}

export async function shotDate(file) {
  const now = globalThis.__today ? new Date(globalThis.__today + 'T23:59:00') : new Date();
  const ok = d => d && !isNaN(d) && d <= new Date(now.getTime() + 3600e3) && d >= new Date(now.getTime() - 60 * 86400e3);
  const ex = await exifTime(file);
  if (ok(ex)) return { date: ymd(ex), t: +ex, src: 'exif' };
  const lm = file.lastModified ? new Date(file.lastModified) : null;
  if (ok(lm)) return { date: ymd(lm), t: +lm, src: 'file' };
  return { date: ymd(now), t: +now, src: 'now' };
}
