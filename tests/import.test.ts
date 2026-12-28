import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generate } from '../src/core/cam.ts';
import { parse, type Move } from '../src/core/gcode.ts';
import { partById, PARTS } from '../src/core/parts.ts';
import { decode, guess, resOf, stockOf, told, type Setup } from '../src/core/setup.ts';
import { simulate } from '../src/core/simulate.ts';
import { toolName, usual } from '../src/core/tools.ts';

const near = (a: number, b: number, tol: number, what = '') => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} 應接近 ${b}`);
const HEAD = 'G21 G90 G54\nT1 M6\nS6000 M3\nG43 H1 Z30.\n';
const feeds = (gcode: string) => parse(HEAD + gcode).moves.filter((m) => !m.rapid);
const length = (ms: Move[]) => ms.reduce((s, m) => s + Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1], m.b[2] - m.a[2]), 0);
/** 照網站開啟檔案的方式：先猜設定，再模擬 */
function open(gcode: string, change: (s: Setup) => void = () => {}) {
  const part = structuredClone(partById('custom')), { setup, material } = guess(parse(gcode, { length: () => 0 }), 'a.nc');
  change(setup);
  Object.assign(part, { setup, material, stock: stockOf(setup), res: Math.max(0.2, resOf(setup)) });
  return { setup, part, result: simulate({ part, text: ['', ''], gcode }) };
}
const problems = (r: ReturnType<typeof open>['result']) => r.issues.filter((i) => i.level !== 'info').map((i) => i.title);

test('註解裡的刀具：各家 CAM 的寫法', () => {
  const cases: [string, 'mm' | 'inch', string | null][] = [
    ['T1 D=10. CR=0. - ZMIN=-5. - FLAT END MILL', 'mm', 'Ø10 平刀'], ['T2 D=6. CR=3. - ZMIN=-12. - BALL END MILL', 'mm', 'Ø6 球刀'], ['T3 D=12. CR=1. - ZMIN=-4. - BULLNOSE END MILL', 'mm', 'Ø12 R1 圓鼻刀'],
    ['T4 D=50. CR=0. TAPER=45DEG - ZMIN=0. - FACE MILL', 'mm', 'Ø50 面銑刀'], ['T5 D=6.8 CR=0. TAPER=118DEG - ZMIN=-22. - DRILL', 'mm', 'Ø6.8 鑽頭'], ['T6 D=10. CR=0. TAPER=45DEG - ZMIN=-1. - CHAMFER MILL', 'mm', 'Ø10 90° 雕刻刀'],
    ['T7 D=8. CR=0. - ZMIN=-15. - RIGHT HAND TAP', 'mm', 'Ø8 絲攻'], ['T8 D=10. CR=0. TAPER=90DEG - ZMIN=-2. - SPOT DRILL', 'mm', 'Ø10 90° 鑽頭'], ['T1  D=0.25 CR=0 - ZMIN=-0.2 - flat end mill', 'inch', 'Ø6.35 平刀'],
    [' T1 |  10. FLAT ENDMILL | H1 ', 'mm', 'Ø10 平刀'], ['T239 | 1/4 FLAT ENDMILL | H239 | D239 | TOOL DIA. - .25', 'inch', 'Ø6.35 平刀'], ['T5 | 10. BULL ENDMILL 1. RAD | H5 | D5', 'mm', 'Ø10 R1 圓鼻刀'], ['T3 | M8X1.25 TAP RH | H3', 'mm', 'Ø8 絲攻'],
    ['12. FLAT ENDMILL TOOL - 1 DIA. OFF. - 41 LEN. - 1 DIA. - 12.', 'mm', 'Ø12 平刀'], ['3/8 EM CRB 2FL 1 LOC', 'inch', 'Ø9.525 平刀'], ['Tool: 201 1/4" Flat Endmill', 'mm', 'Ø6.35 平刀'], ['TOOL/MILL,6.35, 0.00, 0.00, 0.00', 'mm', 'Ø6.35 平刀'],
    ['D10R1', 'mm', 'Ø10 R1 圓鼻刀'], ['球刀 R3', 'mm', 'Ø6 球刀'], ['Ø6.8 鑽頭', 'mm', 'Ø6.8 鑽頭'], ['M6 絲攻', 'mm', 'Ø6 絲攻'], ['T2 D10平刀 4刃', 'mm', 'Ø10 平刀'], ['60DEG V-BIT 12.7MM', 'mm', 'Ø12.7 60° 雕刻刀'],
    ['T12 10MM DRILL', 'mm', 'Ø10 鑽頭'], ['1 = End Mill {6 mm}', 'mm', 'Ø6 平刀'], ['TOOL/MILL,0.25, 0.125, 0.000, 0.000', 'inch', 'Ø6.35 球刀'],
    ['T1 = 3/4" 2-FLUTE FLATE END MILL', 'inch', 'Ø19.05 平刀'], ['30 = V-Bit - 60 DEG 3/8 CD 3/8 FL 1/8 SHK 3/8 OAL C 2F SB', 'inch', 'Ø9.525 60° 雕刻刀'], ['Tool: 1/4 in Carbide End Mill', 'mm', 'Ø6.35 平刀'],
    ['T1 - 1/2 FLAT ENDMILL - H1 - D1 - D0.5000"', 'inch', 'Ø12.7 平刀'], ['T1 is a 1/2" end mill', 'inch', 'Ø12.7 平刀'], ['TOOL/MILL,0.1,0.05,0.000,0', 'mm', 'Ø0.1 球刀'],
    // 看不出來的不能亂猜
    ['D10', 'mm', null], ['#7 DRILL', 'inch', null], ['CIRCULAR POCKET', 'mm', null], ['PROFILE ROUGH', 'mm', null], ['2D POCKET1', 'mm', null], ['T4 DRILL 8X6.6', 'mm', null],
  ];
  for (const [text, unit, want] of cases) {
    const t = told(text, unit), tool = t.type && t.d ? usual(1, t.type, t.d, { cr: t.cr, angle: t.angle }) : null;
    assert.equal(tool && toolName(tool), want, text);
  }
});

test('網站自己產生的程式重新開啟，毛胚、零點、刀具和結果都一樣', () => {
  for (const p of PARTS.filter((q) => q.id !== 'custom')) {
    const code = generate(p, ['Hello', '']), made = simulate({ part: structuredClone(p), text: ['Hello', ''], gcode: null }), { setup, part, result } = open(code);
    assert.deepEqual([setup.w, setup.d, setup.h, setup.zero], [p.stock.w, p.stock.d, p.stock.top - p.stock.bottom, { x: 0, y: 0, face: 'top', above: p.stock.top }], p.id);
    assert.equal(part.material, p.material);
    assert.ok(setup.sized && setup.placed && setup.known);
    assert.deepEqual(result.issues, [], p.id);
    near(result.time, made.time, 0.1, p.id);
    near(result.peak, made.peak, 3, p.id);
  }
});

test('圓弧的座標四捨五入過也要能開：英吋 3 位、公制 2 位', () => {
  let n = 0;
  for (const [unit, places, k] of [['G20', 3, 1 / 25.4], ['G21', 2, 1]] as const) for (let q = 0; q < 4000; q++) {
    const u = (s: number) => { const v = Math.sin(q * 12.9898 + s * 78.233) * 43758.5453; return v - Math.floor(v); }, w = (v: number) => v.toFixed(places);
    const r = (0.6 + 40 * u(1)) * k, a = 6.283 * u(2), b = a + 0.5 + 5 * u(3), x = 60 * u(4) * k, y = 60 * u(5) * k;
    const p = parse(`${unit} G90\nT1 M6\nS6000 M3\nG43 H1 Z1.\nG0 X${w(x + r * Math.cos(a))} Y${w(y + r * Math.sin(a))}\nG3 X${w(x + r * Math.cos(b))} Y${w(y + r * Math.sin(b))} I${w(-r * Math.cos(a))} J${w(-r * Math.sin(a))} F10.\nM30`);
    assert.equal(p.halt, -1, p.issues[0]?.detail);
    n++;
  }
  assert.equal(n, 8000);
});

test('零點：左前角、正中央、右後角、底面', () => {
  const square = (x0: number, y0: number, z: number, safe: number) => `(T1 D=6. - FLAT END MILL)\n${HEAD}G0 X${x0}. Y${y0}. Z${safe}.\nG1 Z${z}. F300\nX${x0 + 60}.\nY${y0 + 40}.\nX${x0}.\nY${y0}.\nG0 Z${safe}.\nM30`;
  for (const [x0, y0, z, safe, x, y, face, w, d] of [[10, 10, -2, 5, -1, -1, 'top', 80, 60], [-30, -20, -2, 5, 0, 0, 'top', 70, 50], [-70, -50, -2, 5, 1, 1, 'top', 80, 60], [10, 10, 18, 25, -1, -1, 'bottom', 80, 60]] as const) {
    const { setup, part, result } = open(square(x0, y0, z, safe));
    assert.deepEqual([setup.zero.x, setup.zero.y, setup.zero.face, setup.w, setup.d], [x, y, face, w, d]);
    assert.ok(!setup.sized && !setup.placed);
    // 切削範圍要在毛胚中間
    near(part.stock.cx! + 0, x0 + 30, 0.01); near(part.stock.cy! + 0, y0 + 20, 0.01);
    assert.deepEqual(problems(result), []);
    // 6 mm 寬、200 mm 長、四個角各補一塊
    near(result.volume / ((face === 'top' ? 2 : part.stock.top - 18) * (200 * 6 + 0.86 * 9)), 1, 0.05);
  }
});

test('G18、G19 的圓弧：方向從正的那一端看，G2 是順時針', () => {
  // 圓心在起點右邊 10：G18 從 +Y 看，X 往左，所以 G3 才是往上走的四分之一圈
  const up = feeds('G0 X0. Y0. Z0.\nG18 G3 X10. Z10. I10. K0. F100'), long = feeds('G0 X0. Y0. Z0.\nG18 G2 X10. Z10. I10. K0. F100');
  near(length(up), Math.PI * 5, 0.01); near(length(long), Math.PI * 15, 0.02);
  for (const m of up) near(Math.hypot(m.b[0] - 10, m.b[2]), 10, 0.001);
  const side = feeds('G0 X0. Y0. Z0.\nG19 G2 Y10. Z10. J10. K0. F100');
  near(length(side), Math.PI * 5, 0.01);
  for (const m of side) { near(Math.hypot(m.b[1] - 10, m.b[2]), 10, 0.001); assert.equal(m.b[0], 0); }
  // CAM 常見的垂直進刀：從 Z1 切弧到 Z0，最後要和水平的切削相切
  const lead = feeds('G0 X11. Y0. Z1.\nG18 G3 X10. Z0. I-1. K0. F100'), end = lead.at(-1)!;
  near(length(lead), Math.PI / 2, 0.01);
  near((end.b[0] - end.a[0]) / length([end]), -1, 0.01);
});

test('鑽孔循環：回到哪裡、停多久、重複的孔位', () => {
  const holes = (g: string) => { const p = parse(HEAD + `G0 X0. Y0. Z20.\n${g}\nX10.\nG80\nG0 Z30.\nM30`); return { p, ends: p.moves.filter((m) => !m.rapid).map((m) => [m.b[0], m.b[2]]) }; };
  assert.deepEqual(holes('G98 G81 X0. Y0. Z-5. R2. F100').ends, [[0, -5], [10, -5]]);
  // G85 用進給退回 R 點
  assert.deepEqual(holes('G99 G85 X0. Y0. Z-5. R2. F100').ends, [[0, -5], [0, 2], [10, -5], [10, 2]]);
  assert.deepEqual(holes('G99 G73 X0. Y0. Z-5. R1. Q3. F100').ends, [[0, -2], [0, -5], [10, -2], [10, -5]]);
  const between = (g: string) => holes(g).p.moves.filter((m) => m.rapid && m.a[0] === 0 && m.b[0] === 10)[0]!.a[2];
  assert.equal(between('G98 G81 X0. Y0. Z-5. R2. F100'), 20);
  assert.equal(between('G99 G81 X0. Y0. Z-5. R2. F100'), 2);
  assert.deepEqual([...holes('G99 G82 X0. Y0. Z-5. R2. P500 F100').p.dwell.values()].filter((v) => v < 8), [0.5, 0.5]);
  // 先寫參數、下一行才給孔位
  assert.deepEqual(holes('G99 G83 R1. Z-5. Q6. K0 F100\nX0. Y0.').ends, [[0, -5], [10, -5]]);
});

test('看不懂會改變位置的指令，就停在那一行', () => {
  for (const [code, title] of [
    ['G41 D1 X5.', '不支援 G41'], ['G68 X0. Y0. R30.', '不支援 G68'], ['M98 P1000', '不支援 M98'], ['G92 X0. Y0.', '不支援 G92'], ['G52 X5.', '不支援 G52'], ['G0 A90.', '沒有 A 軸'], ['G55 X0.', '中途換成 G55'],
    ['#100=5.', '不支援巨集程式'], ['G2 X5. Y5. R1.', '圓弧半徑太小'], ['HELLO', '有看不懂的字'],
  ] as const) {
    const p = parse(`${HEAD}G0 X0. Y0.\n${code}\nG1 X50. F100\nM30`);
    assert.equal(p.halt, 5, code);
    assert.equal(p.issues.find((i) => i.level === 'error')?.title, title);
    assert.ok(!p.moves.some((m) => m.line > 5), `${code} 後面不能再動`);
  }
  // 這些不影響位置，照做
  const fine = parse(`G21 G17 G40 G49 G80 G90 G54\nG5.1 Q1\nG64 P0.01\nT1 M6\nG55 S5000 M3\nG43 H1 Z5.\nG0 A0. X0. Y0.\nG52 X0. Y0. Z0.\nG61\nG1 Z-1. F100\nM88\nM9\nG91 G28 Z0.\nG69\nM30`);
  assert.equal(fine.halt, -1);
  assert.deepEqual(fine.issues.filter((i) => i.level !== 'info'), []);
});

test('檔案沒有寫清楚的刀留白，選了才算切削', () => {
  const code = `(T1 D=10. - FLAT END MILL)\n${HEAD}G0 X20. Y20. Z5.\nG1 Z-2. F300\nX60.\nG0 Z20.\nT7 M6\nS3000 M3\nG43 H7 Z20.\nG0 X20. Y40. Z5.\nG1 Z-2. F300\nX60.\nG0 Z20.\nM30`;
  const a = open(code);
  assert.equal(a.setup.tools[7], null);
  assert.deepEqual(problems(a.result), ['還沒選 T7 是哪一支刀']);
  const b = open(code, (s) => { s.tools[7] = usual(7, 'ball', 8); });
  assert.deepEqual(problems(b.result), []);
  assert.ok(b.result.volume > a.result.volume * 1.4);
  assert.deepEqual(b.result.ops.map((o) => o.name), ['T1', 'T7']);
});

test('別人的檔案常見的寫法：T0 也是一支刀、自己設定零點、從頭到尾沒有 Z', () => {
  // CamBam：刀號 0，直徑寫在冒號後面，種類沒有寫
  const cambam = open('( T0 : 3.175 )\nG21 G90 G64 G40\nG0 Z3.0\nT0 M6\n( Roughing )\nM3 S1000\nG0 X10. Y10.\nG1 F300.0 Z-1.0\nX40.\nG0 Z3.\nM30');
  assert.equal(cambam.setup.tools[0], null);
  assert.equal(cambam.setup.told[0]?.d, 3.175);
  assert.deepEqual(problems(cambam.result), ['還沒選 T0 是哪一支刀']);
  // 還沒動就設定零點沒關係，走到一半才換就要停
  assert.equal(parse('G21 G90\nG10 L2 P1 X0. Y0. Z0.\nG55\nG92 X0. Y0. Z5.\nT1 M6\nG0 X1.\nM30').halt, -1);
  assert.equal(parse('G21 G90\nT1 M6\nG0 X1.\nG92 X0.\nM30').halt, 3);
  // Carbide Create：換刀寫成 M0 加註解
  const carbide = open('%\n(STOCK/BLOCK,100.0, 60.0, 12.0, 0.000, 0.000, 12.000)\n(X0 Y0 is top right corner)\nG90\nG21\n(TOOL/MILL,3.175,0.000,0.000,0)\nM0 ;T102\nM3 S10000\nG0 X-50. Y-30. Z5.\nG1 Z-1. F200\nX-20.\nG0 Z5.\n(TOOL/MILL,6.35,0.000,0.000,0)\nM0 ;T201\nM3 S10000\nG0 X-50. Y-20.\nG1 Z-1. F200\nX-20.\nG0 Z5.\nM30');
  assert.deepEqual(Object.values(carbide.setup.tools).map((t) => t && toolName(t)), ['Ø3.175 平刀', 'Ø6.35 平刀']);
  assert.deepEqual([carbide.setup.w, carbide.setup.d, carbide.setup.h, carbide.setup.zero.x, carbide.setup.zero.y], [100, 60, 12, 1, 1]);
  // 雷射切割的程式
  const laser = open('G21 G90\nM3 S100\nG0 X5. Y5.\nG1 X50. F1000\nM30', (s) => { s.tools[-1] = usual(-1, 'flat', 1); });
  assert.deepEqual([laser.setup.zero.face, laser.setup.h], ['top', 10]);
  assert.deepEqual(problems(laser.result), ['完全沒有切到材料']);
  assert.equal(parse('G21\nG92 E0\nG1 X1. E1.').issues.find((i) => i.level === 'error')?.title, '不支援 G92 E');
});

test('零點或毛胚不對的時候要說出來', () => {
  const code = `(T1 D=10. - FLAT END MILL)\n(STOCK 100 X 60 X 20 MM)\n${HEAD}G0 X20. Y20. Z5.\nG1 Z-2. F300\nX80.\nY40.\nX20.\nG0 Z20.\nM30`;
  assert.deepEqual(problems(open(code).result), []);
  // 零點在左前角的程式當成正中央：大半路徑在外面
  assert.ok(problems(open(code, (s) => { s.zero.x = s.zero.y = 0; }).result).includes('有很多路徑在毛胚外面'));
  // 零點其實在頂面，當成底面：刀都在毛胚下面
  assert.ok(problems(open(code, (s) => { s.zero.face = 'bottom'; }).result).some((t) => /虎鉗|底面/.test(t)));
  // 都走在頂面上方
  assert.deepEqual(problems(open(code.replace('Z-2.', 'Z1.'), (s) => { s.zero.face = 'top'; }).result), ['完全沒有切到材料']);
  // 選成鑽頭
  assert.ok(problems(open(code, (s) => { s.tools[1] = usual(1, 'drill', 10); }).result).includes('鑽頭橫著切'));
});

test('檔案：Big5 註解、換行、不是文字檔', () => {
  assert.equal(decode(new TextEncoder().encode('(鑽頭)\r\nG0 X1.')), '(鑽頭)\r\nG0 X1.');
  assert.equal(decode(new Uint8Array([0x28, 0xc6, 0x70, 0xc0, 0x59, 0x29])), '(鑽頭)');
  assert.equal(decode(new Uint8Array(400).map((_, i) => i % 7)), null);
  assert.equal(parse('G21\rG0 X1.\rG1 X2. F100').moves.length, 2);
});
