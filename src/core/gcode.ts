import { HOLDER_LENGTH, MACHINE, TOOLS } from './tools.ts';

export type P3 = [number, number, number];
export interface Move {
  /** 起點、終點：刀尖在工件座標的位置 */
  a: P3;
  b: P3;
  rapid: boolean;
  /** mm/min */
  f: number;
  s: number;
  /** 刀號；NONE = 還沒換刀，或程式從頭到尾都沒有寫。有些程式的第一支刀是 T0 */
  tool: number;
  op: number;
  line: number;
}
/** info 是讀檔時的假設，不算問題 */
export type Severity = 'error' | 'warn' | 'info';
/** line 從 0 開始，-1 = 不是某一行的問題。fix：多半是「設定」裡的刀具，或毛胚和零點不對 */
export interface Issue { level: Severity; title: string; detail: string; line: number; t: number; count: number; fix?: 'tool' | 'place' }
/** 註解。at：後面的第一個移動是第幾個 */
export interface Note { line: number; text: string; at: number }
export interface Program {
  moves: Move[];
  ops: string[];
  dwell: Map<number, number>;
  issues: Omit<Issue, 't' | 'count'>[];
  /** 切削用到的刀號，依出現順序 */
  tools: number[];
  notes: Note[];
  /** 換刀寫在第幾行 */
  changes: { line: number; tool: number }[];
  unit: 'mm' | 'inch' | null;
  /** 看不懂而停下來的那一行，-1 = 整支都看得懂 */
  halt: number;
}
export interface Machine {
  /** 機械原點在工件座標的哪裡 */
  home?: P3;
  /** 刀號 → 主軸端面到刀尖多長 mm */
  length?: (tool: number) => number | undefined;
}

export const NONE = -1;
/** 機械原點比毛胚頂面高多少 */
export const HOME_Z = 150;
/** 啄鑽退出來再進去時，停在離孔底這麼遠的地方才開始切；G73 每次也只退這麼多 */
const PECK = 0.5;
/** 圓弧拆成直線，最多偏離這麼多 mm */
const ROUND = 0.004;
const MOST = 1e6;

/** 不影響刀尖位置，可以放心略過 */
const HARMLESS = new Set([5.1, 9, 13.1, 15, 23, 40, 49, 50, 50.1, 61, 61.1, 62, 64, 67, 69, 94, 97, 187]);
const CYCLES = new Set([73, 74, 81, 82, 83, 84, 85, 86, 89]);
const FRAMES = new Set([54, 54.1, 55, 56, 57, 58, 59, 59.1, 59.2, 59.3, 154]);
const KNOWN_M = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 13, 19, 29, 30, 48, 49, 99]);

const COMP = '這裡不做刀徑補正。請在 CAM 改成直接輸出刀心路線。';
const HOLES = '看得懂的鑽孔循環是 G73、G74、G81 到 G86 和 G89。';
const ORIGIN = '程式會自己移動零點，這裡算不出移到哪裡。';
/** 會改變刀走到哪裡、這裡又不能模擬的指令，為什麼不行 */
const WHY: Record<string, string> = {
  G10: ORIGIN, G52: ORIGIN, G92: ORIGIN, G16: '這裡看不懂極座標。', G41: COMP, G42: COMP, G44: '刀長補正只支援 G43。', G51: '這裡看不懂縮放和鏡射。', G65: '這裡不執行巨集。', G66: '這裡不執行巨集。',
  ...Object.fromEntries([82, 83, 104, 106, 107, 109, 140, 190].map((m) => [`M${m}`, '這是 3D 列印的指令，這裡模擬的是銑床。'])),
  G68: '這裡看不懂座標旋轉。', G76: HOLES, G87: HOLES, G88: HOLES, G93: '進給要寫成每分鐘（G94）或每轉（G95）。', M97: '這裡不執行副程式，請在 CAM 改成展開後的程式。', M98: '這裡不執行副程式，請在 CAM 改成展開後的程式。',
};
/** 圓弧平面：兩個軸照右手定則的順序、垂直的軸、圓心寫在哪兩個字母 */
const PLANES = { 17: [0, 1, 2, 'I', 'J'], 18: [2, 0, 1, 'K', 'I'], 19: [1, 2, 0, 'J', 'K'] } as const;

/** 真的控制器看不懂會跳警報停住，這裡也一樣：略過一行，後面的位置可能全部都錯 */
class Halt extends Error {
  readonly detail: string;
  constructor(title: string, detail: string) { super(title); this.detail = detail; }
}
const halt = (title: string, detail: string): never => { throw new Halt(title, detail); };
const mm = (v: number) => String(Number(v.toFixed(3)));

interface Cycle { g: number; z: number; r: number; q: number; p: number; init: number }

/** 解讀 G 碼（Fanuc 風格的 3 軸銑床），展開圓弧與鑽孔循環 */
export function parse(text: string, { home = [0, 0, HOME_Z], length = (id) => { const t = TOOLS.find((q) => q.id === id); return t && t.out + HOLDER_LENGTH; } }: Machine = {}): Program {
  // 有些機台傳出來的檔案夾著控制字元
  const rows = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\ufeff]/g, '').split(/\r\n|\r|\n/);
  // Carbide Create 的換刀寫成「M0 ;T201」，停下來等人換
  const bare = rows.map((r) => r.replace(/^(\s*(?:N\d+\s*)?)M0?0\s*;\s*T\s*(\d+).*$/i, '$1T$2 M6').replace(/\([^)]*\)?/g, ' ').replace(/;.*/, '').toUpperCase().trim());
  const has = (r: RegExp) => bare.some((s) => r.test(s));
  /** 整支程式有沒有用刀長補正、有沒有換刀 */
  const long = has(/G\s*0*43(?![\d.])/), swaps = has(/M\s*0*6(?![\d.])/), byComment = (text.match(/\(\s*OP\s*\d+/gi)?.length ?? 0) > 1;

  const moves: Move[] = [], ops: string[] = [], issues: Program['issues'] = [], dwell = new Map<number, number>(), notes: Note[] = [], changes: Program['changes'] = [];
  const pos: P3 = [...home];
  let mode = 0, abs = true, unit = 1, wrote: Program['unit'] = null, plane: keyof typeof PLANES = 17, centred = true;
  let f = 0, perRev = false, s = 0, on = false, tool = NONE, next: number | null = null, comp: number | null = null, op = 0, over = false, stopped = -1;
  /** 用哪一組工件座標、用它走過了沒有 */
  let frame = 'G54', framed = false;
  let cyc: Cycle | null = null, back98 = true;
  const said = new Set<string>();
  const say = (level: Severity, title: string, detail: string, line: number) => {
    if (said.has(title)) return;
    said.add(title); issues.push({ level, title, detail, line });
  };
  const to = (x: number, y: number, z: number, rapid: boolean, line: number) => {
    if (Math.hypot(x - pos[0], y - pos[1], z - pos[2]) < 1e-6) return;
    if (moves.length >= MOST) halt('程式太長', `最多模擬 ${MOST / 1e4} 萬個移動。`);
    moves.push({ a: [...pos], b: [x, y, z], rapid, f: perRev ? f * s : f, s: on ? s : 0, tool, op, line });
    pos[0] = x; pos[1] = y; pos[2] = z;
  };
  const wait = (seconds: number) => dwell.set(moves.length, (dwell.get(moves.length) ?? 0) + seconds);
  /** 刀長補正沒開或用錯時，刀尖實際會高多少（負的是低） */
  const lift = (line: number): number => {
    if (!long) return 0;
    const own = length(tool);
    if (comp === null) {
      say('error', '還沒開刀長補正就指定 Z', '前面沒有 G43，機台不知道刀有多長，刀尖會比寫的低一整支刀。', line);
      return -(own ?? 100);
    }
    if (comp === tool || tool === NONE) return 0;
    const used = length(comp), off = used !== undefined && own !== undefined ? used - own : 0;
    say('warn', `T${tool} 用了 H${comp} 的刀長`, used === undefined ? `不知道刀長表的 H${comp} 設多少，這裡當成剛好是 T${tool} 的長度。` : `兩支刀差 ${mm(Math.abs(off))} mm，切的深度會跟著差這麼多。`, line);
    return off;
  };

  const run = (code: string, line: number) => {
    if (/[#[\]=<>]|GOTO|WHILE|\bIF\b|\b(?:SUB|CALL|REPEAT|RETURN|ENDSUB)\b/.test(code)) halt('不支援巨集程式', '變數、運算式和跳轉這裡不會執行。');
    const words = [...code.matchAll(/([A-Z])\s*([-+]?(?:\d+\.?\d*|\.\d+))/g)].map((m) => [m[1]!, +m[2]!, m[2]!] as const);
    const left = code.replace(/([A-Z])\s*([-+]?(?:\d+\.?\d*|\.\d+))/g, '').trim();
    if (left) halt('有看不懂的字', `「${left.slice(0, 20)}」無法解讀。`);

    const v: Partial<Record<string, number>> = {}, gs: number[] = [], ms: number[] = [];
    let bareWord: string | undefined;
    for (const [c, n, raw] of words) {
      if (c === 'G') gs.push(n); else if (c === 'M') ms.push(n); else v[c] = n;
      if ('XYZIJR'.includes(c) && n && !raw.includes('.')) bareWord ??= `${c}${raw}`;
    }
    if (v.O !== undefined && words.length === 1) return;
    const G = (g: number) => gs.includes(g), M = (m: number) => ms.includes(m), axes = [v.X, v.Y, v.Z];
    const any = axes.some((q) => q !== undefined);
    for (const c of 'ABCUVW') if (v[c]) halt(`沒有 ${c} 軸`, '這台只有 X、Y、Z 三個軸。');
    for (const g of gs) {
      const zero = g === 52 && axes.every((q) => !q); // G52 X0 Y0 Z0 是取消
      if (g === 10 && v.L !== undefined && v.L >= 10 && v.L <= 13) { say('info', '略過設定刀具補正的 G10', '刀長這裡當成已經量好，填進機台了。', line); return; }
      if (g === 92 && v.E !== undefined && !any) halt('不支援 G92 E', '這是 3D 列印的指令，這裡模擬的是銑床。');
      // 還沒動就設定零點，等於告訴機台零點在哪裡；這裡的零點本來就由使用者給
      if ((g === 92 || (g === 10 && (v.L === 2 || v.L === 20))) && !framed) {
        if (g === 92 || v.L === 20) axes.forEach((q, k) => { if (q !== undefined) pos[k] = q * unit; }); // 現在的位置就是寫的座標
        say('info', '程式自己設定零點', `G${g} 會改掉機台原本的零點。這裡的零點以「設定」選的為準。`, line);
        return;
      }
      if (!(g <= 4 || FRAMES.has(g) || CYCLES.has(g) || HARMLESS.has(g) || zero || (g === 5 && !any) || [17, 18, 19, 20, 21, 28, 30, 43, 53, 80, 90, 90.1, 91, 91.1, 95, 98, 99].includes(g)))
        halt(`不支援 G${g}`, WHY[`G${g}`] ?? '這裡看不懂這個指令。');
      if (g === 20 || g === 21) { unit = g === 20 ? 25.4 : 1; wrote = g === 20 ? 'inch' : 'mm'; }
      else if (g === 17 || g === 18 || g === 19) plane = g;
      else if (g === 90) abs = true; else if (g === 91) abs = false;
      else if (g === 90.1) centred = false; else if (g === 91.1) centred = true;
      else if (g === 94) perRev = false; else if (g === 95) perRev = true;
      else if (g === 98) back98 = true; else if (g === 99) back98 = false;
      else if (FRAMES.has(g)) {
        const name = g === 54.1 || g === 154 ? `G${g} P${v.P ?? 1}` : `G${g}`;
        if (framed && frame !== name) halt(`中途換成 ${name}`, `前面用 ${frame}。檔案沒有寫兩組零點差多少，後面的位置算不出來。`);
        frame = name;
      }
    }
    if (bareWord && !G(4)) {
      const [u, tiny] = unit === 1 ? ['mm', 1000] : ['吋', 10000];
      say('info', '座標沒有寫小數點', `${bareWord} 當成 ${bareWord.slice(1)} ${u}。有的 Fanuc 機台會當成 ${Number((+bareWord.slice(1) / tiny!).toFixed(5))} ${u}，寫成 ${bareWord}. 最保險。`, line);
    }
    if (v.F !== undefined) f = v.F * unit;
    if (v.S !== undefined) s = v.S;
    if (v.T !== undefined) next = v.T;
    for (const m of ms) {
      if (WHY[`M${m}`]) halt(`不支援 M${m}`, WHY[`M${m}`]!);
      if (!KNOWN_M.has(m)) say('info', `略過 M${m}`, '模擬器沒有這個輔助功能，不影響刀的位置。', line);
      if (m === 6) {
        if (next === null) halt('M6 沒有說要換幾號刀', '前面要先有刀號，例如 T1 M6。');
        // 換刀的時候，機台會先停主軸、升到最高
        to(pos[0], pos[1], Math.max(pos[2], home[2]), true, line);
        if (next !== tool) wait(MACHINE.toolChange);
        tool = next!; on = false; cyc = null;
        changes.push({ line, tool });
      }
    }
    if (!swaps && v.T !== undefined && v.T !== tool) {
      if (tool !== NONE) halt(`T${tool} 變成 T${v.T}，沒有寫 M6`, '每家機台的意思不一樣，不知道有沒有換刀。');
      tool = v.T;
      say('info', `T${tool} 當成一開始就裝好了`, '程式只寫了刀號，沒有寫換刀 M6。', line);
    }
    if (M(3) || M(4) || M(13)) on = true;
    if (M(5)) on = false;
    if (G(43)) comp = v.H === 0 && tool !== 0 ? null : v.H ?? tool; // H0 等於沒有補正
    else if (G(49)) comp = null;
    if (G(80)) cyc = null;

    if (G(4)) {
      // Fanuc 的 P 是毫秒，LinuxCNC 和 Grbl 是秒。沒有人會停一百秒以上
      const p = v.P ?? 0, thousand = p >= 100;
      if (thousand) say('info', `G4 P${p} 當成 ${mm(p / 1000)} 秒`, `有的機台會當成 ${p} 秒。`, line);
      wait(v.P === undefined ? v.X ?? 0 : thousand ? p / 1000 : p);
    } else if (G(28) || G(30)) {
      // 先走到寫的那一點，再把那幾個軸送回機械原點
      if (abs && any) say('info', 'G28 會先走到寫的座標', 'G90 的時候，會先快速走到寫的座標，再回機械原點。常見的寫法是 G91 G28 Z0.', line);
      const mid = axes.map((q, k) => (q === undefined ? pos[k]! : (abs ? 0 : pos[k]!) + q * unit)) as P3, all = !any;
      to(...mid, true, line);
      if (all || v.Z !== undefined) to(pos[0], pos[1], home[2], true, line);
      to(all || v.X !== undefined ? home[0] : pos[0], all || v.Y !== undefined ? home[1] : pos[1], pos[2], true, line);
      cyc = null;
    } else {
      for (const g of gs) {
        if (g <= 3) { mode = g; cyc = null; }
        // 循環還開著又換一種，要回到的高度還是一開始那個
        if (CYCLES.has(g)) cyc = { g, z: NaN, r: NaN, q: 0, p: 0, init: cyc?.init ?? pos[2] };
      }
      if (any && abs && !G(53)) framed = true;
      if (cyc) hole(cyc, v, line, any);
      else if (G(53)) {
        if (v.X || v.Y) say('info', 'G53 的 X、Y 是機台自己的座標', '這裡當成把床台移回中間。', line);
        to(v.X === undefined ? pos[0] : home[0], v.Y === undefined ? pos[1] : home[1], v.Z === undefined ? pos[2] : home[2] + v.Z * unit, mode === 0, line);
      } else if (any || (mode >= 2 && (v.I !== undefined || v.J !== undefined || v.K !== undefined))) {
        const p = axes.map((q, k) => at(q, k, line)) as P3;
        if (mode <= 1) to(...p, mode === 0, line); else arc(p, v, line);
      }
    }
    if (M(2) || M(30) || M(99)) over = true;
  };

  /** 這個軸要走到哪裡。沒寫就留在原地 */
  const at = (q: number | undefined, k: number, line: number) => (q === undefined ? pos[k]! : abs ? q * unit + (k === 2 ? lift(line) : 0) : pos[k]! + q * unit);

  /** 鑽孔循環。R、Z、Q、P 寫一次就會記住，有孔位才真的鑽 */
  const hole = (c: Cycle, v: Partial<Record<string, number>>, line: number, go: boolean) => {
    const up = abs && (v.R !== undefined || v.Z !== undefined) ? lift(line) : 0;
    if (v.R !== undefined) c.r = (abs ? up : c.init) + v.R * unit;
    if (v.Z !== undefined) c.z = (abs ? up : c.r) + v.Z * unit;
    if (v.Q !== undefined) c.q = Math.abs(v.Q) * unit;
    if (v.P !== undefined) c.p = v.P >= 100 ? v.P / 1000 : v.P;
    if (!go) return;
    if (Number.isNaN(c.r) || Number.isNaN(c.z)) halt('鑽孔循環缺少 R 或 Z', '不知道從多高開始鑽、鑽到多深。');
    if (c.r < c.z) halt('鑽孔循環的 R 比 Z 低', '開始鑽的高度比孔底還低。');
    if ((c.g === 73 || c.g === 83) && !(c.q > 0)) halt(`G${c.g} 沒有寫 Q`, '不知道每次往下鑽多深。');
    const times = v.K ?? v.L ?? 1;
    for (let n = 0; n < Math.min(times, 1000); n++) {
      const x = at(v.X, 0, line), y = at(v.Y, 1, line), slow = c.g === 74 || c.g === 84 || c.g === 85 || c.g === 89;
      if (pos[2] < c.r) to(pos[0], pos[1], c.r, true, line);
      to(x, y, pos[2], true, line);
      to(x, y, c.r, true, line);
      if (c.g === 73 || c.g === 83) {
        for (let z = c.r; z > c.z + 1e-6;) {
          const deeper = Math.max(c.z, z - c.q);
          if (z < c.r) to(x, y, Math.min(c.r, z + PECK), true, line);
          to(x, y, deeper, false, line);
          if (c.g === 83) to(x, y, c.r, true, line);
          z = deeper;
        }
      } else to(x, y, c.z, false, line);
      if (c.p && (c.g === 82 || c.g === 89)) wait(c.p);
      if (slow) to(x, y, c.r, false, line);
      to(x, y, back98 ? Math.max(c.init, c.r) : c.r, true, line);
    }
  };

  /** 三個平面的圓弧，垂直的軸一起走就是螺旋 */
  const arc = (p: P3, v: Partial<Record<string, number>>, line: number) => {
    const cw = mode === 2, [U, V, W, cu, cv] = PLANES[plane], u0 = pos[U], v0 = pos[V], w0 = pos[W], du = p[U] - u0, dv = p[V] - v0, L = Math.hypot(du, dv);
    let i = 0, j = 0;
    if (v.R !== undefined) {
      const r = v.R * unit;
      if (L < 1e-9) halt('圓弧看不出圓心', '起點和終點一樣，只寫半徑不知道圓心在哪裡。整圈要用 I、J。');
      if (L / 2 - Math.abs(r) > 0.005) halt('圓弧半徑太小', `起點到終點 ${mm(L)} mm，半徑 ${mm(Math.abs(r))} mm 連不起來。`);
      const h = Math.sqrt(Math.max(0, r * r - (L * L) / 4)) * (cw === r > 0 ? 1 : -1);
      i = du / 2 + (h * dv) / L; j = dv / 2 - (h * du) / L;
    } else {
      // 圓心寫絕對座標（G90.1）的話，兩個都要有
      if (centred ? v[cu] === undefined && v[cv] === undefined : v[cu] === undefined || v[cv] === undefined) halt('圓弧沒有寫圓心', `G${mode} 要有 ${[cu, cv].sort().join('、')} 或半徑 R。`);
      i = (v[cu] ?? 0) * unit - (centred ? 0 : u0); j = (v[cv] ?? 0) * unit - (centred ? 0 : v0);
    }
    const c = [u0 + i, v0 + j] as const, r0 = Math.hypot(i, j), r1 = Math.hypot(p[U] - c[0], p[V] - c[1]), off = Math.abs(r0 - r1);
    if (r0 < 1e-6) halt('圓弧看不出圓心', '圓心和起點在同一個地方。');
    // 座標只寫到小數幾位，起點和終點的半徑就會差一點。英吋寫 3 位最多差 0.072 mm，LinuxCNC 也照走；差更多就不是圓弧了
    if (off > 0.5 || (off > (unit === 1 ? 0.05 : 0.072) && off > 0.001 * r0)) halt('圓弧終點不在圓上', `起點離圓心 ${mm(r0)} mm，終點離圓心 ${mm(r1)} mm。檢查 ${[cu, cv].sort().join('、')}。`);
    // Grbl 不管公制英制，差 0.005 mm 就停
    if (off > 0.005 && off > 0.001 * r0) say('warn', '圓弧終點稍微偏離圓', `起點和終點的半徑差 ${mm(off)} mm，有的控制器會跳警報。讓 CAM 多輸出一位小數就會準。`, line);
    const a0 = Math.atan2(v0 - c[1], u0 - c[0]);
    let sweep = Math.atan2(p[V] - c[1], p[U] - c[0]) - a0;
    if (cw) { while (sweep > -1e-6) sweep -= 2 * Math.PI; while (sweep < -2 * Math.PI - 1e-6) sweep += 2 * Math.PI; }
    else { while (sweep < 1e-6) sweep += 2 * Math.PI; while (sweep > 2 * Math.PI + 1e-6) sweep -= 2 * Math.PI; }
    const R = Math.max(r0, r1), step = R > 0.005 ? 2 * Math.acos(Math.max(0, 1 - ROUND / R)) : Math.PI / 4, n = Math.max(1, Math.ceil(Math.abs(sweep) / step));
    for (let k = 1; k <= n; k++) {
      if (k === n) { to(...p, false, line); break; }
      const a = a0 + (sweep * k) / n, r = r0 + ((r1 - r0) * k) / n, q: P3 = [0, 0, 0];
      q[U] = c[0] + r * Math.cos(a); q[V] = c[1] + r * Math.sin(a); q[W] = w0 + ((p[W] - w0) * k) / n;
      to(...q, false, line);
    }
  };

  let begun = false;
  for (let line = 0; line < rows.length && !over; line++) {
    const note = /\(([^)]*)\)?|;(.*)$/.exec(rows[line]!), words = (note?.[1] ?? note?.[2] ?? '').trim();
    if (words) notes.push({ line, text: words, at: moves.length });
    const title = byComment ? /^OP\s*\d+\s*(.*)$/i.exec(words) : null;
    if (title) { ops.push(title[1]!.trim()); op = ops.length; }
    let code = bare[line]!;
    if (!code) continue;
    if (code.startsWith('%')) { if (begun) break; continue; }
    if (code.startsWith(':')) code = 'O' + code.slice(1);
    if (code.startsWith('/')) {
      say('info', '有可以跳過的行', '開頭是「/」的行，機台可以設定成跳過。這裡當成要做。', line);
      code = code.replace(/^\/\s*\d?(?=[A-Z])|^\//, '');
      if (!code) continue;
    }
    begun = true;
    try { run(code, line); } catch (e) {
      if (!(e instanceof Halt)) throw e;
      issues.push({ level: 'error', title: e.message, detail: `${e.detail}從這一行開始都沒有做。`, line });
      stopped = line;
      break;
    }
  }

  const feeds = moves.filter((m) => !m.rapid), tools = [...new Set(feeds.map((m) => m.tool))].filter((t) => t !== NONE || !swaps);
  if (begun && feeds.length && stopped < 0) {
    if (!wrote) say('info', '程式沒有寫單位', '沒有 G20 或 G21，這裡當成 mm。如果其實是英吋，大小會差 25.4 倍。', -1);
    if (!over) say('info', '程式沒有寫結束', '最後沒有 M30 或 M2，檔案可能不完整。', -1);
  }
  if (tools.length > 1 && !long) say('warn', '沒有刀長補正', '用了好幾把刀，但是沒有 G43。真的機台上，每把刀都要重新對 Z 的零點，這裡當成都對好了。', -1);
  if (!byComment) ops.push(...sections(moves, notes));
  return { moves, ops, dwell, issues, tools, notes, changes, unit: wrote, halt: stopped };
}

/** 註解是在說明刀具、材料、日期、某個指令，不是工序的名稱 */
const notTitle = (s: string) => s.length > 40 || /[=:|]|\bTOOL\b|(?:^|[^A-Z0-9])T\s*#?\d+|^\W*(?:[GM]\d|MATERIAL|STOCK|DATE|TIME|POST|PROGRAM|FILE|MACHINE|END)\b/i.test(s);

/** 別人的程式沒有寫 OP：換刀就分段，切過之後又有註解也分段。沒有切到東西的，併到前後 */
function sections(moves: Move[], notes: Note[]): string[] {
  // 重複出現的（plunge、cut）是在說明動作，也不是名稱
  const times = new Map<string, number>();
  for (const { text } of notes) times.set(text, (times.get(text) ?? 0) + 1);
  const titles = new Map(notes.filter((n) => times.get(n.text) === 1).map((n) => [n.at, n.text.replace(/^(?:BEGIN\s+)?OP(?:ERATION)?\s*:\s*/i, '')] as const).filter(([, t]) => !notTitle(t)));
  const split = (byTitle: boolean): string[] => {
    const names: string[] = [], tools: number[] = [];
    let busy = false;
    moves.forEach((m, i) => {
      const swap = i > 0 && m.tool !== moves[i - 1]!.tool, title = byTitle ? titles.get(i) : undefined;
      if (!names.length || (busy && (swap || title) && names.length < 250)) { names.push(title ?? ''); busy = false; }
      else if (title) names[names.length - 1] = title;
      if (!m.rapid && !busy) { busy = true; tools[names.length - 1] = m.tool; }
      m.op = names.length;
    });
    if (!busy && names.length > 1) {
      names.pop();
      for (let i = moves.length - 1; moves[i]!.op > names.length; i--) moves[i]!.op = names.length;
    }
    return names.map((n, k) => n || ((tools[k] ?? NONE) === NONE ? '切削' : `T${tools[k]}`));
  };
  const names = split(true);
  return names.length > 40 ? split(false) : names;
}
