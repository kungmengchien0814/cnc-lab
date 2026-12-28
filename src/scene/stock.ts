import * as THREE from 'three';
import { cut, Field } from '../core/field.ts';
import type { Part } from '../core/parts.ts';
import { deviation, type Result } from '../core/simulate.ts';
import { MATERIALS, type Tool } from '../core/tools.ts';
import { opColor } from '../ui/colors.ts';

export type Paint = 'metal' | 'op' | 'error';

/** 播放用的毛胚：沿著模擬結果一段一段切，並更新 3D 網格 */
export class Stock {
  readonly root = new THREE.Group();
  at = 0;
  private field!: Field;
  private part!: Part;
  private result!: Result;
  private tools = new Map<number, Tool>();
  private top!: THREE.BufferGeometry;
  private side!: THREE.BufferGeometry;
  // 頂點顏色的第四個數字是透明度：切穿的地方是 0，看得到下面
  private mat = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, alphaTest: 0.01 });
  private sideMat = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide });
  private dirty = { i0: 1e9, i1: -1, j0: 1e9, j1: -1 };
  private paint: Paint = 'metal';
  private base = new THREE.Color();

  load(part: Part, result: Result) {
    this.part = part; this.result = result;
    this.tools = new Map(result.tools.map((t) => [t.id, t]));
    const { w, d, top, bottom, cx = 0, cy = 0 } = part.stock, f = (this.field = new Field(w, d, part.res, top, cx, cy));
    this.root.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    this.root.clear();
    const { nx, ny } = f, n = nx * ny;
    const pos = new Float32Array(n * 3), idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
    for (let j = 0, k = 0; j < ny; j++) for (let i = 0; i < nx; i++, k++) { pos[k * 3] = f.x(i); pos[k * 3 + 1] = f.y(j); }
    for (let j = 0, q = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i;
      idx.set([a, a + 1, a + nx + 1, a, a + nx + 1, a + nx], q); q += 6;
    }
    const g = (this.top = new THREE.BufferGeometry());
    for (const [name, arr, size] of [['position', pos, 3], ['normal', new Float32Array(n * 3), 3], ['color', new Float32Array(n * 4), 4]] as const)
      g.setAttribute(name, new THREE.BufferAttribute(arr, size).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(new THREE.BufferAttribute(idx, 1).setUsage(THREE.DynamicDrawUsage));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, cy, (top + bottom) / 2), Math.hypot(w, d, top - bottom));

    // 四周側面：每個邊界格點一上一下
    const ring = this.ring(), sp = new Float32Array(ring.length * 6), sn = new Float32Array(ring.length * 6), si: number[] = [];
    ring.forEach(([k, ex, ey], q) => {
      const x = pos[k * 3]!, y = pos[k * 3 + 1]!;
      sp.set([x, y, top, x, y, bottom], q * 6);
      sn.set([ex, ey, 0, ex, ey, 0], q * 6);
      if (q && ring[q - 1]![1] === ex && ring[q - 1]![2] === ey) si.push(q * 2 - 2, q * 2 - 1, q * 2, q * 2, q * 2 - 1, q * 2 + 1);
    });
    const s = (this.side = new THREE.BufferGeometry());
    s.setAttribute('position', new THREE.BufferAttribute(sp, 3).setUsage(THREE.DynamicDrawUsage));
    s.setAttribute('normal', new THREE.BufferAttribute(sn, 3));
    s.setIndex(si);
    s.boundingSphere = g.boundingSphere;

    const m = MATERIALS[part.material];
    this.base.set(m.color);
    this.sideMat.metalness = m.metal; this.sideMat.roughness = 0.45;
    this.finish();
    this.sideMat.color.copy(this.base).multiplyScalar(0.8);
    const a = new THREE.Mesh(g, this.mat), b = new THREE.Mesh(s, this.sideMat);
    a.receiveShadow = b.receiveShadow = b.castShadow = true;
    this.root.add(a, b);
    this.restore(0);
    this.refresh();
  }

  private ring(): [number, number, number][] {
    const { nx, ny } = this.field, r: [number, number, number][] = [];
    for (let i = 0; i < nx; i++) r.push([i, 0, -1]);
    for (let j = 0; j < ny; j++) r.push([j * nx + nx - 1, 1, 0]);
    for (let i = nx - 1; i >= 0; i--) r.push([(ny - 1) * nx + i, 0, 1]);
    for (let j = ny - 1; j >= 0; j--) r.push([j * nx, -1, 0]);
    return r;
  }

  private restore(k: number) {
    const s = this.result.snapshots[k]!;
    this.field.h.set(s.h); this.field.by.set(s.by);
    this.at = s.at;
    this.dirty = { i0: 0, i1: this.field.nx - 1, j0: 0, j1: this.field.ny - 1 };
  }

  /** 只記下著色方式，等下次載入零件時套用 */
  usePaint(p: Paint) { this.paint = p; }
  setPaint(p: Paint) {
    this.paint = p;
    this.finish();
    this.dirty = { i0: 0, i1: this.field.nx - 1, j0: 0, j1: this.field.ny - 1 };
    this.refresh();
  }

  private finish() {
    const metal = this.paint === 'metal';
    this.mat.metalness = metal ? MATERIALS[this.part.material].metal : 0.1;
    this.mat.roughness = metal ? 0.4 : 0.65;
  }

  /** 切到第 n 段為止；往回拉或跳太遠時從最近的存檔點重切 */
  goto(n: number) {
    if (n === this.at) return;
    const snaps = this.result.snapshots;
    let k = snaps.length - 1;
    while (k > 0 && snaps[k]!.at > n) k--;
    if (n < this.at || snaps[k]!.at > this.at) this.restore(k);
    const c = this.result.chunks, dirty = this.dirty;
    for (let q = this.at; q < n; q++) {
      const t = this.tools.get(c.tool[q]!), o = q * 6, p = c.p;
      if (!t || Math.min(p[o + 2]!, p[o + 5]!) > this.part.stock.top + 0.01) continue;
      const r = cut(this.field, t, p[o]!, p[o + 1]!, p[o + 2]!, p[o + 3]!, p[o + 4]!, p[o + 5]!, Math.min(255, c.op[q] || 1));
      if (r.volume <= 0) continue;
      dirty.i0 = Math.min(dirty.i0, r.i0); dirty.i1 = Math.max(dirty.i1, r.i1);
      dirty.j0 = Math.min(dirty.j0, r.j0); dirty.j1 = Math.max(dirty.j1, r.j1);
    }
    this.at = n;
    this.refresh();
  }

  private refresh() {
    const f = this.field, { nx, ny, h, by, res } = f, D = this.dirty, pad = 5;
    if (D.i1 < 0) return;
    const i0 = Math.max(0, D.i0 - pad), i1 = Math.min(nx - 1, D.i1 + pad), j0 = Math.max(0, D.j0 - pad), j1 = Math.min(ny - 1, D.j1 + pad);
    this.dirty = { i0: 1e9, i1: -1, j0: 1e9, j1: -1 };
    const P = this.top.getAttribute('position') as THREE.BufferAttribute, N = this.top.getAttribute('normal') as THREE.BufferAttribute, C = this.top.getAttribute('color') as THREE.BufferAttribute;
    const p = P.array as Float32Array, nn = N.array as Float32Array, cc = C.array as Float32Array;
    const { bottom } = this.part.stock, target = this.result.target, ops = Array.from({ length: 9 }, (_, k) => new THREE.Color(k ? opColor(k) : '#aeb6bc'));
    const ok = new THREE.Color('#9fb0a8'), over = new THREE.Color('#d0342c'), left = new THREE.Color('#2b6fd0'), tmp = new THREE.Color();
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = j * nx + i, z = h[k]!, through = z < bottom + 1e-3;
      p[k * 3 + 2] = through ? bottom : z;
      const l = h[i > 0 ? k - 1 : k]!, r = h[i < nx - 1 ? k + 1 : k]!, d = h[j > 0 ? k - nx : k]!, u = h[j < ny - 1 ? k + nx : k]!;
      let ax = (l - r) / (2 * res), ay = (d - u) / (2 * res);
      if (ax * ax + ay * ay > 4 && i > 2 && j > 2 && i < nx - 3 && j < ny - 3) {
        // 陡壁用較大範圍的平均斜率，圓角才不會出現格點條紋
        ax = ay = 0;
        for (let b = -3; b <= 3; b++) for (let a = -3; a <= 3; a++) { const z1 = h[k + b * nx + a]!; ax -= a * z1; ay -= b * z1; }
        const g = 6 / Math.max(1e-6, Math.hypot(ax, ay));
        ax *= g; ay *= g;
      }
      const q = 1 / Math.sqrt(ax * ax + ay * ay + 1);
      nn[k * 3] = ax * q; nn[k * 3 + 1] = ay * q; nn[k * 3 + 2] = q;
      if (this.paint === 'error' && target) {
        const e = deviation(h, target, nx, k), a = Math.min(1, Math.max(0, (Math.abs(e) - 0.01) / 0.09));
        tmp.copy(ok).lerp(e < 0 ? over : left, a);
      } else if (this.paint === 'op') tmp.copy(ops[by[k]! ? ((by[k]! - 1) % 8) + 1 : 0]!);
      else tmp.copy(this.base).multiplyScalar(by[k] ? 1 : 0.72);
      // 凹處加深，讓窄溝和孔看得出深度
      const dip = (s: number) => {
        const avg = (h[i >= s ? k - s : k]! + h[i < nx - s ? k + s : k]! + h[j >= s ? k - s * nx : k]! + h[j < ny - s ? k + s * nx : k]!) / 4;
        return Math.min(1, Math.max(0, (avg - z) / (s * res)));
      };
      const shade = 1 - 0.78 * Math.max(dip(2), dip(5));
      cc[k * 4] = tmp.r * shade; cc[k * 4 + 1] = tmp.g * shade; cc[k * 4 + 2] = tmp.b * shade; cc[k * 4 + 3] = through ? 0 : 1;
    }
    for (const a of [P, N, C]) { a.addUpdateRange(j0 * nx * a.itemSize, (j1 - j0 + 1) * nx * a.itemSize); a.needsUpdate = true; }
    // 每一格是兩個三角形，對角線沿著比較平的方向拆，斜的壁面才不會像搓衣板
    const I = this.top.getIndex()!, id = I.array as Uint32Array;
    let q0 = Infinity, q1 = -1;
    for (let j = j0; j <= Math.min(j1, ny - 2); j++) for (let i = i0; i <= Math.min(i1, nx - 2); i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1, q = (j * (nx - 1) + i) * 6, flip = Math.abs(h[a]! - h[d]!) > Math.abs(h[b]! - h[c]!);
      if ((id[q + 2] === c) === flip) continue;
      id[q + 2] = flip ? c : d; id[q + 3] = flip ? b : a;
      if (q < q0) q0 = q;
      if (q > q1) q1 = q;
    }
    if (q1 >= 0) { I.addUpdateRange(q0, q1 - q0 + 6); I.needsUpdate = true; }
    const S = this.side.getAttribute('position') as THREE.BufferAttribute;
    this.ring().forEach(([k], q) => { (S.array as Float32Array)[q * 6 + 2] = Math.max(h[k]!, bottom); });
    S.needsUpdate = true;
  }
}
