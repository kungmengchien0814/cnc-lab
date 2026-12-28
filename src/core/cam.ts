import { bores, engraving, holes, maze, MAZE, mouldZ, outline, SLOPE, STEPS, type Op, type Outline, type Part } from './parts.ts';
import { profile, tipAngle, TOOLS, type MaterialId, type Tool, type ToolType } from './tools.ts';

const CLEAR = 20; // 換位置時的安全高度
const NEAR = 2; // 接近工件時的高度

const num = (v: number) => {
  const s = (Math.round(v * 1000) / 1000).toFixed(3).replace(/0+$/, '');
  return s === '-0.' ? '0.' : s; // 保留小數點，Fanuc 系統沒有小數點會當成 µm
};

/** 只輸出有變動的字，寫出精簡的 G 碼 */
class Writer {
  lines: string[] = ['%', 'O1000'];
  private x = NaN; private y = NaN; private z = NaN; private g = -1; private f = NaN; private n = 0;
  raw(s: string) { this.lines.push(s); }
  block(s: string) { this.n += 10; this.lines.push(`N${this.n} ${s}`); }
  reset() { this.x = this.y = this.z = NaN; this.g = -1; this.f = NaN; }
  private go(g: number, p: { x?: number; y?: number; z?: number }, extra = '', f?: number) {
    const w: string[] = [];
    if (p.x !== undefined && num(p.x) !== num(this.x)) { w.push('X' + num(p.x)); this.x = p.x; }
    if (p.y !== undefined && num(p.y) !== num(this.y)) { w.push('Y' + num(p.y)); this.y = p.y; }
    if (p.z !== undefined && num(p.z) !== num(this.z)) { w.push('Z' + num(p.z)); this.z = p.z; }
    if (!w.length) return;
    if (extra) w.push(extra);
    if (f !== undefined && f !== this.f) { w.push('F' + Math.round(f)); this.f = f; }
    if (g !== this.g) { w.unshift('G' + g); this.g = g; }
    this.block(w.join(' '));
  }
  rapid(p: { x?: number; y?: number; z?: number }) { this.go(0, p); }
  feed(p: { x?: number; y?: number; z?: number }, f: number) { this.go(1, p, '', f); }
  /** 圓弧，i、j 為圓心相對起點。終點等於起點就是一整圈，加上 z 就是螺旋 */
  arc(cw: boolean, x: number, y: number, i: number, j: number, f: number, z?: number) {
    if (num(x) === num(this.x) && num(y) === num(this.y)) this.x = this.y = NaN; // 整圈也寫出終點，Grbl 才收
    this.go(cw ? 2 : 3, { x, y, ...(z !== undefined && { z }) }, `I${num(i)} J${num(j)}`, f);
  }
}

const layers = (top: number, bottom: number, ap: number) => {
  const n = Math.max(1, Math.ceil((top - bottom) / Math.max(ap, 0.01) - 1e-6));
  return Array.from({ length: n }, (_, k) => top + ((bottom - top) * (k + 1)) / n);
};

function face(w: Writer, part: Part, op: Op, t: Tool) {
  const R = t.d / 2, { w: W, d: D, top } = part.stock, x = W / 2 + R + 3;
  const ae = Math.min(op.ae, t.d * 0.95);
  for (const z of layers(top, 0, op.ap)) {
    let side = -1, y = -D / 2 - R + ae;
    w.rapid({ x: side * x, y }); w.rapid({ z: z + NEAR }); w.feed({ z }, op.f);
    for (;;) {
      side = -side;
      w.feed({ x: side * x }, op.f);
      if (y + R >= D / 2) break;
      y = Math.min(y + ae, D / 2 - R + Math.min(ae, R));
      w.feed({ y }, op.f);
    }
    w.rapid({ z: CLEAR });
  }
}

/** 外形：順銑（從上方看順時針），圓弧進退刀。allows 是由外往內每一圈留多少 */
function contour(w: Writer, o: Outline, op: Op, t: Tool, allows = [op.allow]) {
  const top = o.top ?? 0, a = ((o.turn ?? 0) * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), L = 4;
  const at = (x: number, y: number) => ({ x: x * c - y * s, y: x * s + y * c });
  const arc = (cw: boolean, x: number, y: number, i: number, j: number) => { const p = at(x, y), q = at(i, j); w.arc(cw, p.x, p.y, q.x, q.y, op.f); };
  w.rapid(at(-(o.hw + t.d / 2 + allows[0]!) - L, -L)); w.rapid({ z: NEAR });
  for (const allow of allows) {
    const off = t.d / 2 + allow, X = o.hw + off, Y = o.hh + off, r = o.r + off;
    for (const z of layers(top, -o.depth, op.ap)) {
      w.rapid(at(-X - L, -L));
      w.feed({ z }, op.f);
      arc(false, -X, 0, 0, L);
      w.feed(at(-X, Y - r), op.f); arc(true, -X + r, Y, r, 0);
      w.feed(at(X - r, Y), op.f); arc(true, X, Y - r, 0, -r);
      w.feed(at(X, -Y + r), op.f); arc(true, X - r, -Y, -r, 0);
      w.feed(at(-X + r, -Y), op.f); arc(true, -X, -Y + r, 0, r);
      w.feed(at(-X, 0), op.f);
      arc(false, -X - L, L, -L, 0);
    }
  }
  w.rapid({ z: CLEAR });
}

/** 試切件的 3° 斜邊：前邊和左邊各一刀，順銑 */
function slope(w: Writer, part: Part, op: Op, t: Tool) {
  const off = t.d / 2 + op.allow, { hw } = STEPS.square, E = part.stock.w / 2 + t.d / 2 + 3, c = 1 / Math.hypot(1, SLOPE.tan);
  // 刀心線是斜邊往外平移一個刀半徑
  const edge = (u: number) => (u + hw) * SLOPE.tan - hw - off / c;
  for (const [x0, y0, x1, y1] of [[E, edge(E), -E, edge(-E)], [edge(E), -E, edge(-E), E]] as const) {
    w.rapid({ x: x0, y: y0 });
    for (const z of layers(SLOPE.top, -SLOPE.depth, op.ap)) {
      w.rapid({ z: NEAR }); w.rapid({ x: x0, y: y0 }); w.rapid({ z });
      w.feed({ x: x1, y: y1 }, op.f);
    }
    w.rapid({ z: CLEAR });
  }
}

/** 試切件粗銑：四個角用 45° 斜線往菱形靠，再繞著圓形，最後走方形外圍 */
function steps(w: Writer, part: Part, op: Op, t: Tool) {
  const R = t.d / 2, half = part.stock.w / 2, E = half + R + 1, ae = Math.min(op.ae, t.d * 0.95), { circle, diamond, square } = STEPS;
  /** 從 a 到 b 每刀不超過 ae */
  const spread = (a: number, b: number) => { const n = Math.max(1, Math.ceil((a - b) / ae - 1e-6)); return Array.from({ length: n + 1 }, (_, k) => a + ((b - a) * k) / n); };
  const lines = spread(half * Math.SQRT2 + R - ae, diamond.hw + op.allow + R);
  for (let q = 0; q < 4; q++) {
    const c = [1, 0, -1, 0][q]!, s = [0, 1, 0, -1][q]!;
    /** 離中心 u 的斜線和毛胚外圍的兩個交點 */
    const end = (u: number, side: number) => { const v = u * Math.SQRT2 - E, x = side ? v : E, y = side ? E : v; return { x: x * c - y * s, y: x * s + y * c }; };
    for (const z of layers(0, -diamond.depth, op.ap)) {
      w.rapid({ z: NEAR }); w.rapid(end(lines[0]!, 0)); w.rapid({ z });
      lines.forEach((u, k) => { w.feed(end(u, k % 2), op.f); w.feed(end(u, (k + 1) % 2), op.f); });
    }
  }
  w.rapid({ z: NEAR });
  contour(w, circle, op, t, spread((diamond.hw + op.allow) * Math.SQRT2 - circle.r - ae, op.allow));
  contour(w, square, op, t);
}

/** 銑圓孔：螺旋往下，孔壁留一點，到底再整圈修一次 */
function bore(w: Writer, part: Part, op: Op, t: Tool) {
  const R = t.d / 2;
  for (const { x, y, d, top, z: bottom } of bores(part.id)) {
    const out = d / 2 - R, last = Math.max(0.1, out - op.allow), first = Math.min(last, R * 0.9), n = Math.ceil((last - first) / (R * 1.6) - 1e-6);
    for (let k = 0; k <= n; k++) {
      const r = first + ((last - first) * k) / Math.max(1, n);
      w.rapid({ x: x + r, y }); w.rapid({ z: top + 0.5 });
      for (const z of layers(top + 0.5, bottom, op.ap)) w.arc(false, x + r, y, -r, 0, op.f, z);
      w.arc(false, x + r, y, -r, 0, op.f);
      if (k === n) { w.feed({ x: x + out }, op.f); w.arc(false, x + out, y, -out, 0, op.f); }
      w.feed({ x: x + Math.max(0, r - 0.5) }, op.f);
      w.rapid({ z: NEAR });
    }
  }
  w.rapid({ z: CLEAR });
}

function drill(w: Writer, part: Part, op: Op) {
  holes(part).forEach((h, k) =>
    w.block(k === 0
      ? `G98 G83 X${num(h.x)} Y${num(h.y)} Z${num(h.z)} R${num(h.top + NEAR)} Q${num(op.ap)} F${Math.round(op.f)}`
      : `X${num(h.x)} Y${num(h.y)}`));
  w.block('G80');
  w.reset();
}

/** 迷宮：一層一層沿著溝走，每條路線來回斜著下刀 */
function grooves(w: Writer, part: Part, op: Op) {
  const { runs } = maze(part.seed!);
  let above = 0;
  for (const z of layers(0, -MAZE.depth, op.ap)) {
    for (const run of runs) {
      const [[ax, ay], [bx, by]] = run as [[number, number], [number, number]];
      w.rapid({ x: ax, y: ay }); w.rapid({ z: above + 0.2 });
      w.feed({ z: above }, op.f / 2);
      w.feed({ x: bx, y: by, z: (above + z) / 2 }, op.f);
      w.feed({ x: ax, y: ay, z }, op.f);
      for (const [x, y] of run.slice(1)) w.feed({ x, y }, op.f);
      w.rapid({ z: 1 });
    }
    above = z;
  }
  w.rapid({ z: CLEAR });
}

function engrave(w: Writer, part: Part, op: Op, text: [string, string]) {
  for (const line of engraving(part.id, text)) {
    w.rapid({ x: line[0]![0], y: line[0]![1] }); w.rapid({ z: 1 });
    w.feed({ z: -op.ap }, op.f / 2);
    for (const [x, y] of line.slice(1)) w.feed({ x, y }, op.f);
    w.rapid({ z: 1 });
  }
  w.rapid({ z: CLEAR });
}

/** 刀具放在 (x, y) 時不會過切曲面的最低刀尖高度 */
function dropCutter(t: Tool, allow: number) {
  const R = t.d / 2 + allow, pts: [number, number, number][] = [[0, 0, 0]];
  for (let a = 1; a <= 10; a++) for (let b = 0; b < 28; b++) {
    const r = (R * a) / 10, th = (b * Math.PI) / 14;
    pts.push([r * Math.cos(th), r * Math.sin(th), profile(t, Math.min(r, t.d / 2))]);
  }
  return (x: number, y: number) => {
    let z = -Infinity;
    for (const [dx, dy, p] of pts) z = Math.max(z, mouldZ(x + dx, y + dy) - p);
    return z + allow;
  };
}

/** 掃描線：以 angle 旋轉、間距 ae，裁切在外擴 m 的矩形內，方向交替 */
function scanLines(W: number, D: number, m: number, ae: number, angle: number): [number, number, number, number][] {
  const c = Math.cos((angle * Math.PI) / 180), s = Math.sin((angle * Math.PI) / 180);
  const hx = W / 2 + m, hy = D / 2 + m, span = Math.abs(s) * hx + Math.abs(c) * hy;
  const n = Math.ceil((2 * span) / Math.max(ae, 0.02)), res: [number, number, number, number][] = [];
  for (let k = 0; k <= n; k++) {
    const v = -span + (2 * span * k) / n;
    let a = -1e9, b = 1e9;
    for (const [p, q, h] of [[-s * v, c, hx], [c * v, s, hy]] as const) {
      if (Math.abs(q) < 1e-9) { if (Math.abs(p) > h) { a = 1; b = 0; } continue; }
      const t0 = (-h - p) / q, t1 = (h - p) / q;
      a = Math.max(a, Math.min(t0, t1)); b = Math.min(b, Math.max(t0, t1));
    }
    if (b - a < 0.05) continue;
    const A: [number, number] = [c * a - s * v, s * a + c * v], B: [number, number] = [c * b - s * v, s * b + c * v];
    res.push(res.length % 2 ? [...B, ...A] : [...A, ...B]);
  }
  return res;
}

type P3 = [number, number, number];
/** 去掉幾乎在同一直線上的點，誤差 tol 以內 */
function thin(p: P3[], tol = 0.003): P3[] {
  const res: P3[] = [p[0]!];
  let a = 0;
  for (let b = 2; b < p.length; b++) {
    const [ax, ay, az] = p[a]!, [bx, by, bz] = p[b]!, L = Math.hypot(bx - ax, by - ay) || 1;
    for (let k = a + 1; k < b; k++) {
      const u = Math.hypot(p[k]![0] - ax, p[k]![1] - ay) / L;
      if (Math.abs(az + (bz - az) * u - p[k]![2]) > tol) { a = b - 1; res.push(p[a]!); break; }
    }
  }
  res.push(p[p.length - 1]!);
  return res;
}
const sample = (x0: number, y0: number, x1: number, y1: number, step: number, z: (x: number, y: number) => number): P3[] => {
  const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
  return Array.from({ length: n + 1 }, (_, k) => {
    const x = x0 + ((x1 - x0) * k) / n, y = y0 + ((y1 - y0) * k) / n;
    return [x, y, z(x, y)];
  });
};

/** 曲面粗銑：一層一層往下，每層只切還有餘料的地方 */
function rough(w: Writer, part: Part, op: Op, t: Tool) {
  const { w: W, d: D, top } = part.stock, safe = dropCutter(t, op.allow), R = t.d / 2;
  const lines = scanLines(W, D, R + 1, Math.min(op.ae, t.d * 0.95), 0);
  let above = top;
  for (const level of layers(top, -9, op.ap)) {
    for (const [x0, y0, x1, y1] of lines) {
      if (Math.abs(y0) > D / 2 + R * 0.9) continue;
      const pts = sample(x0, y0, x1, y1, 0.5, (x, y) => Math.max(level, safe(x, y)));
      let run: P3[] = [];
      const flush = () => {
        if (run.length > 1) {
          const q = thin(run, 0.01);
          w.rapid({ x: q[0]![0], y: q[0]![1] }); w.rapid({ z: above + 1 });
          for (const [x, y, z] of q) w.feed({ x, y, z }, op.f);
          w.rapid({ z: top + NEAR });
        }
        run = [];
      };
      for (const p of pts) if (p[2] < above - 0.02) run.push(p); else flush();
      flush();
    }
    above = level;
  }
  w.rapid({ z: CLEAR });
}

/** 曲面精修：球刀平行來回，行間不抬刀 */
function raster(w: Writer, part: Part, op: Op, t: Tool) {
  const { w: W, d: D } = part.stock, safe = dropCutter(t, op.allow);
  const lines = scanLines(W, D, t.d / 4, op.ae, op.angle);
  let last: P3 | null = null;
  for (const [x0, y0, x1, y1] of lines) {
    const pts = thin(sample(x0, y0, x1, y1, 0.3, safe));
    if (!last) { w.rapid({ x: x0, y: y0 }); w.rapid({ z: NEAR }); }
    else for (const [x, y, z] of thin(sample(last[0], last[1], x0, y0, 0.3, safe)).slice(1)) w.feed({ x, y, z }, op.f);
    for (const [x, y, z] of pts) w.feed({ x, y, z }, op.f);
    last = pts[pts.length - 1]!;
  }
  w.rapid({ z: CLEAR });
}

const KIND: Record<ToolType, string> = { face: 'FACE MILL', flat: 'FLAT END MILL', ball: 'BALL END MILL', drill: 'DRILL', vee: 'ENGRAVE MILL', tap: 'TAP', ream: 'REAMER' };
const METAL: Record<MaterialId, string> = { al6061: 'ALUMINUM 6061', s45c: 'S45C STEEL', sus316: 'STAINLESS 316L', nickel: 'NICKEL', peek: 'PEEK' };
/** 程式開頭的說明。別的軟體和這個網站開啟檔案時，都靠它知道毛胚、零點和刀具 */
function heading({ id, material, stock: { w, d, top, bottom }, ops, seed }: Part): string[] {
  const used = [...new Set(ops.map((o) => o.tool))].sort((a, b) => a - b).map((n) => TOOLS.find((t) => t.id === n)!);
  return [
    `${id.toUpperCase()}${seed ? ` NO. ${seed}` : ''} - CNC LAB`,
    `STOCK: ${METAL[material]}, ${+num(w)} X ${+num(d)} X ${+num(top - bottom)} MM`,
    `X0 Y0: CENTER OF THE STOCK. STOCK TOP ${+num(top)} MM ABOVE Z0.`,
    ...used.map((t) => `T${t.id} D=${num(t.d)}${t.type === 'vee' ? ` TAPER=${tipAngle(t) / 2}DEG` : ''} - ${KIND[t.type]}`),
  ];
}

/** 由工法參數產生整支 G 碼 */
export function generate(part: Part, text: [string, string]): string {
  const w = new Writer();
  for (const s of heading(part)) w.raw(`(${s})`);
  w.block('G21 G17 G90 G40 G49 G80');
  part.ops.forEach((op, k) => {
    const t = TOOLS.find((q) => q.id === op.tool)!;
    w.raw(`(OP${k + 1} ${op.code})`);
    w.block(`T${t.id} M6`);
    w.block(`G54 S${Math.round(op.s)} M3`);
    w.block(`G0 G43 H${t.id} Z${num(CLEAR)} M8`); // 寫明 G0：有的控制器剛開機或 G80 之後，不知道要用快移還是切削
    w.reset();
    if (op.kind === 'face') face(w, part, op, t);
    else if (op.kind === 'steps') steps(w, part, op, t);
    else if (op.kind === 'profile') { if (op.shape === 'slope') slope(w, part, op, t); else contour(w, op.shape ? STEPS[op.shape] : outline(part.id)!, op, t); }
    else if (op.kind === 'bore') bore(w, part, op, t);
    else if (op.kind === 'maze') grooves(w, part, op);
    else if (op.kind === 'drill') drill(w, part, op);
    else if (op.kind === 'engrave') engrave(w, part, op, text);
    else if (op.kind === 'rough') rough(w, part, op, t);
    else raster(w, part, op, t);
    w.block('M9');
    w.block('M5');
    w.block('G91 G28 Z0.');
    w.block('G90');
    w.reset();
  });
  w.block('M30');
  w.raw('%');
  return w.lines.join('\n');
}
