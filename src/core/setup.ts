import { HOME_Z, type Note, type P3, type Program } from './gcode.ts';
import { GRIP, type Stock } from './parts.ts';
import { usual, type MaterialId, type Tool, type ToolType } from './tools.ts';

/**
 * 開啟別人的 .nc 要知道三件事：毛胚多大、零點在哪裡、每個刀號是哪一支刀。
 * 檔案的註解常常有寫，先猜一次給使用者確認。刀具猜不到就留白，選錯刀的話整個結果都是錯的。
 */

export interface Zero {
  /** 從上面看，零點在毛胚的左 -1、中 0、右 1 */
  x: -1 | 0 | 1;
  /** 前 -1、中 0、後 1 */
  y: -1 | 0 | 1;
  face: 'top' | 'bottom';
  /** 毛胚頂面比零點高多少 mm，要面銑掉的量；零點在底面時不用 */
  above: number;
}
/** 註解裡看得懂的部分 */
export interface Told { text: string; type?: ToolType; d?: number; cr?: number; angle?: number; z?: number }
export interface Setup {
  /** 檔名，直接貼上的沒有 */
  file: string;
  w: number; d: number; h: number;
  zero: Zero;
  /** 檔案的刀號 → 刀，null = 還沒選。NONE = 程式沒有寫刀號 */
  tools: Record<number, Tool | null>;
  told: Record<number, Told>;
  /** 毛胚大小、零點、材料是檔案寫的（或使用者改過），還是先估的 */
  sized: boolean; placed: boolean; known: boolean;
  /** 使用者改過，之後改程式就不重猜 */
  mine: boolean;
}

export const LIMIT = { w: [5, 300], d: [5, 240], h: [1, 120] } as const;

export function stockOf({ w, d, h, zero: { x, y, face, above } }: Pick<Setup, 'w' | 'd' | 'h' | 'zero'>): Stock {
  const top = face === 'top' ? above : h;
  return { w, d, top, bottom: top - h, cx: (-x * w) / 2 || 0, cy: (-y * d) / 2 || 0 };
}
/** 格點大小：毛胚越小越細 */
export const resOf = ({ w, d }: Pick<Setup, 'w' | 'd'>) => Math.max(0.1, Math.max(w, d) / 450);

/** 有些舊軟體的中文註解是 Big5。不是文字檔就回傳 null */
export function decode(raw: Uint8Array): string | null {
  if (raw[0] === 0xff && raw[1] === 0xfe) return new TextDecoder('utf-16le').decode(raw);
  const head = raw.subarray(0, 4000);
  if (head.filter((c) => c < 9 || (c > 13 && c < 32)).length > head.length / 10) return null;
  for (const label of ['utf-8', 'big5']) {
    try { return new TextDecoder(label, { fatal: true }).decode(raw); } catch { /* 換下一種 */ }
  }
  return new TextDecoder('windows-1252').decode(raw);
}

/* ---------- 刀具 ---------- */

const INCH = 25.4, N = '(\\d+\\s*/\\s*\\d+|\\d+\\.?\\d*|\\.\\d+)';
const KINDS: [ToolType, RegExp][] = [
  ['ball', /BALL|球刀|球頭|球銑/i],
  ['tap', /\bTAP\b|TAPPING|絲攻|攻牙|攻絲/i],
  ['ream', /REAM|絞刀|鉸刀/i],
  ['drill', /SPOT|CENT(?:ER|RE)[ -]*DRILL|DRILL|鑽/i],
  ['vee', /CHAMFER|ENGRAV|COUNTER ?SINK|V[ -]?BIT|V[ -]?CARV|V[ -]?TOOL|倒角|雕刻|沉頭/i],
  ['face', /FACE[ -]*MILL|SHELL[ -]*MILL|FACING|面銑/i],
  ['flat', /FLAT|END[ -]*MILL|SLOT[ -]*MILL|BULL|RADIUS MILL|\bEM\b|平刀|平銑|平底|立銑|端銑|圓鼻|牛鼻|銑刀/i],
];
const WORDS = '(?:FLAT|BALL|BULL|END|FACE|SPOT|CENT|DRILL|TAP|REAM|CHAMFER|ENGRAV|EM\\b|V-?BIT|平|球|面銑|鑽|絲攻|鉸|絞|倒角|雕刻|立銑|端銑|圓鼻|牛鼻|中心|定點)';
/** #7 鑽頭這種是編號，不是尺寸 */
const FREE = '(?:^|[^#\\d./])';

/** 看懂一行註解寫的是哪種刀、多粗 */
export function told(note: string, unit: Program['unit']): Told {
  // Mastercam 的「| H1 | D1」是補正號碼，不是直徑
  const bits = note.split('|'), apt = /TOOL\/MILL\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*[0.]+)*\s*$/i.exec(note); // Carbide Create：直徑, 圓角
  if (apt) return { ...told(`D=${apt[1]} CR=${apt[2]} END MILL`, unit), text: note };
  // 刀號也不是直徑
  const text = (bits.length > 1 ? bits.filter((s) => !/^\s*[HD]\s*\d+\s*$/i.test(s)) : bits).join(' ').replace(/(^|[^A-Z0-9])T(?:OOL)?[\s:#-]*\d+(?!\d|\.|\s*(?:MM|"|IN|\/))/gi, '$1 ').trim();
  const mm = /MM\b/i.test(text), inch = /"|\bINCH|\bIN\b/i.test(text);
  const size = (s: string, metric = mm): number => {
    const [a, b] = s.split('/').map(Number), v = b ? a! / b : a!;
    return !metric && (b || inch || unit === 'inch') ? v * INCH : v;
  };
  const get = (...rs: string[]) => { for (const r of rs) { const m = new RegExp(r, 'i').exec(text); if (m) return m; } return null; };
  let type = KINDS.find(([, r]) => r.test(text))?.[0];
  const thread = type === 'tap' ? /\bM\s*(\d*\.?\d+)/i.exec(text) : null; // M6 絲攻是 6 mm
  const plain = [`\\bD\\s*=\\s*${N}`, `(?:\\bDIA(?:METER)?|[ØΦφ⌀]|直徑)[\\s.:=-]*?${N}`, `^:\\s*${N}$`]; // 最後一種是 CamBam 的「T1 : 3.175」
  // 1/4-20 絲攻的 20 是每吋幾牙
  const dia = thread ?? get(...plain, ...(type === 'tap' ? ['(\\d+\\s*/\\s*\\d+)\\s*-'] : [
    `${FREE}${N}\\s*CD\\b`, `${FREE}${N}\\s*(?:MM|"|INCH|IN)?\\s*[-,]?\\s*${WORDS}`, `${FREE}${N}\\s*(?:MM\\b|"|INCH|IN\\b)`, `\\bD\\s*${N}`, `[刀頭鑽]\\s*${N}`,
  ]));
  let d = dia ? size(dia[1]!, mm || !!thread) : undefined;
  const round = get(`\\bCR\\s*=?\\s*${N}`, `\\bD\\s*[\\d.]+\\s*R\\s*${N}`, `${N}\\s*(?:MM\\s*)?RAD\\b`, `\\bR\\s*${N}`), r = round ? size(round[1]!) : 0;
  if (!type && d && round) type = 'flat'; // D10R1 這種寫法
  if (type === 'ball' && !d && r) d = 2 * r; // 球刀常常只寫 R3
  if (type === 'flat' && d && r > d / 2 - 0.02) type = 'ball';
  const taper = /TAPER\s*=?\s*(\d*\.?\d+)/i.exec(text), full = /(\d*\.?\d+)\s*(?:°|DEG)/i.exec(text);
  // CAM 寫的倒角刀 TAPER 是單邊的角度，鑽頭的是全角
  let angle = taper ? +taper[1]! * (type === 'vee' ? 2 : 1) : full ? +full[1]! : undefined;
  if (type === 'drill' && !angle && /SPOT|CENT(?:ER|RE)|定點|中心/i.test(text)) angle = 90;
  const z = /(?:^|[^\d./])(\d+)\s*-?\s*(?:FL\b|FLT|FLUTE|刃)/i.exec(text) ?? /FLUTES?\s*[=:]?\s*(\d+)/i.exec(text);
  return {
    text: note, ...(type && { type }), ...(d && d > 0 && { d: Number(d.toFixed(4)) }),
    ...(type === 'flat' && r > 0 && { cr: Number(r.toFixed(4)) }),
    ...((type === 'drill' || type === 'vee') && angle && angle > 10 && angle < 180 && { angle }),
    ...(z && +z[1]! > 0 && +z[1]! < 13 && { z: +z[1]! }),
  };
}

/** 每個刀號在註解裡怎麼寫。先找寫了 T 幾的，再找換刀那一行附近的，最後找用這支刀的時候提到刀具的 */
function toldOf({ tools, notes, changes, unit }: Program): Record<number, Told> {
  const out: Record<number, Told> = {};
  for (const id of tools) {
    const named = id >= 0 ? notes.filter((n) => new RegExp(`(?:^|[^A-Z0-9])T(?:OOL)?[\\s:#-]*0*${id}(?![\\d./])|^\\s*0*${id}\\s*=`, 'i').test(n.text)) : [];
    const mine = changes.map((c, i) => [c.tool, c.line, changes[i + 1]?.line ?? Infinity] as const).filter(([t]) => t === id), lines = mine.map(([, l]) => l);
    const near = notes.filter((n) => lines.some((l) => n.line >= l - 2 && n.line <= l + 1) && !/(?:^|[^A-Z0-9])T(?:OOL)?\s*#?\d/i.test(n.text));
    const later = notes.filter((n) => /TOOL|CUTTER|\bBIT\b|\bDIA|刀/i.test(n.text) && (tools.length === 1 || mine.some(([, a, b]) => n.line > a && n.line < b)));
    const read = (ns: Note[]) => ns.map((n) => told(n.text, unit)), close = read([...named, ...near]), loose = read(tools.length === 1 ? notes : later);
    const best = [...close, ...loose].find((t) => t.type && t.d) ?? close.find((t) => t.type || (t.d && named.length)) ?? read(later).find((t) => t.d) ?? (named[0] && told(named[0].text, unit));
    if (best) out[id] = best;
  }
  return out;
}
export const toolFrom = (id: number, t: Told | undefined): Tool | null => (t?.type && t.d ? usual(id, t.type, t.d, { cr: t.cr, angle: t.angle, z: t.z }) : null);

/* ---------- 毛胚與零點 ---------- */

const STUFF: [MaterialId, RegExp][] = [
  ['peek', /PEEK/i], ['nickel', /NICKEL|純鎳/i], ['sus316', /STAINLESS|\bSU?S\s*3(?:04|16)|不[鏽銹]鋼/i], ['s45c', /S45C|\b1045\b|STEEL|中碳鋼/i], ['al6061', /ALUMIN|6061|鋁/i],
];
const X = '\\s*(?:MM|IN|")?\\s*[X×*]\\s*';

/** 檔案有沒有寫毛胚多大 */
function sizeTold(notes: Note[], unit: Program['unit']): P3 | null {
  for (const [i, { text }] of notes.entries()) {
    const about = /STOCK|BLOCK|MATERIAL|毛胚|素材/i, near = about.test(text) || about.test(notes[i - 1]?.text ?? '');
    const m = (about.test(text) && (new RegExp(`${N}${X}${N}${X}${N}`, 'i').exec(text) ?? /BLOCK\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(text)))
      || (near && /\bX\s*=?\s*([\d.]+)\W+Y\s*=?\s*([\d.]+)\W+Z\s*=?\s*([\d.]+)/i.exec(text));
    if (!m) continue;
    const k = unit === 'inch' && !/MM\b/i.test(text) ? INCH : 1, v = [m[1], m[2], m[3]].map((s) => Number(s) * k) as P3;
    if (v.every((q) => q > 0)) return v;
  }
  return null;
}

const up = (v: number, step: number) => Number((Math.ceil(v / step - 1e-6) * step).toFixed(3));
const hold = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v));

/** 開啟檔案後先填的答案 */
export function guess(p: Program, file = ''): { setup: Setup; material: MaterialId } {
  const notes = toldOf(p), text = p.notes.map((n) => n.text), all = text.join('\n');
  // 面銑刀會走到毛胚外面很遠，估大小時先不看它
  const feeds = p.moves.filter((m) => !m.rapid), body = feeds.filter((m) => notes[m.tool]?.type !== 'face'), seen = body.length ? body : feeds;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let over = 0, under = 0, level = -Infinity;
  const flat = seen.every((m) => m.b[2] > HOME_Z - 1); // 從頭到尾沒有寫 Z，像雷射切割的程式
  for (const { a, b } of seen) {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (const q of [a, b]) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k]!, q[k]!); hi[k] = Math.max(hi[k]!, q[k]!); }
    if (l < 0.01) continue;
    if (b[2] > 0.01) over += l; else under += l;
    level = Math.max(level, a[2], b[2]);
  }
  if (!seen.length) { lo.fill(-30); hi.fill(30); }
  if (flat) { lo[2] = -4; over = 0; }

  const top = /TOP\s+([\d.]+)\s*MM ABOVE Z0/i.exec(all), said = /X0 ?Y0\W*(?:IS |AT )?(?:THE )?(?:(CENT)|(FRONT|LOWER|BOTTOM|BACK|REAR|UPPER|TOP)[ -]+(LEFT|RIGHT))/i.exec(all);
  const zero: Zero = { x: -1, y: -1, face: over > under && lo[2]! > -1 ? 'bottom' : 'top', above: top ? +top[1]! : 0 };
  const size = sizeTold(p.notes, p.unit), stuff = STUFF.find(([, r]) => text.some((s) => r.test(s)))?.[0];
  if (said) {
    zero.x = said[1] ? 0 : /LEFT/i.test(said[3]!) ? -1 : 1;
    zero.y = said[1] ? 0 : /FRONT|LOWER|BOTTOM/i.test(said[2]!) ? -1 : 1;
  }
  else for (const [k, axis] of [[0, 'x'], [1, 'y']] as const) {
    // 零點落在切削範圍的哪個比例：靠近哪一邊就是哪一邊
    const a = lo[k]!, b = hi[k]!, at = b - a < 1 ? (Math.abs(a + b) < 2 ? 0.5 : a > 0 ? 0 : 1) : -a / (b - a);
    zero[axis] = at < 0.25 ? -1 : at > 0.75 ? 1 : 0;
    // 知道毛胚多大，就挑超出最少的放法；差不多的話照上面的比例
    const past = (s: number) => { const from = ((-s - 1) * size![k]!) / 2; return Math.max(0, from - a) + Math.max(0, b - from - size![k]!); };
    if (size) for (const s of [-1, 0, 1] as const) if (past(s) < past(zero[axis]) - 0.5) zero[axis] = s;
  }
  // 零點在邊上的話，另一邊留的和這一邊一樣多
  const wide = (k: 0 | 1, side: number) => up(Math.max(20, side ? Math.abs(hi[k]! + lo[k]!) : 2 * Math.max(-lo[k]!, hi[k]!) + 10), 1);
  const bottom = zero.face === 'bottom';
  const [w, d, h] = size ?? [wide(0, zero.x), wide(1, zero.y), up(bottom ? Math.min(hi[2]!, level + 5) : zero.above - lo[2]! + GRIP + 2, 1)];
  return {
    material: stuff ?? 'al6061',
    setup: {
      file, w: hold(w, LIMIT.w), d: hold(d, LIMIT.d), h: hold(h, LIMIT.h), zero, told: notes, sized: !!size, placed: !!said, known: !!stuff, mine: false,
      tools: Object.fromEntries(p.tools.map((id) => [id, toolFrom(id, notes[id])])),
    },
  };
}
