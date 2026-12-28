/** 刀庫與材料。切削常數是教科書等級的估計值，只適合比較參數，不能拿來當真實機台的依據。 */

export type ToolType = 'face' | 'flat' | 'ball' | 'drill' | 'vee' | 'tap' | 'ream';

export interface Tool {
  id: number;
  type: ToolType;
  /** 直徑 */
  d: number;
  /** 刃數 */
  z: number;
  /** 刃長 */
  flute: number;
  /** 伸出刀把的長度 */
  out: number;
  /** 計算撓曲用的懸伸長度；頸部縮小的微型刀具比 out 短 */
  reach: number;
  /** 刀底外緣的圓角半徑，圓鼻刀才有 */
  cr?: number;
  /** 尖端的全角，沒寫就是鑽頭 118°、雕刻刀 90° */
  angle?: number;
}

export const TOOLS: Tool[] = [
  { id: 1, type: 'face', d: 50, z: 4, flute: 8, out: 42, reach: 42 },
  { id: 2, type: 'flat', d: 10, z: 3, flute: 30, out: 36, reach: 36 },
  { id: 3, type: 'flat', d: 6, z: 3, flute: 18, out: 24, reach: 24 },
  { id: 4, type: 'ball', d: 6, z: 2, flute: 14, out: 30, reach: 24 },
  { id: 5, type: 'ball', d: 10, z: 2, flute: 20, out: 36, reach: 36 },
  { id: 6, type: 'drill', d: 6.6, z: 2, flute: 45, out: 55, reach: 55 },
  { id: 7, type: 'drill', d: 4.3, z: 2, flute: 30, out: 38, reach: 38 },
  { id: 8, type: 'vee', d: 6, z: 2, flute: 3, out: 25, reach: 25 },
  { id: 9, type: 'flat', d: 1, z: 2, flute: 3, out: 20, reach: 4 },
  { id: 10, type: 'flat', d: 4, z: 3, flute: 12, out: 20, reach: 20 },
];

const TYPE_NAME: Record<ToolType, string> = { face: '面銑刀', flat: '平刀', ball: '球刀', drill: '鑽頭', vee: '雕刻刀', tap: '絲攻', ream: '鉸刀' };
const short = (v: number) => String(Number(v.toFixed(3)));
export const tipAngle = (t: Tool) => t.angle ?? (t.type === 'drill' ? 118 : 90);
export function toolName(t: Tool): string {
  if (t.cr && t.type === 'flat') return `Ø${short(t.d)} R${short(t.cr)} 圓鼻刀`;
  const pointed = t.type === 'vee' || (t.type === 'drill' && tipAngle(t) !== 118);
  return `Ø${short(t.d)} ${pointed ? `${short(tipAngle(t))}° ` : ''}${TYPE_NAME[t.type]}`;
}

/** 只知道種類和直徑的時候，刃長、伸出這些先用常見的比例；刀庫有一樣的就用刀庫的 */
export function usual(id: number, type: ToolType, d: number, more: Pick<Partial<Tool>, 'cr' | 'angle' | 'z'> = {}): Tool {
  const own = Object.fromEntries(Object.entries(more).filter(([, v]) => v !== undefined));
  const like = TOOLS.find((t) => t.type === type && Math.abs(t.d - d) < 0.03);
  if (like) return { ...like, d, ...own, id };
  const half = (v: number) => Math.max(0.5, Math.round(v * 2) / 2);
  const flute = half({ face: 8, flat: 3 * d, ball: 2 * d, drill: 7 * d, vee: d / 2, tap: 2.5 * d, ream: 4 * d }[type]);
  const out = type === 'face' ? 42 : Math.max(20, half(flute + (type === 'drill' ? 10 : 6)));
  const z = type === 'face' ? (d < 40 ? 3 : 4) : type === 'flat' ? (d < 3 ? 2 : d > 12 ? 4 : 3) : type === 'ream' ? 6 : type === 'tap' ? 3 : 2;
  return { id, type, d, z, flute, out, reach: d < 3 ? Math.min(out, flute + 1) : out, ...own };
}

/** 刀把（簡化成圓柱）的半徑 */
export const holderRadius = (t: Tool) => (t.type === 'face' ? 20 : 16);
export const HOLDER_LENGTH = 58;

const TAN_DRILL = Math.tan((31 * Math.PI) / 180); // 118° 鑽尖

/** 刀具底部輪廓：離軸心 r 處比刀尖高多少 */
export function profile(t: Tool, r: number): number {
  const R = t.d / 2;
  switch (t.type) {
    case 'ball': return R - Math.sqrt(Math.max(0, R * R - r * r));
    case 'drill': return r * (t.angle === undefined ? TAN_DRILL : rise(t.angle));
    case 'vee': return Math.max(0, r - 0.05) * (t.angle === undefined ? 1 : rise(t.angle));
    default: {
      const c = Math.min(t.cr ?? 0, R), q = r - R + c;
      return q > 0 ? c - Math.sqrt(Math.max(0, c * c - q * q)) : 0;
    }
  }
}
/** 尖端每往外 1 mm 高多少 */
const rise = (angle: number) => Math.tan(((180 - angle) * Math.PI) / 360);
/** 鑽尖或刀尖有多高 */
export const tipHeight = (t: Tool) => (t.type === 'drill' || t.type === 'vee' ? (t.d / 2) * rise(tipAngle(t)) : t.type === 'ball' ? t.d / 2 : 0);
export const drillTip = (d: number) => (d / 2) * TAN_DRILL;

export interface Material {
  name: string;
  /** 比切削力 N/mm² */
  kc: number;
  /** 碳化鎢刀具的切削速度上限 m/min */
  vc: number;
  /** 每刃進給上限 ÷ 刀徑 */
  fz: number;
  color: number;
  metal: number;
}

export const MATERIALS = {
  al6061: { name: '6061 鋁', kc: 750, vc: 500, fz: 0.012, color: 0xaeb8c0, metal: 0.75 },
  s45c: { name: 'S45C 中碳鋼', kc: 2000, vc: 180, fz: 0.007, color: 0x9aa3ab, metal: 0.8 },
  sus316: { name: '316L 不鏽鋼', kc: 2300, vc: 110, fz: 0.006, color: 0xb4b7b9, metal: 0.8 },
  nickel: { name: '純鎳', kc: 2400, vc: 70, fz: 0.006, color: 0xc4bba9, metal: 0.8 },
  peek: { name: 'PEEK', kc: 250, vc: 300, fz: 0.014, color: 0xcdb994, metal: 0.05 },
} satisfies Record<string, Material>;
export type MaterialId = keyof typeof MATERIALS;

export const MACHINE = {
  spindleMax: 12000,
  spindleKw: 5.5,
  rapid: 20000,
  accel: 2000,
  toolChange: 8,
  x: 250,
  y: 150,
  zTop: 200,
};

/** 每刃（鑽頭為每轉）進給上限 */
export const feedLimit = (t: Tool, m: Material) =>
  t.type === 'drill' ? m.fz * t.d * 2 : m.fz * Math.min(t.d, 14);

/** 容許的刀尖偏擺，小刀更嚴格 */
export const deflectionLimit = (t: Tool) => Math.min(0.03, 0.01 * t.d);

/** 平均切削力（N）造成的刀尖偏擺（mm），把刀具當成懸臂樑，E = 600 GPa */
export function deflection(t: Tool, force: number): number {
  const de = 0.8 * t.d;
  return (force * t.reach ** 3) / (3 * 600000 * ((Math.PI * de ** 4) / 64));
}

/** 球刀相鄰兩刀之間的理論殘留高度 */
export const scallop = (d: number, ae: number) => d / 2 - Math.sqrt(Math.max(0, (d / 2) ** 2 - (ae / 2) ** 2));
