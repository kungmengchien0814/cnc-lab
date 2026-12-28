import { profile, type Tool } from './tools.ts';

/** 高度場毛胚：每個格點記錄目前的材料高度，以及最後切到它的工序編號（0 = 還沒切）。 */
export class Field {
  readonly nx: number;
  readonly ny: number;
  readonly h: Float32Array;
  readonly by: Uint8Array;
  readonly w: number;
  readonly d: number;
  readonly res: number;
  readonly cx: number;
  readonly cy: number;

  constructor(w: number, d: number, res: number, top: number, cx = 0, cy = 0) {
    this.w = w; this.d = d; this.res = res; this.cx = cx; this.cy = cy;
    this.nx = Math.round(w / res) + 1;
    this.ny = Math.round(d / res) + 1;
    this.h = new Float32Array(this.nx * this.ny).fill(top);
    this.by = new Uint8Array(this.nx * this.ny);
  }
  x(i: number) { return this.cx - this.w / 2 + i * this.res; }
  y(j: number) { return this.cy - this.d / 2 + j * this.res; }
}

export interface CutResult {
  /** 切掉的體積 mm³ */
  volume: number;
  i0: number; i1: number; j0: number; j1: number;
}
const out: CutResult = { volume: 0, i0: 0, i1: -1, j0: 0, j1: -1 };

/**
 * 刀具沿直線掃過毛胚。平刀與球刀用掃掠體的解析解，斜線也準確；
 * 鑽頭與雕刻刀在斜線上取最近點近似。回傳的物件會重複使用。
 */
export function cut(f: Field, t: Tool, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, op: number): CutResult {
  const R = t.d / 2, { nx, ny, res, h, by } = f;
  const ox = f.x(0), oy = f.y(0);
  const i0 = Math.max(0, Math.ceil((Math.min(x0, x1) - R - ox) / res));
  const i1 = Math.min(nx - 1, Math.floor((Math.max(x0, x1) + R - ox) / res));
  const j0 = Math.max(0, Math.ceil((Math.min(y0, y1) - R - oy) / res));
  const j1 = Math.min(ny - 1, Math.floor((Math.max(y0, y1) + R - oy) / res));
  out.volume = 0; out.i0 = i0; out.i1 = i1; out.j0 = j0; out.j1 = j1;
  if (i1 < i0 || j1 < j0) return out;

  const len = Math.hypot(x1 - x0, y1 - y0);
  const ux = len > 1e-9 ? (x1 - x0) / len : 1, uy = len > 1e-9 ? (y1 - y0) / len : 0;
  const slope = len > 1e-9 ? (z1 - z0) / len : 0;
  const zEnd = Math.min(z0, z1), R2 = R * R + 1e-9;
  const ball = t.type === 'ball', flat = !ball && t.type !== 'drill' && t.type !== 'vee' && !t.cr;
  const lead = ball ? -slope / Math.sqrt(1 + slope * slope) : 0;
  let removed = 0;

  for (let j = j0; j <= j1; j++) {
    const py = oy + j * res - y0;
    for (let i = i0; i <= i1; i++) {
      const px = ox + i * res - x0;
      const a = px * ux + py * uy, c = px * uy - py * ux;
      const r2 = R2 - c * c;
      if (r2 < 0) continue;
      const half = Math.sqrt(r2);
      if (a + half < 0 || a - half > len) continue;
      let z: number;
      if (len <= 1e-9) z = zEnd + (flat ? 0 : profile(t, Math.sqrt(a * a + c * c)));
      else if (flat) {
        const u = slope < 0 ? Math.min(len, a + half) : slope > 0 ? Math.max(0, a - half) : 0;
        z = z0 + slope * u;
      } else {
        const u = Math.min(len, Math.max(0, a + lead * half));
        const r = Math.sqrt(c * c + (a - u) * (a - u));
        if (r > R + 1e-6) continue;
        z = z0 + slope * u + profile(t, r);
      }
      const k = j * nx + i, old = h[k]!;
      if (z < old - 1e-5) {
        removed += old - z;
        h[k] = z; by[k] = op;
      }
    }
  }
  out.volume = removed * res * res;
  return out;
}

/** 半徑 r 內（刀把或夾具檢查用，隔格取樣）的最高材料 */
export function highest(f: Field, x: number, y: number, r: number): number {
  const s = Math.max(1, Math.round(r / f.res / 8));
  const i0 = Math.max(0, Math.ceil((x - r - f.x(0)) / f.res)), i1 = Math.min(f.nx - 1, Math.floor((x + r - f.x(0)) / f.res));
  const j0 = Math.max(0, Math.ceil((y - r - f.y(0)) / f.res)), j1 = Math.min(f.ny - 1, Math.floor((y + r - f.y(0)) / f.res));
  let m = -Infinity;
  for (let j = j0; j <= j1; j += s) for (let i = i0; i <= i1; i += s)
    if ((f.x(i) - x) ** 2 + (f.y(j) - y) ** 2 <= r * r) m = Math.max(m, f.h[j * f.nx + i]!);
  return m;
}
