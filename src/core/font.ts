/** 單線刻字用的筆畫字型：大寫高 6、小寫高 4。每個字是數條折線，座標寫成「xy」，y 的 a、b 是基線下 1、2 格。 */
const G: Record<string, string> = {
  A: '00 26 40|12 32', B: '00 06 36 45 44 33 03|33 42 41 30 00', C: '45 36 16 05 01 10 30 41',
  D: '00 06 36 45 41 30 00', E: '40 00 06 46|03 33', F: '00 06 46|03 33', G: '45 36 16 05 01 10 30 41 43 23',
  H: '00 06|40 46|03 43', I: '10 30|20 26|16 36', J: '01 10 20 31 36|16 46', K: '00 06|46 02|13 40', L: '06 00 40',
  M: '00 06 23 46 40', N: '00 06 40 46', O: '10 01 05 16 36 45 41 30 10', P: '00 06 36 45 44 33 03',
  Q: '10 01 05 16 36 45 41 30 10|22 40', R: '00 06 36 45 44 33 03|23 40', S: '01 10 30 41 42 33 13 04 05 16 36 45',
  T: '20 26|06 46', U: '06 01 10 30 41 46', V: '06 20 46', W: '06 10 23 30 46', X: '00 46|06 40', Y: '06 23 46|23 20',
  Z: '06 46 00 40',
  a: '43 34 14 03 01 10 30 41|44 40', b: '06 00|03 14 34 43 41 30 10 01', c: '43 34 14 03 01 10 30 41',
  d: '46 40|43 34 14 03 01 10 30 41', e: '02 42 43 34 14 03 01 10 30 41', f: '36 26 15 10|04 24',
  g: '43 34 14 03 01 10 30 41|44 4a 3b 1b 0a', h: '06 00|03 14 34 43 40', i: '04 00|06 06', j: '14 1a 0b|16 16',
  k: '06 00|34 01|12 30', l: '06 00', m: '04 00|03 14 24 33 30|33 44 54 63 60', n: '04 00|03 14 34 43 40',
  o: '10 01 03 14 34 43 41 30 10', p: '04 0b|03 14 34 43 41 30 10 01', q: '44 4b|43 34 14 03 01 10 30 41',
  r: '04 00|03 14 24', s: '43 34 14 03 12 32 41 30 10 01', t: '16 11 20 30|04 34', u: '04 01 10 30 41|44 40',
  v: '04 20 44', w: '04 10 23 30 44', x: '04 40|00 44', y: '04 20|44 1b', z: '04 44 00 40',
  0: '10 01 05 16 36 45 41 30 10|01 45', 1: '14 26 20|10 30', 2: '05 16 36 45 44 00 40',
  3: '05 16 36 45 44 33 13|33 42 41 30 10 01', 4: '30 36 02 42', 5: '46 06 03 33 42 41 30 00',
  6: '45 36 16 05 01 10 30 41 42 33 13 02', 7: '06 46 10', 8: '13 04 05 16 36 45 44 33 13 02 01 10 30 41 42 33',
  9: '01 10 30 41 45 36 16 05 04 13 33 44', '-': '13 33', '.': '20 21', '/': '00 46', '&': '40 04 05 16 25 24 01 10 20 42',
  '+': '13 33|22 24', "'": '26 25', ':': '21 22|24 25',
};
const GAP = 1.6, SPACE = 2.4;

export type Polyline = [number, number][];

/** 橫直各一格的斜角換成四分之一圓，字才不會稜稜角角 */
function round(p: Polyline): Polyline {
  const res: Polyline = [p[0]!];
  for (let k = 1; k < p.length; k++) {
    const [x0, y0] = p[k - 1]!, [x1, y1] = p[k]!, dx = x1 - x0, dy = y1 - y0, before = p[k - 2], after = p[k + 1];
    // 看前後那一段是橫的還是直的，決定這個角先橫後直，還是先直後橫
    const flat = before?.[1] === y0 || after?.[0] === x1, steep = before?.[0] === x0 || after?.[1] === y1;
    if (Math.abs(dx) !== 1 || Math.abs(dy) !== 1 || !(flat || steep)) { res.push([x1, y1]); continue; }
    for (let j = 1; j <= 8; j++) {
      const a = (j * Math.PI) / 16, s = Math.sin(a), c = 1 - Math.cos(a);
      res.push([x0 + dx * (flat ? s : c), y0 + dy * (flat ? c : s)]);
    }
  }
  return res;
}
/** 每個字的筆畫，左邊從 x = 0 開始 */
const glyph = (ch: string) => {
  const strokes = G[ch]!.split('|').map((q) => round(q.split(' ').map((c) => [+c[0]!, c[1]! > '9' ? 96 - c.charCodeAt(1) : +c[1]!])));
  const xs = strokes.flat().map(([x]) => x), left = Math.min(...xs);
  return { strokes, left, width: Math.max(...xs) - left };
};

export const engravable = (s: string) => [...s].filter((c) => c === ' ' || c in G).join('').replace(/ +/g, ' ');

/** 以 (cx, cy) 為中心排一行字，回傳折線與實際字高；太寬會自動縮小。 */
export function textLines(text: string, cx: number, cy: number, height: number, maxWidth: number): { lines: Polyline[]; height: number } {
  const lines: Polyline[] = [];
  let x = 0;
  for (const c of engravable(text).trim()) {
    if (c === ' ') { x += SPACE; continue; }
    const { strokes, left, width } = glyph(c);
    for (const stroke of strokes) lines.push(stroke.map(([a, b]) => [x + a - left, b]));
    x += width + GAP;
  }
  const units = x - GAP, k = Math.min(height / 6, units > 0 ? maxWidth / units : Infinity);
  return { lines: lines.map((l) => l.map(([a, b]) => [cx + (a - units / 2) * k, cy + (b - 3) * k])), height: 6 * k };
}
