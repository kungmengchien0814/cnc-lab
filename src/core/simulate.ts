import { cut, Field, highest } from './field.ts';
import { HOME_Z, NONE, parse, type Issue, type Severity } from './gcode.ts';
import { generate } from './cam.ts';
import { BED, GRIP, riseOf, TABLE_DROP, targetField, viseWidth, type Part } from './parts.ts';
import {
  deflection, deflectionLimit, feedLimit, HOLDER_LENGTH, holderRadius, MACHINE, MATERIALS, scallop, tipHeight, TOOLS, toolName, type Tool,
} from './tools.ts';

export interface Job { part: Part; text: [string, string]; /** 手動編輯或匯入的 G 碼；null 時由工法參數產生 */ gcode: string | null }

/** 每個元素是一小段刀具移動，供播放與畫圖使用 */
export interface Chunks {
  n: number;
  /** x0 y0 z0 x1 y1 z1 */
  p: Float32Array;
  /** 每段結束時間（秒） */
  t: Float64Array;
  load: Float32Array;
  f: Float32Array;
  s: Float32Array;
  line: Int32Array;
  tool: Int32Array;
  op: Uint8Array;
  rapid: Uint8Array;
}
export interface Snapshot { at: number; h: Float32Array; by: Uint8Array }
export interface OpStat {
  name: string; tool: number; time: number; cutTime: number; volume: number; peak: number;
  /** 切削速度 m/min、每刃（鑽頭每轉）進給 mm */
  vc: number; fz: number;
  /** 理論殘留高度 mm，只有球刀曲面精修才有 */
  scallop: number | null;
}
export interface Result {
  gcode: string;
  chunks: Chunks;
  snapshots: Snapshot[];
  target: Float32Array | null;
  issues: Issue[];
  ops: OpStat[];
  /** 模擬用到的刀，id 是程式裡的刀號 */
  tools: Tool[];
  /** 看不懂而停在第幾行，-1 = 整支都做完 */
  halt: number;
  unit: 'mm' | 'inch' | null;
  time: number;
  volume: number;
  peak: number;
  /** 與理想成品相比最多過切、最多殘留（mm） */
  over: number; under: number;
}

/** 負載 %：主軸功率、刀具撓曲（或鑽頭進給）中較接近上限的那一個 */
export function loadOf(t: Tool, material: Part['material'], q: number, s: number, f: number): { load: number; force: number; bend: number } {
  // 攻牙和鉸孔不是用移除量估負載
  if (q <= 0 || s <= 0 || t.type === 'tap' || t.type === 'ream') return { load: 0, force: 0, bend: 0 };
  const m = MATERIALS[material];
  const watts = (q * m.kc) / 60000; // mm³/min × N/mm² → W
  const speed = (Math.PI * t.d * s) / 60000; // m/s
  const force = watts / speed;
  const power = watts / 0.8 / (MACHINE.spindleKw * 1000);
  const bend = t.type === 'drill' ? 0 : deflection(t, force);
  const limit = t.type === 'drill' ? (f / s / feedLimit(t, m)) * 0.8 : bend / deflectionLimit(t);
  return { load: Math.max(power, limit) * 100, force, bend };
}

/** 有加減速的移動時間（秒）；轉角大的地方會先停下來 */
function duration(len: number, f: number, stops: number): number {
  const v = f / 60, ramp = (stops * v) / (2 * MACHINE.accel);
  return len / v + Math.min(ramp, Math.sqrt(len / MACHINE.accel));
}

export function deviation(h: Float32Array, target: Float32Array, nx: number, k: number): number {
  // 和周圍一格內的理想高度比，避免垂直壁面因格點誤差被當成過切
  let lo = Infinity, hi = -Infinity;
  const i = k % nx, last = target.length;
  for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
    const ii = i + di, q = k + dj * nx + di;
    if (ii < 0 || ii >= nx || q < 0 || q >= last) continue;
    const z = target[q]!;
    if (z < lo) lo = z;
    if (z > hi) hi = z;
  }
  const z = h[k]!;
  return z < lo ? z - lo : z > hi ? z - hi : 0;
}

/** 差太多的時候，寫幾倍比幾千 % 好懂 */
export const loadText = (v: number) => (v < 1000 ? `${v.toFixed(0)}%` : `上限的 ${Math.round(v / 100).toLocaleString()} 倍`);

export function simulate(job: Job): Result {
  const { part } = job, { stock, setup } = part, { cx = 0, cy = 0 } = stock, rise = riseOf(part);
  const gcode = job.gcode ?? generate(part, job.text);
  const tools = setup ? Object.values(setup.tools).filter((t) => t !== null) : TOOLS, byId = new Map(tools.map((t) => [t.id, t]));
  const prog = parse(gcode, { home: [cx, cy, rise + HOME_Z], length: (id) => { const t = byId.get(id); return t && t.out + HOLDER_LENGTH; } });
  const field = new Field(stock.w, stock.d, part.res, stock.top, cx, cy);
  const jaw = stock.bottom + GRIP;

  // 切成小段：切削約 1 mm 一段，快移整段
  let n = 0;
  const parts = prog.moves.map((m) => {
    const t = byId.get(m.tool);
    const len = Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1], m.b[2] - m.a[2]);
    const k = Math.min(4000, Math.max(1, Math.ceil(len / (m.rapid ? 8 : Math.max(1, (t?.d ?? 1) / 12)))));
    n += k;
    return { len, k };
  });
  if (n > 1_500_000) throw new Error('程式太長，超過模擬器能處理的 150 萬段。');

  const c: Chunks = {
    n, p: new Float32Array(n * 6), t: new Float64Array(n), load: new Float32Array(n), f: new Float32Array(n),
    s: new Float32Array(n), line: new Int32Array(n), tool: new Int32Array(n), op: new Uint8Array(n), rapid: new Uint8Array(n),
  };
  const issues = new Map<string, Issue>();
  const report = (level: Severity, title: string, detail: string, line: number, t: number, fix?: Issue['fix']) => {
    const old = issues.get(title);
    if (old) old.count++; else issues.set(title, { level, title, detail, line, t, count: 1, ...(setup && fix && { fix }) });
  };
  const stats: OpStat[] = prog.ops.map((name) => ({ name, tool: 0, time: 0, cutTime: 0, volume: 0, peak: 0, vc: 0, fz: 0, scallop: null }));
  const every = Math.max(200, Math.ceil(n / 28));
  const snapshots: Snapshot[] = [{ at: 0, h: field.h.slice(), by: field.by.slice() }];
  let time = 0, volume = 0, peak = 0, q = 0, down = 0, beside = 0;
  /** 每個刀號：切到多少 mm³、走了多少切削路徑 */
  const work = new Map<number, { volume: number; path: number; line: number; t: number }>();
  const heavy = { load: 0, line: 0, t: 0, tool: 0 }, check = setup ? '也檢查「設定」裡填的長度對不對。' : '';
  const mat = MATERIALS[part.material];

  prog.moves.forEach((m, mi) => {
    const { len, k } = parts[mi]!;
    const wait = prog.dwell.get(mi) ?? 0;
    const tool = byId.get(m.tool);
    const st = stats[m.op - 1];
    time += wait;
    if (st) { st.time += wait; st.tool = m.tool; }

    const dir = (a: typeof m) => [a.b[0] - a.a[0], a.b[1] - a.a[1], a.b[2] - a.a[2]] as const;
    const turns = (a?: typeof m, b?: typeof m) => {
      if (!a || !b || a.rapid !== b.rapid) return 1;
      const u = dir(a), v = dir(b);
      return (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (Math.hypot(...u) * Math.hypot(...v)) < 0.94 ? 1 : 0;
    };
    let rate = m.rapid ? MACHINE.rapid : m.f;
    if (!m.rapid && rate <= 0) { report('error', '沒有設定進給', '切削移動前要先給 F 值。模擬時先用 F100。', m.line, time); rate = 100; }
    const dt = duration(len, rate, turns(prog.moves[mi - 1], m) + turns(m, prog.moves[mi + 1])) / k;

    const out = [m.a, m.b].some((p) => Math.abs(p[0] - cx) > MACHINE.x || Math.abs(p[1] - cy) > MACHINE.y || p[2] - rise > MACHINE.zTop);
    if (out) report('error', '超出機台行程', cx || cy || rise ? `從毛胚頂面中心算，行程是 X ±${MACHINE.x}、Y ±${MACHINE.y}、Z 最高 ${MACHINE.zTop} mm。` : `行程是 X ±${MACHINE.x}、Y ±${MACHINE.y}、Z 最高 ${MACHINE.zTop} mm。`, m.line, time);
    if (!m.rapid && m.s > MACHINE.spindleMax) report('error', '主軸轉速超過上限', `程式給 S${m.s}，這台主軸最高 ${MACHINE.spindleMax} rpm。`, m.line, time);

    if (!m.rapid) {
      const w = work.get(m.tool);
      if (w) w.path += len; else work.set(m.tool, { volume: 0, path: len, line: m.line, t: time });
    }
    for (let i = 0; i < k; i++, q++) {
      const a = i / k, b = (i + 1) / k, P = c.p, o = q * 6;
      for (let ax = 0; ax < 3; ax++) {
        P[o + ax] = m.a[ax]! + (m.b[ax]! - m.a[ax]!) * a;
        P[o + 3 + ax] = m.a[ax]! + (m.b[ax]! - m.a[ax]!) * b;
      }
      const x = P[o + 3]!, y = P[o + 4]!, z = P[o + 5]!, low = Math.min(P[o + 2]!, z);
      let load = 0;
      if (tool) {
        const near = low < stock.top + 0.01, R = tool.d / 2;
        if (near) {
          if (!m.rapid && low < stock.top - 0.001) {
            down += len / k;
            if (Math.abs(x - cx) - R > stock.w / 2 || Math.abs(y - cy) - R > stock.d / 2) beside += len / k;
          }
          const r = cut(field, tool, P[o]!, P[o + 1]!, P[o + 2]!, x, y, z, Math.min(255, m.op || 1));
          if (r.volume > 1e-4) {
            volume += r.volume;
            if (!m.rapid) work.get(m.tool)!.volume += r.volume;
            if (st) { st.volume += r.volume; st.cutTime += dt; }
            if (m.rapid && r.volume > 0.02) report('error', '快速移動撞到材料', 'G0 不能切削。先抬刀，或改用 G1。', m.line, time);
            else if (!m.rapid && m.s <= 0) report('error', '主軸沒有轉就切削', '下刀前要先有 M3 和 S 值。換刀後主軸會停。', m.line, time);
            else if (!m.rapid) {
              const L = loadOf(tool, part.material, (r.volume / dt) * 60, m.s, rate);
              load = L.load;
              if (load > heavy.load) Object.assign(heavy, { load, line: m.line, t: time, tool: tool.id });
              if (tool.type === 'drill' && r.volume > 0.02 && Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1]) > 0.05)
                report('error', '鑽頭橫著切', `${toolName(tool)}只能直直往下鑽。檢查${tool.id === NONE ? '' : ` T${tool.id} `}是不是選錯刀。`, m.line, time);
            }
          }
          if (i % 4 === 0 || i === k - 1) {
            const nose = low + tool.out, sunk = highest(field, x, y, R + 0.6) - low - (tool.type === 'drill' ? tipHeight(tool) : 0);
            if (r.volume > 1e-4 && !['vee', 'tap', 'ream'].includes(tool.type) && sunk > tool.flute + 0.5)
              report('error', `${toolName(tool)}刃長不夠`, `刃長 ${tool.flute} mm，這裡切到 ${sunk.toFixed(1)} mm 深，刀桿會磨到材料。${check}`, m.line, time);
            if (nose < stock.top && highest(field, x, y, holderRadius(tool)) > nose + 0.05)
              report('error', '刀把撞到材料', `${toolName(tool)}伸出 ${tool.out} mm，這裡太深了。${check}`, m.line, time);
          }
          const ax = Math.abs(x - cx), ay = Math.abs(y - cy), past = stock.bottom - low, bed = ax - R < viseWidth(stock) / 2 ? BED : TABLE_DROP;
          if (past > bed) report('error', bed === BED ? '切到虎鉗底座' : '切到床台', `${bed === BED ? '底座' : '床台'}在毛胚底面下方 ${bed} mm，刀尖低了 ${past.toFixed(1)} mm。`, m.line, time);
          else if (low < jaw && ax - R < stock.w / 2 && ay + R > stock.d / 2 && ay - R < stock.d / 2 + 24)
            report('error', '撞到虎鉗', `鉗口頂面在 Z${+jaw.toFixed(3)}，刀尖不能在鉗口上方低於這個高度。`, m.line, time);
          else if (past > 0.01 && ax - R < stock.w / 2 && ay - R < stock.d / 2) report('warn', '切穿毛胚底面', `刀尖低於底面 ${past.toFixed(1)} mm。下面要留空，或墊一塊可以切的板子。`, m.line, time);
        }
      } else if (!m.rapid && !(setup && m.tool in setup.tools)) report('error', '沒有裝刀就切削', '先用 T 和 M6 換刀，例如 T2 M6。', m.line, time);

      time += dt;
      if (st) { st.time += dt; st.peak = Math.max(st.peak, load); }
      peak = Math.max(peak, load);
      c.t[q] = time; c.load[q] = load; c.f[q] = rate; c.s[q] = m.s; c.line[q] = m.line;
      c.tool[q] = m.tool; c.op[q] = m.op; c.rapid[q] = m.rapid ? 1 : 0;
      if ((q + 1) % every === 0) snapshots.push({ at: q + 1, h: field.h.slice(), by: field.by.slice() });
    }

    if (tool && st && !m.rapid && m.s > 0 && tool.type !== 'tap' && tool.type !== 'ream') {
      const teeth = tool.type === 'drill' ? 1 : tool.z;
      const fz = rate / m.s / teeth, vc = (Math.PI * tool.d * m.s) / 1000;
      if (fz > st.fz) st.fz = fz;
      if (vc > st.vc) st.vc = vc;
    }
  });

  stats.forEach((st, k) => {
    const tool = byId.get(st.tool), first = prog.moves.find((m) => m.op === k + 1 && !m.rapid);
    if (!tool || !first || st.volume <= 0) return;
    const at = c.t[c.line.indexOf(first.line)] ?? 0;
    if (st.vc > mat.vc * 1.01)
      report('warn', `${toolName(tool)}切削速度太快`, `${st.vc.toFixed(0)} m/min，${mat.name}建議不超過 ${mat.vc}。刀具會很快磨耗，降低轉速。`, first.line, at);
    const lim = feedLimit(tool, mat);
    if (st.fz > lim * 1.01)
      report('warn', `${toolName(tool)}進給太大`, `${tool.type === 'drill' ? '每轉' : '每刃'} ${st.fz.toFixed(3)} mm，建議不超過 ${lim.toFixed(3)}。降低 F 或提高 S。`, first.line, at);
    const op = job.gcode === null ? part.ops[k] : undefined;
    if (op) { st.name = op.name; if (op.kind === 'raster' && tool.type === 'ball') st.scallop = scallop(tool.d, op.ae); }
  });
  if (heavy.load > 80) {
    const tool = byId.get(heavy.tool)!;
    report(heavy.load > 100 ? 'error' : 'warn', heavy.load > 100 ? '負載超過上限' : '負載偏高',
      `最高 ${loadText(heavy.load)}，發生在 ${toolName(tool)}。減少切深、刀間距或進給。`, heavy.line, heavy.t);
  }
  const when = (line: number) => { const k = c.line.findIndex((l) => l >= line); return k > 0 ? c.t[k - 1]! : 0; };
  for (const i of prog.issues) issues.set(i.title, { ...i, t: when(i.line), count: 1 });
  if (setup) {
    for (const id of prog.tools) if (!byId.has(id)) {
      const w = work.get(id)!;
      report('error', id === NONE ? '還沒選刀' : `還沒選 T${id} 是哪一支刀`, `${id === NONE ? '程式沒有寫刀號。' : ''}選了之後，這支刀的切削才會算進去。`, w.line, w.t, 'tool');
    }
  } else for (const { line, tool } of prog.changes) if (tool > 0 && !byId.has(tool)) report('error', `刀庫沒有 T${tool}`, `刀庫只有 T1 到 T${TOOLS.length}。`, line, when(line));
  if (!prog.moves.length && prog.halt < 0) report('error', '沒有刀具移動', '這支程式裡找不到 G0、G1 這類移動指令。', -1, 0);
  else if (!work.size && prog.halt < 0) report('warn', '只有快速移動', '這支程式沒有 G1、G2、G3 或鑽孔循環，不會切到東西。', -1, 0);

  // 刀有走，但是沒有切到東西：零點或毛胚大小多半不對。中途停下來的程式還沒做完，不判斷
  const ready = prog.halt < 0 ? [...work].filter(([id]) => byId.has(id)) : [], idle = ready.filter(([, w]) => w.volume < 1e-3), where = setup ? '到「設定」檢查零點和毛胚大小。' : '檢查座標。';
  if (ready.length && idle.length === ready.length) {
    const above = down < 1e-6;
    report('error', '完全沒有切到材料', `${above ? `刀一直在毛胚頂面 Z${+stock.top.toFixed(3)} 上面。` : '刀都走在毛胚外面。'}${where}`, ready[0]![1].line, ready[0]![1].t, 'place');
  } else if (ready.length) {
    for (const [id, w] of idle) report('warn', `T${id} 沒有切到材料`, `${toolName(byId.get(id)!)}走了 ${w.path.toFixed(0)} mm 都沒有切到。${setup?.zero.face === 'top' ? '如果這支刀是要把頂面銑平，到「設定」填頂面比 Z0 高多少。' : where}`, w.line, w.t, 'place');
    if (beside > 20 && beside > 0.25 * down) report('warn', '有很多路徑在毛胚外面', `切削路徑有 ${((beside / down) * 100).toFixed(0)}%（${beside.toFixed(0)} mm）整支刀都在毛胚旁邊。${where}`, -1, 0, 'place');
  }

  const target = targetField(part, job.text);
  let over = 0, under = 0;
  if (target) for (let k = 0; k < target.length; k++) {
    const e = deviation(field.h, target, field.nx, k);
    if (e < over) over = e;
    if (e > under) under = e;
  }
  if (over < -0.05) report('error', '過切', `最深多切了 ${(-over).toFixed(2)} mm。切換到「誤差」著色看位置。`, -1, time);

  const rank = { error: 0, warn: 1, info: 2 };
  return {
    gcode, chunks: c, snapshots, target, ops: stats, tools, halt: prog.halt, unit: prog.unit, time, volume, peak, over, under,
    issues: [...issues.values()].sort((a, b) => rank[a.level] - rank[b.level] || a.t - b.t),
  };
}
