import './style.css';
import { engravable } from './core/font.ts';
import { NONE, parse } from './core/gcode.ts';
import { PARTS, partById, type Op, type OpKind, type Part, type PartId } from './core/parts.ts';
import { decode, guess, LIMIT, resOf, stockOf, type Zero } from './core/setup.ts';
import { loadText, type Job, type Result } from './core/simulate.ts';
import { feedLimit, MACHINE, MATERIALS, tipAngle, TOOLS, toolName, usual, type MaterialId, type Tool, type ToolType } from './core/tools.ts';
import { View, type Shot } from './scene/view.ts';
import type { Paint } from './scene/stock.ts';
import { opColor } from './ui/colors.ts';
import { $, h, mmss, save } from './ui/dom.ts';
import { loadRuns, makeRun, storeRuns, toCsv } from './ui/runs.ts';
import { Track } from './ui/track.ts';
import SimWorker from './worker.ts?worker&inline';

const EXAMPLE = `%
O0001 (EXAMPLE)
(STOCK: ALUMINUM 6061, 80 X 60 X 20 MM)
(X0 Y0: CENTER OF THE STOCK. Z0: TOP OF THE STOCK.)
(T2 D=10. - FLAT END MILL)
(T6 D=6.6 - DRILL)
G21 G17 G90
(CIRCLE POCKET)
T2 M6
G54 S8000 M3
G43 H2 Z20.
G0 X0. Y0. Z5.
G1 Z-3. F300
G1 X12. F1200
G3 I-12.
G1 X0.
G0 Z20.
(4 HOLES)
T6 M6
S4000 M3
G43 H6 Z20.
G0 X-30. Y-20. Z5.
G83 X-30. Y-20. Z-12. R2. Q3. F480
X30.
Y20.
X-30.
G80
M30
%`;

type Tab = 'ops' | 'code' | 'check' | 'runs';
const state = {
  part: structuredClone(PARTS[0]!) as Part,
  text: ['SAMPLE', ''] as [string, string],
  gcode: null as string | null,
  tab: 'ops' as Tab,
  open: 1,
  editing: false,
  /** 正在編輯、還沒套用的 G 碼 */
  draft: null as string | null,
  result: null as Result | null,
  time: 0,
  playing: false,
  runs: loadRuns(),
  /** 打不開檔案的時候要說的話 */
  notice: '',
  /** 在 G 碼裡標出來的行 */
  mark: -1,
  layers: { machine: true, paths: false },
  /** 刀路是開檔時自動打開的，回到其他零件就關掉 */
  autoPaths: false,
};
const kept = new Map<PartId, { part: Part; gcode: string | null }>();
const custom = () => state.part.id === 'custom';

let paint: Paint = 'metal'; // 自己的 G 碼沒有圖面，不能看誤差
const view = new View($('view'));
const track = new Track((t) => { play(false); seek(t); });

/* ---------- 計算 ---------- */
const worker = new SimWorker();
let job = 0, timer = 0, reframe = true, toEnd = false;
function recompute(delay = 0) {
  clearTimeout(timer);
  $('busy').hidden = false;
  timer = window.setTimeout(() => {
    const j: Job = { part: state.part, text: state.text, gcode: custom() ? state.gcode ?? EXAMPLE : state.gcode };
    worker.postMessage({ id: ++job, job: j });
  }, delay);
}
worker.onmessage = (e: MessageEvent<{ id: number; result?: Result; error?: string }>) => {
  if (e.data.id !== job) return;
  $('busy').hidden = !e.data.error;
  if (e.data.error) { $('busy').textContent = e.data.error; return; }
  $('busy').textContent = '計算中';
  const r = (state.result = e.data.result!);
  play(false);
  shownLine = -1;
  view.load(state.part, r, reframe);
  track.load(r);
  speeds(r.time);
  seek(toEnd ? r.time : 0);
  const fresh = reframe && !toEnd && state.gcode === null && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  reframe = false;
  drawTabs();
  if (!(state.editing && state.tab === 'code')) drawBody(true);
  if (fresh) play(true);
};
worker.onerror = () => { $('busy').hidden = false; $('busy').textContent = '計算失敗，請重新整理頁面。'; };

/* ---------- 播放 ---------- */
let last = 0, spin = 0, shownLine = -1;
/** 時間 t 所在的小段 */
function chunkAt(t: number): number {
  const a = state.result!.chunks.t;
  let lo = 0, hi = a.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (a[m]! <= t) lo = m + 1; else hi = m; }
  return lo;
}
const fixed = (v: number) => (Math.abs(v) < 0.0005 ? 0 : v).toFixed(3);
function seek(t: number) {
  const r = state.result;
  if (!r) return;
  state.time = Math.min(r.time, Math.max(0, t));
  const c = r.chunks, done = chunkAt(state.time), q = Math.min(done, c.n - 1);
  view.stock.goto(done);
  if (q >= 0) {
    const o = q * 6, t0 = q ? c.t[q - 1]! : 0, u = done > q ? 1 : Math.min(1, Math.max(0, (state.time - t0) / Math.max(1e-9, c.t[q]! - t0)));
    const p = [0, 1, 2].map((i) => c.p[o + i]! + (c.p[o + 3 + i]! - c.p[o + i]!) * u) as [number, number, number];
    view.setTool(c.tool[q]!);
    view.machine.move(...p, spin);
    view.machine.park(state.time >= r.time);
    ['x', 'y', 'z'].forEach((a, i) => { $('m-' + a).textContent = fixed(p[i]!); });
    const load = c.load[q]!, id = c.tool[q]!, tool = r.tools.find((w) => w.id === id);
    $('m-s').textContent = String(Math.round(c.s[q]!));
    $('m-f').textContent = c.rapid[q] ? '快移' : String(Math.round(c.f[q]!));
    $('m-load').textContent = load.toFixed(load < 10 ? 1 : 0) + '%';
    $('m-bar').style.transform = `scaleX(${Math.min(1, load / 100)})`;
    $('m-bar').classList.toggle('hot', load > 100);
    $('m-tool').textContent = `${id === NONE ? '' : `T${id} `}${tool ? toolName(tool) : state.part.setup && id in state.part.setup.tools ? '還沒選刀' : '沒有裝刀'}`;
    if (c.line[q] !== shownLine) { shownLine = c.line[q]!; $('m-line').textContent = lines()[shownLine] ?? ''; followLine(); }
  }
  $('clock').textContent = `${mmss(state.time)} / ${mmss(r.time)}`;
  track.at(state.time);
  view.touch();
}
function play(on: boolean) {
  if (on) state.mark = -1;
  if (on && state.result && state.time >= state.result.time) seek(0);
  state.playing = on;
  $('play').textContent = on ? '暫停' : '播放';
}
function speeds(total: number) {
  const el = $<HTMLSelectElement>('speed'), fit = Math.max(1, Math.round(total / 45)), old = el.value;
  el.replaceChildren(h('option', { value: 'fit' }, `45 秒播完（${fit}×）`), ...[1, 5, 20, 100, 500].map((v) => h('option', { value: String(v) }, `${v}×`)));
  el.dataset.fit = String(fit);
  el.value = old || 'fit';
}
function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (state.playing && state.result) {
    const el = $<HTMLSelectElement>('speed');
    spin += dt * 22;
    seek(state.time + dt * +(el.value === 'fit' ? el.dataset.fit! : el.value));
    if (state.time >= state.result.time) play(false);
  }
  view.render();
  requestAnimationFrame(frame);
}

/* ---------- 開啟自己的 G 碼 ---------- */
/** 照檔案的內容填好毛胚、零點和刀具。keep：使用者改過設定的話留著，只補上新的刀號 */
function adopt(text: string, file: string, keep = false) {
  const { part } = state, { setup, material } = guess(parse(text, { length: () => 0 }), file), old = part.setup;
  if (keep && old?.mine) {
    for (const id of Object.keys(setup.tools).map(Number)) setup.tools[id] = old.tools[id] ?? setup.tools[id]!;
    Object.assign(old, { tools: setup.tools, told: setup.told });
    return;
  }
  part.setup = setup; part.material = material;
  place();
}
function place() {
  const { part } = state, s = part.setup!;
  part.stock = stockOf(s); part.res = resOf(s);
}
async function openFile(f: File) {
  const text = f.size < 60e6 ? decode(new Uint8Array(await f.arrayBuffer())) : null;
  if (text === null) { state.notice = `打不開「${f.name}」。${f.size < 60e6 ? '這不是 G 碼的文字檔。' : '檔案超過 60 MB。'}`; drawBody(); return; }
  $('busy').hidden = false;
  await new Promise((r) => setTimeout(r, 30)); // 大檔案要讀一下，先讓「計算中」畫出來
  if (!custom()) choose('custom');
  state.gcode = text; state.editing = false; state.draft = null; state.mark = -1; state.tab = 'ops'; state.notice = '';
  adopt(text, f.name);
  state.open = firstBlank();
  reframe = true; toEnd = false;
  if (!state.layers.paths) { state.autoPaths = true; layer('paths', true); }
  drawTabs(); drawBody(); recompute();
  $('body').scrollTop = 0;
}
/** 第一支還沒選的刀排在第幾個 */
const firstBlank = () => Object.values(state.part.setup?.tools ?? {}).findIndex((t) => !t);

/* ---------- 頂列與畫面工具 ---------- */
/** 一開始攤開哪一道工序：這個零件最有看頭的那一道 */
const first = (id: PartId) => (id === 'maze' ? 2 : id === 'nameplate' ? 0 : 1);
function choose(id: PartId) {
  kept.set(state.part.id, { part: state.part, gcode: state.gcode });
  const k = kept.get(id);
  state.part = k?.part ?? structuredClone(partById(id));
  state.gcode = k?.gcode ?? null;
  state.open = first(id);
  state.editing = false; state.draft = null;
  state.result = null;
  state.mark = -1; state.notice = '';
  if (id === 'custom') {
    if (!state.part.setup) adopt(EXAMPLE, '');
    state.open = firstBlank();
    state.tab = 'ops';
    if (paint === 'error') paint = 'metal';
  } else if (state.autoPaths) { state.autoPaths = false; layer('paths', false); }
  reframe = true; toEnd = false;
  history.replaceState(null, '', id === PARTS[0]!.id ? location.pathname : '#' + id);
  view.stock.usePaint(paint);
  drawParts(); drawViewbar(); drawTabs(); drawBody(); recompute();
}
function drawParts() {
  $('parts').replaceChildren(...PARTS.map((p) => h('button', { type: 'button', 'aria-current': p.id === state.part.id, onclick: () => choose(p.id) }, p.name)));
}
function drawViewbar() {
  const paints: [Paint, string][] = [['metal', '材質'], ['op', '工序'], ['error', '誤差']];
  $('paint').replaceChildren(...paints.map(([p, name]) => h('button', { type: 'button', role: 'radio', 'aria-checked': p === paint, disabled: p === 'error' && custom(), onclick: () => { paint = p; view.stock.setPaint(p); view.touch(); drawViewbar(); } }, name)));
  $('legend').hidden = paint !== 'error';
  if (!$('shots').childElementCount) {
    const shots: [Shot, string][] = [['part', '看工件'], ['machine', '看機台'], ['top', '俯視']];
    $('shots').append(...shots.map(([s, name]) => h('button', { type: 'button', onclick: () => view.shot(s) }, name)));
  }
  layer('machine', state.layers.machine);
}
function layer(what: 'machine' | 'paths', on: boolean) {
  state.layers[what] = on;
  for (const w of ['machine', 'paths'] as const) view.show(w, state.layers[w]);
  $('layers').replaceChildren(...([['machine', '機台'], ['paths', '刀路']] as const).map(([w, name]) =>
    h('button', { type: 'button', 'aria-pressed': state.layers[w], onclick: () => { if (w === 'paths') state.autoPaths = false; layer(w, !state.layers[w]); seek(state.time); } }, name)));
}
const isDark = () => (document.documentElement.dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
function drawTheme() { $('theme').textContent = isDark() ? '淺色' : '深色'; }

/* ---------- 右側面板 ---------- */
const lines = (() => { let src = '', out: string[] = []; return () => { const s = state.result?.gcode ?? ''; if (s !== src) { src = s; out = s.split(/\r?\n/); } return out; }; })();

function drawTabs() {
  const issues = (state.result?.issues ?? []).filter((i) => i.level !== 'info'), bad = issues.some((i) => i.level === 'error');
  const names: [Tab, string][] = [['ops', custom() ? '設定' : '工法'], ['code', 'G 碼'], ['check', '檢查'], ['runs', '實驗']];
  $('tabs').replaceChildren(...names.map(([t, name]) => h('button', {
    type: 'button', role: 'tab', 'aria-selected': t === state.tab, onclick: () => { state.tab = t; drawTabs(); drawBody(); $('body').scrollTop = 0; },
  }, name, t === 'check' && issues.length ? h('span', { class: bad ? 'count bad' : 'count' }, String(issues.length)) : null)));
}
/** 面板裡的格子叫什麼名字：哪一道工序（哪支刀）的哪一格 */
const nameOf = (e: HTMLElement) => [e.tagName, e.closest('details')?.querySelector('summary b')?.textContent, e.tagName === 'SUMMARY' ? '' : e.closest('label')?.firstChild?.textContent ?? e.getAttribute('aria-label') ?? e.textContent].join('|');
let redrawing = false;
/** keep：重算完的重畫。正在填的格子和打到一半的數字要留著 */
function drawBody(keep = false) {
  const el = $('body'), y = el.scrollTop, old = document.activeElement as HTMLInputElement, typed = old.value, name = keep && el.contains(old) ? nameOf(old) : '';
  redrawing = true; // 拿掉正在填的格子會觸發 blur，那不是使用者填完了
  el.replaceChildren({ ops: custom() ? setupPanel : opsPanel, code: codePanel, check: checkPanel, runs: runsPanel }[state.tab]());
  redrawing = false;
  el.scrollTop = y;
  const now = name && [...el.querySelectorAll<HTMLElement>('input, select, button, summary')].find((e) => nameOf(e) === name);
  if (now) {
    if (now instanceof HTMLInputElement && (now.type === 'number' || now.type === 'text')) now.value = typed;
    now.focus({ preventScroll: true });
  }
  if (state.tab === 'code') followLine();
}

const ALLOWED: Record<OpKind, ToolType[]> = { face: ['face', 'flat'], profile: ['flat'], steps: ['flat'], bore: ['flat'], drill: ['drill'], maze: ['flat'], engrave: ['vee'], rough: ['flat'], raster: ['ball'] };
type NumKey = 's' | 'f' | 'ap' | 'ae' | 'allow' | 'angle';
const FIELDS: Record<OpKind, [NumKey, string, number, number, number][]> = {
  face: [['ap', '每層切深 mm', 0.1, 5, 0.1], ['ae', '刀間距 mm', 1, 48, 1]],
  profile: [['ap', '每層切深 mm', 0.1, 30, 0.5], ['allow', '預留量 mm', 0, 1, 0.05]],
  steps: [['ap', '每層切深 mm', 0.1, 6, 0.5], ['ae', '刀間距 mm', 0.5, 9, 0.5], ['allow', '預留量 mm', 0, 1, 0.05]],
  bore: [['ap', '每圈下降 mm', 0.1, 5, 0.1], ['allow', '預留量 mm', 0, 0.5, 0.05]],
  drill: [['ap', '每次啄鑽 mm', 0.5, 30, 0.5]],
  maze: [['ap', '每層切深 mm', 0.05, 3.5, 0.05]],
  engrave: [['ap', '刻深 mm', 0.05, 1, 0.05]],
  rough: [['ap', '每層切深 mm', 0.2, 5, 0.1], ['ae', '刀間距 mm', 0.5, 9, 0.5], ['allow', '預留量 mm', 0.05, 1, 0.05]],
  raster: [['ae', '刀間距 mm', 0.05, 2, 0.05], ['angle', '走刀角度 °', -90, 90, 15]],
};
/** 溝和孔的尺寸固定，刀徑也只能是那一種 */
const usable = (op: Op) => TOOLS.filter((t) => ALLOWED[op.kind].includes(t.type) &&
  (op.kind === 'drill' || op.kind === 'maze' ? t.id === op.tool : op.kind === 'face' || t.type !== 'flat' || t.d >= 6));

/** 改了參數就重新產生 G 碼；「自己的 G 碼」只重算，不動使用者的程式 */
function edit(fn: () => void) { fn(); if (!custom()) state.gcode = null; toEnd = state.time > 0 && state.time === state.result?.time; recompute(250); }
function numberField(label: string, value: number, min: number, max: number, step: number, set: (v: number) => void) {
  let now = value;
  const commit = (e: Event) => {
    if (redrawing) return;
    const i = e.target as HTMLInputElement, v = Math.min(max, Math.max(min, Number.isFinite(i.valueAsNumber) ? i.valueAsNumber : now));
    i.value = String(v);
    if (v !== now) { now = v; edit(() => set(v)); }
  };
  return h('label', {}, label, h('input', { type: 'number', value: String(Number(value.toFixed(4))), min: String(min), max: String(max), step: 'any', inputMode: min < 0 ? 'text' : 'decimal', 'data-step': step, onchange: commit, onblur: commit }));
}
function materialField() {
  return h('label', { class: 'wide' }, '材料', h('select', { onchange: (e: Event) => edit(() => { state.part.material = (e.target as HTMLSelectElement).value as MaterialId; if (state.part.setup) Object.assign(state.part.setup, { known: true, mine: true }); }) },
    ...Object.entries(MATERIALS).map(([id, m]) => h('option', { value: id, selected: id === state.part.material }, m.name))));
}

function opsPanel() {
  const { part, result } = state;
  const box = h('div', { class: 'stack' }, h('div', {}, h('h2', {}, part.name), h('p', { class: 'muted small' }, part.brief)), h('p', { class: 'muted' }, part.about));
  const top = h('div', { class: 'fields' }, materialField());
  if (part.id === 'nameplate') state.text.forEach((s, k) => top.append(h('label', { class: 'wide' }, `第 ${k + 1} 行（英文、數字）`, h('input', { type: 'text', value: s, maxLength: 24, onchange: (e: Event) => {
    const i = e.target as HTMLInputElement;
    i.value = engravable(i.value);
    edit(() => { state.text[k] = i.value; });
  } }))));
  if (part.id === 'maze') top.append(numberField('迷宮編號', part.seed!, 1, 9999, 1, (v) => { part.seed = Math.round(v); }),
    h('button', { type: 'button', class: 'low', onclick: () => { edit(() => { part.seed = 1 + Math.floor(Math.random() * 9999); }); toEnd = true; } }, '換一個迷宮'));
  box.append(top);
  if (state.gcode !== null) box.append(h('div', { class: 'issue' }, h('b', {}, '目前用的是手動編輯的 G 碼'), h('span', {}, '改下面任何一個參數，就會重新產生並蓋掉它。')));
  const list = h('div', {});
  const mat = MATERIALS[part.material];
  part.ops.forEach((op, k) => {
    const tool = TOOLS.find((t) => t.id === op.tool)!, st = state.gcode === null ? result?.ops[k] : undefined;
    const vc = (Math.PI * tool.d * op.s) / 1000, fz = op.f / op.s / (tool.type === 'drill' ? 1 : tool.z), lim = feedLimit(tool, mat);
    const options = usable(op);
    const fact = (label: string, v: string, hot = false) => h('span', hot ? { class: 'hot' } : {}, label + ' ', h('b', {}, v));
    list.append(h('details', { class: 'op', open: k === state.open, ontoggle: (e: Event) => { if ((e.target as HTMLDetailsElement).open) state.open = k; else if (state.open === k) state.open = -1; } },
      h('summary', {}, h('i', { style: `background:${opColor(k + 1)}` }), h('b', {}, op.name), h('small', {}, toolName(tool)), h('span', {}, st ? mmss(st.time) : '')),
      h('div', { class: 'fields' },
        h('label', { class: 'wide' }, '刀具', h('select', { disabled: options.length < 2, onchange: (e: Event) => edit(() => { op.tool = +(e.target as HTMLSelectElement).value; }) },
          ...options.map((t) => h('option', { value: String(t.id), selected: t.id === op.tool }, `T${t.id} ${toolName(t)}`)))),
        numberField('轉速 S rpm', op.s, 100, MACHINE.spindleMax, 100, (v) => { op.s = v; }),
        numberField('進給 F mm/min', op.f, 5, 8000, 10, (v) => { op.f = v; }),
        ...FIELDS[op.kind].map(([key, label, min, max, step]) => numberField(label, op[key], min, max, step, (v) => { op[key] = v; }))),
      h('div', { class: 'facts' },
        fact('切削速度', `${vc.toFixed(0)} / ${mat.vc} m/min`, vc > mat.vc * 1.01),
        fact(tool.type === 'drill' ? '每轉進給' : '每刃進給', `${fz.toFixed(3)} / ${lim.toFixed(3)} mm`, fz > lim * 1.01),
        st ? fact('最高負載', `${st.peak.toFixed(0)}%`, st.peak > 100) : null,
        st?.scallop != null ? fact('理論殘留高度', `${(st.scallop * 1000).toFixed(1)} µm`) : null)));
  });
  box.append(list, h('div', { class: 'row' },
    h('button', { type: 'button', onclick: () => { state.part = structuredClone(partById(part.id)); state.gcode = null; recompute(); } }, '還原預設'),
    h('button', { type: 'button', class: 'primary', disabled: !result, onclick: record }, '記錄到實驗')));
  return box;
}

/* 自己的 G 碼：毛胚、零點、每個刀號是哪支刀 */
/** 選單的值 → 名稱、種類。圓鼻刀是底部有圓角的平刀 */
const SHAPES: Record<string, [string, ToolType]> = { flat: ['平刀', 'flat'], bull: ['圓鼻刀', 'flat'], ball: ['球刀', 'ball'], face: ['面銑刀', 'face'], drill: ['鑽頭', 'drill'], vee: ['雕刻刀、倒角刀', 'vee'], tap: ['絲攻', 'tap'], ream: ['鉸刀', 'ream'] };
const SIZES = ['z', 'flute', 'out', 'reach'] as const;
const shelfTool = (id: number) => TOOLS.find((t) => t.id === id);
const inShelf = (t: Tool) => TOOLS.find((q) => q.type === t.type && q.d === t.d && !t.cr && tipAngle(q) === tipAngle(t) && SIZES.every((k) => q[k] === t[k]));
const corner = (x: number, y: number) => {
  const side = ['左', '', '右'][x + 1]!, end = ['前', '', '後'][y + 1]!;
  return !x && !y ? '正中央' : x && y ? `${side}${end}角` : `${side || end}邊中間`;
};
const link = (title: string, onclick: () => void) => h('button', { type: 'button', onclick }, title);

/** 翻到第一支還沒選的刀 */
function pickTool() {
  state.tab = 'ops'; state.open = firstBlank();
  drawTabs(); drawBody();
  const s = $('body').querySelector<HTMLElement>('details[open] select');
  s?.closest('details')?.scrollIntoView({ block: 'center' });
  s?.focus({ preventScroll: true });
}

function setupPanel() {
  const { part, result } = state, s = part.setup!, { zero } = s;
  const change = (fn: () => void) => { s.mine = true; fn(); place(); };
  const tweak = (fn: () => void) => edit(() => change(fn));
  const size = (label: string, key: 'w' | 'd' | 'h') => numberField(label, s[key], LIMIT[key][0], LIMIT[key][1], 1, (v) => change(() => { s[key] = v; s.sized = true; reframe = true; }));
  const blank = Object.keys(s.tools).filter((id) => !s.tools[+id]), wrong = result?.issues.find((i) => i.fix === 'place' || (result.halt >= 0 && i.line === result.halt && i.level === 'error'));
  const guessed = [!s.sized && '毛胚大小', !s.placed && '零點'].filter(Boolean).join('和'), example = !s.file && state.gcode === null;
  const unit = { mm: '公制', inch: '英制，下面都換算成 mm', none: '沒寫單位，當成 mm' }[result?.unit ?? 'none'];
  const box = h('div', { class: 'stack' },
    h('div', {}, h('h2', { class: 'file-name' }, s.file || (example ? '範例程式' : '貼上的程式')), result ? h('p', { class: 'muted small' }, `${lines().length.toLocaleString()} 行，${unit}`) : null),
    notice(), h('div', { class: 'row' }, openButton(), link('貼上或編輯', () => { play(false); state.tab = 'code'; state.editing = true; drawTabs(); drawBody(); })),
    example ? h('p', { class: 'muted' }, part.about) : null,
    blank.length ? h('div', { class: 'issue error' }, h('b', {}, +blank[0]! === NONE ? '還沒選刀' : `還沒選 ${blank.map((id) => `T${id}`).join('、')} 是哪一支刀`), h('span', {}, `${+blank[0]! === NONE ? '程式沒有寫刀號' : '檔案沒有寫清楚'}，選了才會算切削。`),
      h('div', { class: 'row' }, link('去選刀', pickTool), blank.every((id) => shelfTool(+id)) ? link('用刀庫同號的刀', () => tweak(() => { for (const id of blank.map(Number)) s.tools[id] = { ...shelfTool(id)! }; state.open = -1; })) : null)) : null,
    wrong ? h('div', { class: `issue ${wrong.level}` }, h('b', {}, wrong.title), h('span', {}, wrong.detail.replace(/到「設定」/, '在下面')), wrong.fix ? null : link(`看第 ${wrong.line + 1} 行`, () => look(wrong.line))) : null,
    h('h3', {}, '毛胚和零點'),
    guessed || !s.known ? h('p', { class: 'muted small' }, `${guessed ? `檔案沒有寫${guessed}，先照刀走過的範圍估。` : ''}${s.known ? '' : `${guessed ? '' : '檔案沒有寫材料，'}材料先當成 ${MATERIALS[part.material].name}。`}和你的不一樣就改。`) : null,
    h('div', { class: 'fields' }, materialField(), size('寬 X mm', 'w'), size('深 Y mm', 'd'), size('高 Z mm', 'h'),
      zero.face === 'top' ? numberField('頂面比 Z0 高 mm', zero.above, 0, 20, 0.5, (v) => change(() => { zero.above = v; })) : h('span'),
      h('fieldset', { class: 'zero' }, h('legend', {}, 'X、Y 零點，從上面看'),
        h('div', { class: 'nine', style: `aspect-ratio:${Math.min(2.2, Math.max(0.8, s.w / s.d)).toFixed(3)}` }, ...([1, 0, -1] as const).flatMap((y) => ([-1, 0, 1] as const).map((x) =>
          h('input', { type: 'radio', name: 'zero', 'aria-label': corner(x, y), title: corner(x, y), style: `--x:${(x + 1) * 50}%;--y:${(1 - y) * 50}%`, checked: zero.x === x && zero.y === y, onchange: () => tweak(() => { zero.x = x; zero.y = y; s.placed = true; }) })))),
        h('span', {}, corner(zero.x, zero.y))),
      h('label', {}, 'Z 零點', h('select', { onchange: (e: Event) => tweak(() => { zero.face = (e.target as HTMLSelectElement).value as Zero['face']; s.placed = true; }) },
        h('option', { value: 'top', selected: zero.face === 'top' }, '毛胚頂面'), h('option', { value: 'bottom', selected: zero.face === 'bottom' }, '毛胚底面')))),
    h('h3', {}, '刀具'));
  const list = h('div', {}), mat = MATERIALS[part.material];
  Object.entries(s.tools).forEach(([key, t], k) => {
    const id = +key, told = s.told[id], shelf = t && inShelf(t), ops = result?.ops.filter((o) => o.tool === id) ?? [];
    const set = (next: Tool) => tweak(() => { s.tools[id] = next; });
    /** 改直徑時，還沒動過的刃長、伸出跟著比例變 */
    const resize = (d: number) => change(() => {
      const o = s.tools[id]!, was = usual(id, o.type, o.d), now = usual(id, o.type, d);
      s.tools[id] = { ...o, d, ...(o.cr && { cr: Math.min(o.cr, d / 2) }), ...Object.fromEntries(SIZES.filter((q) => o[q] === was[q]).map((q) => [q, now[q]])) };
    });
    const num = (label: string, field: 'z' | 'flute' | 'out' | 'cr' | 'angle', value: number, min: number, max: number) => numberField(label, value, min, max, 1, (v) => change(() => {
      const o = s.tools[id]!;
      s.tools[id] = { ...o, [field]: field === 'z' ? Math.round(v) : v, ...(field === 'out' && { reach: o.reach === o.out ? v : Math.min(v, o.reach) }) };
    }));
    const pick = h('select', { onchange: (e: Event) => {
      const v = (e.target as HTMLSelectElement).value;
      set(v.startsWith('T') ? { ...TOOLS.find((q) => q.id === +v.slice(1))!, id } : usual(id, SHAPES[v]![1], t?.d ?? told?.d ?? 10, v === 'bull' ? { cr: Math.min(1, (t?.d ?? told?.d ?? 10) / 4) } : {}));
    } }, t ? null : h('option', { value: '', selected: true, disabled: true }, '選一支刀'),
      h('optgroup', { label: '自己填尺寸' }, ...Object.entries(SHAPES).map(([v, [name]]) => h('option', { value: v, selected: !!t && !shelf && v === (t.cr && t.type === 'flat' ? 'bull' : t.type) }, name))),
      h('optgroup', { label: '刀庫' }, ...TOOLS.map((q) => h('option', { value: `T${q.id}`, selected: shelf === q }, toolName(q)))));
    const most = (key: 'vc' | 'fz' | 'peak') => Math.max(0, ...ops.map((o) => o[key])), fact = (label: string, v: string, hot = false) => h('span', hot ? { class: 'hot' } : {}, label + ' ', h('b', {}, v));
    const lim = t && feedLimit(t, mat), rated = t && t.type !== 'tap' && t.type !== 'ream' && most('vc') > 0;
    list.append(h('details', { class: 'op', open: k === state.open, ontoggle: (e: Event) => { if ((e.target as HTMLDetailsElement).open) state.open = k; else if (state.open === k) state.open = -1; } },
      h('summary', {}, h('b', {}, id === NONE ? '沒寫刀號' : `T${id}`), h('small', t ? {} : { class: 'blank' }, t ? toolName(t) : '還沒選'), h('span', {}, ops.length ? mmss(ops.reduce((a, o) => a + o.time, 0)) : '')),
      h('div', { class: 'fields' }, h('label', { class: 'wide' }, '刀具', pick),
        ...(t ? [numberField('直徑 mm', t.d, 0.1, 100, 0.1, resize),
          t.type === 'flat' && t.cr ? num('底部圓角 R mm', 'cr', t.cr, 0.05, t.d / 2) : t.type === 'drill' || t.type === 'vee' ? num('尖端角度 °', 'angle', tipAngle(t), 10, 179) : null,
          num('刃數', 'z', t.z, 1, 12), num('刃長 mm', 'flute', t.flute, 0.5, 200), num('伸出刀把 mm', 'out', t.out, 5, 250)].filter((q) => q !== null) : [])),
      rated ? h('div', { class: 'facts' }, fact('切削速度', `${most('vc').toFixed(0)} / ${mat.vc} m/min`, most('vc') > mat.vc * 1.01),
        fact(t!.type === 'drill' ? '每轉進給' : '每刃進給', `${most('fz').toFixed(3)} / ${lim!.toFixed(3)} mm`, most('fz') > lim! * 1.01), fact('最高負載', loadText(most('peak')), most('peak') > 100)) : null,
      h('p', { class: 'muted small told' }, told ? `檔案寫：${told.text}` : '檔案沒有寫這是什麼刀。')));
  });
  box.append(list, h('p', { class: 'muted small' }, '刃長、伸出長度先用常見的比例，會影響刀把和刃長的檢查，照你的刀改。'));
  if (s.mine) box.append(h('div', { class: 'row' }, link('照檔案重新填', () => edit(() => { adopt(state.gcode ?? EXAMPLE, s.file); state.open = firstBlank(); reframe = true; }))));
  return box;
}

/* G 碼：只畫看得到的行，幾萬行也順 */
const LINE = 20;
let codeBox: HTMLElement | null = null;
function paintCode() {
  if (!codeBox) return;
  const all = lines(), from = Math.max(0, Math.floor(codeBox.scrollTop / LINE) - 10), to = Math.min(all.length, from + Math.ceil(codeBox.clientHeight / LINE) + 20);
  const ol = codeBox.firstElementChild as HTMLElement;
  ol.style.height = `${all.length * LINE}px`;
  ol.style.paddingTop = `${from * LINE}px`;
  const bad = state.mark >= 0 ? state.mark : state.result?.halt ?? -1;
  ol.replaceChildren(...all.slice(from, to).map((s, i) => h('li', { class: `${from + i === shownLine ? 'now' : ''} ${from + i === bad ? 'bad' : ''} ${/^\s*[(;]/.test(s) ? 'note' : ''}`, onclick: () => { play(false); jump(from + i); } }, h('span', {}, String(from + i + 1)), s)));
}
function followLine(line = state.mark >= 0 ? state.mark : shownLine) {
  if (!codeBox?.isConnected) return;
  paintCode(); // 先撐開高度才捲得動
  const y = line * LINE, { scrollTop: t, clientHeight: H } = codeBox;
  if (y < t + 40 || y > t + H - 60) codeBox.scrollTop = Math.max(0, y - H / 3);
  paintCode();
}
/** 跳到第 line 行開始執行的時間 */
function jump(line: number) {
  const c = state.result?.chunks;
  if (!c) return;
  state.mark = -1;
  const q = c.line.findIndex((l) => l >= line);
  if (q >= 0) seek(q ? c.t[q - 1]! + 1e-6 : 0);
}
/** 看有問題的那一行：有動作就跳到那個時間，沒有的話翻到 G 碼那一行 */
function look(line: number) {
  play(false);
  if (state.result!.chunks.line.includes(line)) { jump(line); return; }
  state.mark = line; state.tab = 'code'; state.editing = false;
  drawTabs(); drawBody();
}
function openButton() {
  const pick = h('input', { type: 'file', accept: '.nc,.tap,.gcode,.gc,.txt,.cnc,.ngc,.mpf,.min,.eia', hidden: true, onchange: (e: Event) => {
    const f = (e.target as HTMLInputElement).files?.[0];
    if (f) void openFile(f);
  } });
  return h('label', { class: 'file', style: 'display:inline-flex;align-items:center', tabIndex: 0, onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') pick.click(); } }, '開啟檔案', pick);
}
const notice = () => (state.notice ? h('div', { class: 'issue error', role: 'alert' }, h('span', {}, state.notice)) : null);
function codePanel() {
  if (state.editing) {
    codeBox = null;
    const area = h('textarea', { spellcheck: false, value: state.draft ?? state.result?.gcode ?? state.gcode ?? EXAMPLE, 'aria-label': 'G 碼', oninput: () => { state.draft = area.value; } });
    return h('div', { class: 'stack' }, h('div', { class: 'row' },
      h('button', { type: 'button', class: 'primary', onclick: () => {
        state.gcode = area.value; state.editing = false; state.draft = null; state.mark = -1; toEnd = false;
        if (custom()) {
          const same = () => JSON.stringify({ ...state.part.setup, told: 0 }), was = same();
          adopt(area.value, state.part.setup!.file, true);
          state.open = firstBlank(); reframe = true;
          if (state.open >= 0 || same() !== was) state.tab = 'ops'; // 猜的結果變了，讓使用者看一眼
        }
        drawTabs(); recompute();
      } }, '套用'),
      h('button', { type: 'button', onclick: () => { state.editing = false; state.draft = null; drawBody(); } }, '取消')), area);
  }
  codeBox = h('div', { class: 'code', tabIndex: 0, 'aria-label': 'G 碼', onscroll: paintCode }, h('ol'));
  return h('div', { class: 'stack' },
    h('div', { class: 'row' },
      h('button', { type: 'button', onclick: () => { play(false); state.editing = true; drawBody(); } }, '編輯'),
      openButton(),
      h('button', { type: 'button', disabled: !state.result, onclick: () => save(state.part.setup?.file || `${state.part.id}.nc`, state.result!.gcode) }, '下載 .nc')), notice(),
    h('p', { class: 'muted small' }, `共 ${lines().length.toLocaleString()} 行。點任一行，畫面會跳到那裡。`), codeBox);
}

function checkPanel() {
  const r = state.result;
  if (!r) return h('p', { class: 'muted' }, '計算中');
  const stat = (k: string, v: string) => h('div', {}, h('dt', {}, k), h('dd', {}, v));
  const found = r.issues.filter((i) => i.level !== 'info'), assumed = r.issues.filter((i) => i.level === 'info');
  const go = (line: number) => (line >= 0 ? link(`看第 ${line + 1} 行`, () => look(line)) : null);
  return h('div', { class: 'stack' },
    h('dl', { class: 'sum' }, stat('加工時間', mmss(r.time)), stat('最高負載', `${r.peak.toFixed(0)}%`), stat('切除體積', `${(r.volume / 1000).toFixed(1)} cm³`),
      ...(r.target ? [stat('最多過切', `${Math.abs(r.over).toFixed(3)} mm`), stat('最多殘留', `${r.under.toFixed(3)} mm`)] : [])),
    found.length ? null : h('p', { class: 'pass' }, r.target ? '檢查都通過：沒有撞刀、過切或超過建議值。' : '檢查都通過：沒有撞刀，也沒有超過建議值。'),
    ...found.map((i) => h('div', { class: `issue ${i.level}` }, h('b', {}, i.title), h('span', {}, i.detail),
      i.fix ? link(i.fix === 'tool' ? '去選刀' : '去設定', () => { if (i.fix === 'tool') pickTool(); else { state.tab = 'ops'; drawTabs(); drawBody(); $('body').scrollTop = 0; } }) : go(i.line))),
    assumed.length ? h('div', {}, h('h3', {}, '讀這個檔案時的假設'), h('ul', { class: 'assumed' }, ...assumed.map((i) => h('li', {}, `${i.title}。${i.detail}`, go(i.line))))) : null,
    h('p', { class: 'muted small' }, `檢查項目：快移撞料、刀把、虎鉗、床台、刃長、行程、主軸、切削速度、進給、負載、空切${r.target ? '、過切' : ''}。負載取主軸功率（${MACHINE.spindleKw} kW）和刀具撓曲中較接近上限的一個。材料常數是估計值，沒有在真實機台驗證；上機前仍要用控制器的圖形模擬和空跑確認。`));
}

function record() {
  if (!state.result) return;
  state.runs.push(makeRun(state.part, state.result, state.gcode !== null));
  storeRuns(state.runs);
  state.tab = 'runs';
  drawTabs(); drawBody();
}
function runsPanel() {
  const mine = state.runs.filter((r) => r.part === state.part.id), first = mine[0];
  const box = h('div', { class: 'stack' }, h('div', {}, h('h2', {}, '參數實驗')),
    h('p', { class: 'muted' }, '改工法、記錄、再比較，看加工時間、最高負載和殘留高度怎麼變。'),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'primary', disabled: !state.result, onclick: record }, '記錄目前的工法'),
      mine.length ? h('button', { type: 'button', onclick: () => save(`${state.part.id}-runs.csv`, toCsv(mine), 'text/csv') }, '下載 CSV') : null,
      mine.length ? h('button', { type: 'button', onclick: () => { state.runs = state.runs.filter((r) => r.part !== state.part.id); storeRuns(state.runs); drawBody(); } }, '清除') : null));
  if (!first) { box.append(h('p', { class: 'muted' }, `${state.part.name}還沒有紀錄。先記錄一次預設工法當基準。`)); return box; }
  const body = h('tbody');
  mine.forEach((r, k) => {
    const d = (r.time / first.time - 1) * 100;
    body.append(
      h('tr', {}, h('td', {}, `第 ${k + 1} 次`), h('td', {}, mmss(r.time)), h('td', { class: !k || Math.abs(d) < 0.5 ? '' : d < 0 ? 'better' : 'worse' }, k ? `${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d).toFixed(0)}%` : '基準'),
        h('td', { class: r.peak > 100 ? 'worse' : '' }, `${r.peak.toFixed(0)}%`), h('td', {}, r.scallop === null ? '無' : `${(r.scallop * 1000).toFixed(1)} µm`)),
      h('tr', { class: 'what' }, h('td', { colSpan: 5 }, r.what, r.errors ? h('span', { class: 'worse' }, `（有 ${r.errors} 個錯誤）`) : null)));
  });
  box.append(h('table', { class: 'runs' }, h('thead', {}, h('tr', {}, ...['', '時間', '比基準', '最高負載', '殘留高度'].map((s) => h('th', {}, s)))), body),
    h('p', { class: 'muted small' }, '殘留高度是球刀相鄰兩刀之間的理論值，只有曲面精修才有。紀錄存在這個瀏覽器裡。'));
  return box;
}

/* ---------- 啟動 ---------- */
$('play').onclick = () => play(!state.playing);
$('restart').onclick = () => { play(false); seek(0); };
$('finish').onclick = () => { play(false); if (state.result) seek(state.result.time); };
$('theme').onclick = () => {
  const t = isDark() ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('theme', t); } catch { /* 存不了就只在這次生效 */ }
  drawTheme(); track.redraw();
};
addEventListener('keydown', (e) => {
  if (e.key !== ' ' || (e.target as HTMLElement).closest('input, select, textarea, button, summary, a')) return;
  e.preventDefault();
  play(!state.playing);
});
/* 把檔案拖進視窗就能開 */
const dragging = (on: boolean) => { $('drop').hidden = !on; };
addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); dragging(true); } });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) dragging(false); });
addEventListener('drop', (e) => {
  dragging(false);
  const f = e.dataTransfer?.files[0];
  if (f) { e.preventDefault(); void openFile(f); }
});
document.fonts?.ready.then(() => track.redraw());
drawTheme();
drawViewbar();
const start = location.hash.slice(1) as PartId;
if (PARTS.some((p) => p.id === start) && start !== PARTS[0]!.id) choose(start);
else { drawParts(); drawTabs(); drawBody(); recompute(); }
requestAnimationFrame(frame);
if (import.meta.env.DEV || new URLSearchParams(location.search).has('debug')) Object.assign(window, { sim: { state, seek, view, choose } });
