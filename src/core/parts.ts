import { cut, Field } from './field.ts';
import { textLines, type Polyline } from './font.ts';
import type { Setup } from './setup.ts';
import { drillTip, TOOLS, type MaterialId } from './tools.ts';

export type OpKind = 'face' | 'profile' | 'steps' | 'bore' | 'drill' | 'maze' | 'engrave' | 'rough' | 'raster';
/** 試切件的外形，由上往下 */
export type Shape = 'circle' | 'diamond' | 'slope' | 'square';

export interface Op {
  name: string;
  /** 寫進 G 碼註解的英文名 */
  code: string;
  kind: OpKind;
  tool: number;
  /** 主軸轉速 rpm */
  s: number;
  /** 進給 mm/min */
  f: number;
  /** 每層切深 mm（鑽孔為每次啄鑽深度） */
  ap: number;
  /** 刀間距 mm */
  ae: number;
  /** 留給精修的量 mm */
  allow: number;
  /** 曲面走刀角度 */
  angle: number;
  /** 試切件的這道工序走哪一個外形 */
  shape?: Shape;
}

export type PartId = 'testpiece' | 'maze' | 'mould' | 'nameplate' | 'custom';

export interface Stock {
  /** 寬 X、深 Y、頂面 z、底面 z */
  w: number; d: number; top: number; bottom: number;
  /** 毛胚中心在工件座標的哪裡，沒寫就是 0 */
  cx?: number; cy?: number;
}

export interface Part {
  id: PartId;
  name: string;
  brief: string;
  about: string;
  material: MaterialId;
  /** 工件原點在頂面中心；「自己的 G 碼」由 setup 決定 */
  stock: Stock;
  res: number;
  ops: Op[];
  /** 第幾號迷宮 */
  seed?: number;
  /** 只有「自己的 G 碼」有：原點、毛胚、每個刀號是哪支刀 */
  setup?: Setup;
}

const op = (name: string, code: string, kind: OpKind, tool: number, s: number, f: number, ap: number, ae = 0, allow = 0, angle = 0): Op =>
  ({ name, code, kind, tool, s, f, ap, ae, allow, angle });

export const PARTS: Part[] = [
  {
    id: 'testpiece', name: '圓菱方試切件', brief: '100 × 100 × 25，圓形、菱形、方形各一層',
    about: '評估 CNC 機台準不準，常切這種試件。方形看每一軸走得直不直、兩軸垂不垂直，菱形看兩軸一起走的直線，圓形看圓弧，3° 斜邊看很小的移動，四組同心孔看定位，中心孔看主軸。形狀參考 NAS 979，尺寸重新設定過。底部 6 mm 是夾持量，翻面後銑掉。',
    material: 'al6061', stock: { w: 104, d: 104, top: 1, bottom: -31 }, res: 0.25,
    ops: [
      op('銑平面', 'FACE', 'face', 1, 3000, 1500, 1, 35),
      op('粗銑', 'ROUGH', 'steps', 2, 8000, 1800, 3, 6, 0.3),
      { ...op('方形精修', 'SQUARE', 'profile', 2, 9000, 1000, 13.2), shape: 'square' },
      { ...op('3° 斜邊', '3 DEG SLOPE', 'profile', 2, 9000, 1000, 4), shape: 'slope' },
      { ...op('菱形精修', 'DIAMOND', 'profile', 2, 9000, 1000, 6), shape: 'diamond' },
      { ...op('圓形精修', 'CIRCLE', 'profile', 2, 9000, 1000, 6), shape: 'circle' },
      op('銑中心孔和沉孔', 'BORE', 'bore', 2, 8000, 800, 1.5, 0, 0.2),
      op('鑽孔', 'DRILL 4X6.6', 'drill', 6, 4000, 480, 5),
    ],
  },
  {
    id: 'maze', name: '滾珠迷宮', brief: '90 × 90 × 10，13 × 13 格，溝寬 4 mm',
    about: '放一顆 Ø3 鋼珠，蓋上透明壓克力就能玩，走到終點的孔，鋼珠會掉出來。換一個編號就是另一個迷宮，G 碼會跟著重新產生。底部 6 mm 是夾持量，翻面後銑掉。',
    material: 'al6061', stock: { w: 94, d: 94, top: 0.5, bottom: -16 }, res: 0.2, seed: 99,
    ops: [
      op('銑平面', 'FACE', 'face', 1, 3000, 1500, 0.5, 35),
      op('外形', 'PROFILE', 'profile', 2, 8000, 1200, 3.4),
      op('銑迷宮', 'MAZE', 'maze', 10, 12000, 900, 0.7),
      op('鑽孔', 'DRILL 5X4.3', 'drill', 7, 5000, 400, 3),
    ],
  },
  {
    id: 'mould', name: '曲面模仁', brief: '50 × 50，S 形曲面，球刀精修',
    about: 'S 形起伏的曲面，先粗銑，再用球刀精修。適合拿來做參數實驗：精修的刀間距、進給、走刀角度怎麼改，時間最短又不留刀痕？',
    material: 's45c', stock: { w: 50, d: 50, top: 0.5, bottom: -36 }, res: 0.15,
    ops: [
      op('曲面粗銑', 'SURFACE ROUGH', 'rough', 2, 4500, 400, 1, 5, 0.3),
      op('曲面精修', 'SURFACE FINISH', 'raster', 4, 8000, 600, 0, 0.4, 0, 0),
    ],
  },
  {
    id: 'nameplate', name: '刻字名牌', brief: '100 × 40，刻你輸入的字',
    about: '輸入英文或數字，程式會換成單線筆畫，用 90° 雕刻刀刻出來。',
    material: 'al6061', stock: { w: 104, d: 44, top: 0.5, bottom: -12 }, res: 0.2,
    ops: [
      op('銑平面', 'FACE', 'face', 1, 3000, 1500, 0.5, 35),
      op('外形', 'PROFILE', 'profile', 3, 10000, 1000, 2),
      op('刻字', 'ENGRAVE', 'engrave', 8, 10000, 500, 0.8),
    ],
  },
  {
    id: 'custom', name: '自己的 G 碼', brief: '貼上或開啟 .nc 檔',
    about: '開啟自己的 .nc 檔，或把檔案拖進視窗。毛胚、零點和刀具會先照檔案的註解填好，和你的不一樣就在這裡改，畫面會跟著重算。',
    material: 'al6061', stock: { w: 80, d: 60, top: 0, bottom: -20 }, res: 0.2, ops: [],
  },
];
export const partById = (id: PartId) => PARTS.find((p) => p.id === id)!;
/** 零點在底面時，毛胚頂面有多高；其他零件的零點都在頂面附近，是 0 */
export const riseOf = (part: Part) => (part.setup?.zero.face === 'bottom' ? part.stock.top : 0);

/** 夾持高度：虎鉗鉗口頂面比毛胚底面高多少 */
export const GRIP = 4;
/** 虎鉗底座在毛胚底面下方多深；中間由墊塊撐著，鑽穿一點沒關係 */
export const BED = 10;
/** 毛胚底面到床台的距離 */
export const TABLE_DROP = 70;
export const viseWidth = ({ w }: Stock) => Math.max(70, Math.min(w + 4, 170));

/* ---------- 各零件的幾何 ---------- */

/** 圓角矩形。r 等於 hw 就是圓；turn 是轉幾度；top 是這一層的頂面 */
export interface Outline { hw: number; hh: number; r: number; depth: number; top?: number; turn?: number }
export const outline = (id: PartId): Outline | null =>
  id === 'testpiece' ? STEPS.square
  : id === 'maze' ? { hw: 45, hh: 45, r: 8, depth: 10.2 }
  : id === 'nameplate' ? { hw: 50, hh: 20, r: 4, depth: 6 }
  : null;

/** 圓菱方試切件的三層。菱形的尖角要離斜邊遠一點；圓形也轉 45°，才會從四個角的空地進刀 */
export const STEPS = {
  circle: { hw: 31, hh: 31, r: 31, top: 0, depth: 6, turn: 45 },
  diamond: { hw: 32, hh: 32, r: 0, top: -6, depth: 12, turn: 45 },
  square: { hw: 50, hh: 50, r: 0, top: -12, depth: 25.2 },
} satisfies Record<string, Outline>;
/** 方形前邊和左邊的 3° 斜邊 */
export const SLOPE = { tan: Math.tan((3 * Math.PI) / 180), top: -12, depth: 16 };
function stepZ(x: number, y: number): number {
  const { circle, diamond, square: { hw } } = STEPS;
  if (Math.hypot(x, y) <= circle.r) return 0;
  if ((Math.abs(x) + Math.abs(y)) / Math.SQRT2 <= diamond.hw) return -circle.depth;
  return x < (hw - y) * SLOPE.tan - hw || y < (x + hw) * SLOPE.tan - hw ? -SLOPE.depth : -diamond.depth;
}

const CORNERS = [[1, -1], [1, 1], [-1, 1], [-1, -1]] as const;
/** 用平刀銑出來的圓孔，從 top 到 z */
export interface Bore { x: number; y: number; d: number; top: number; z: number }
export const bores = (id: PartId): Bore[] => (id !== 'testpiece' ? [] : [
  { x: 0, y: 0, d: 20, top: 0, z: -25.2 },
  ...CORNERS.map(([x, y]) => ({ x: x * 35, y: y * 35, d: 14, top: -12, z: -18 })),
]);

/** 鑽的孔。top 是孔口的高度，z 是鑽尖 */
export interface Hole { x: number; y: number; d: number; top: number; z: number }
export function holes(part: Part): Hole[] {
  if (part.id === 'testpiece') return CORNERS.map(([x, y]) => ({ x: x * 35, y: y * 35, d: 6.6, top: -18, z: -25 - drillTip(6.6) }));
  if (part.id === 'maze') return [...CORNERS.map(([x, y]) => [x * 39.5, y * 39.5] as const), maze(part.seed!).goal].map(([x, y]) => ({ x, y, d: 4.3, top: 0, z: -10 - drillTip(4.3) }));
  return [];
}

type XY = [number, number];
export const MAZE = { n: 13, pitch: 5.5, width: 4, depth: 3.5 };
/** 第 seed 號迷宮：每一格都到得了，而且只有一條路。runs 是刀要走的路線，goal 是離起點（左前角）最遠的一格 */
export function maze(seed: number): { runs: XY[][]; goal: XY } {
  const { n, pitch } = MAZE, N = n * n, WAYS = [0, 1, 2, 3], step = [1, n, -1, -n];
  let a = seed | 0;
  const random = () => { // mulberry32：同一個編號每次都排出同一個迷宮
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  const go = (c: number, d: number) => { const q = c + step[d]!; return q < 0 || q >= N || (d % 2 === 0 && Math.floor(q / n) !== Math.floor(c / n)) ? -1 : q; };
  const at = (c: number): XY => [((c % n) - (n - 1) / 2) * pitch, (Math.floor(c / n) - (n - 1) / 2) * pitch];

  // 隨便挑一個還沒去過的鄰居往前挖，沒路就退回來
  const open = Array.from({ length: N }, () => [false, false, false, false]), far = Array<number>(N).fill(-1), trail = [0];
  far[0] = 0;
  const join = (c: number, d: number, on: boolean) => { const q = go(c, d); open[c]![d] = open[q]![(d + 2) % 4] = on; return q; };
  while (trail.length) {
    const c = trail.at(-1)!, ways = WAYS.filter((d) => far[go(c, d)] === -1);
    if (!ways.length) { trail.pop(); continue; }
    const q = join(c, ways[Math.floor(random() * ways.length)]!, true);
    far[q] = far[c]! + 1;
    trail.push(q);
  }
  const goal = at(far.indexOf(Math.max(...far)));

  // 拆成幾條一筆畫：從最近的死路或岔路出發，能直走就直走，走到沒有路為止
  const runs: XY[][] = [];
  for (let c = 0; ;) {
    const [x, y] = at(c), away = (q: number) => Math.hypot(at(q)[0] - x, at(q)[1] - y);
    const ends = open.flatMap((o, q) => (o.filter(Boolean).length % 2 ? [q] : []));
    if (!ends.length) return { runs, goal };
    c = ends.reduce((m, q) => (away(q) < away(m) ? q : m));
    const run = [at(c)];
    for (let d = -1; ;) {
      const now = open[c]![d] ? d : open[c]!.indexOf(true);
      if (now < 0) break;
      if (now === d) run.pop();
      c = join(c, now, false); d = now;
      run.push(at(c));
    }
    runs.push(run);
  }
}

export function engraving(id: PartId, text: [string, string]): Polyline[] {
  if (id === 'nameplate') return text[1].trim() ? [...textLines(text[0], 0, 5, 10, 84).lines, ...textLines(text[1], 0, -10, 5.5, 84).lines] : textLines(text[0], 0, 0, 16, 84).lines;
  return [];
}

/** 曲面模仁：沿對角線的 S 形落差，低側多一道圓弧溝 */
export function mouldZ(x: number, y: number): number {
  const u = (x - y) / Math.SQRT2;
  const t = Math.min(1, Math.max(0, (u + 14) / 28));
  return -6 * (1 - t * t * (3 - 2 * t)) - 3 * Math.exp(-(((u + 5) / 6) ** 2));
}

/** 理想成品的高度場，用來比對誤差 */
export function targetField(part: Part, text: [string, string]): Float32Array | null {
  if (part.id === 'custom') return null;
  const f = new Field(part.stock.w, part.stock.d, part.res, 0);
  const o = outline(part.id), wells = bores(part.id);
  for (let j = 0; j < f.ny; j++) for (let i = 0; i < f.nx; i++) {
    const x = f.x(i), y = f.y(j);
    let z = part.id === 'mould' ? mouldZ(x, y) : part.id === 'testpiece' ? stepZ(x, y) : 0;
    if (o) {
      const qx = Math.abs(x) - o.hw + o.r, qy = Math.abs(y) - o.hh + o.r;
      if (Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) > o.r + 1e-6) z = -o.depth;
    }
    for (const b of wells) if (Math.hypot(x - b.x, y - b.y) <= b.d / 2) z = Math.min(z, b.z);
    f.h[j * f.nx + i] = z;
  }
  if (part.id === 'maze') for (const run of maze(part.seed!).runs) for (let k = 1; k < run.length; k++)
    cut(f, { ...TOOLS[1]!, d: MAZE.width }, ...run[k - 1]!, -MAZE.depth, ...run[k]!, -MAZE.depth, 1);
  for (const p of holes(part)) cut(f, { ...TOOLS[5]!, d: p.d }, p.x, p.y, p.z, p.x, p.y, p.z, 1);
  const depth = part.ops.find((q) => q.kind === 'engrave')?.ap ?? 0;
  for (const line of engraving(part.id, text))
    for (let k = 1; k < line.length; k++)
      cut(f, TOOLS[7]!, line[k - 1]![0], line[k - 1]![1], -depth, line[k]![0], line[k]![1], -depth, 1);
  return f.h;
}
