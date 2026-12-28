import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cut, Field } from '../src/core/field.ts';
import { engravable, textLines } from '../src/core/font.ts';
import { parse } from '../src/core/gcode.ts';
import { maze, MAZE, partById, PARTS, type Part } from '../src/core/parts.ts';
import { simulate } from '../src/core/simulate.ts';
import { scallop, TOOLS } from '../src/core/tools.ts';

const tool = (id: number) => TOOLS.find((t) => t.id === id)!;
const near = (a: number, b: number, tol: number, what = '') => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} 應接近 ${b}`);
const TEXT: [string, string] = ['Hello', ''];
const custom = (gcode: string) => simulate({ part: structuredClone(partById('custom')), text: TEXT, gcode });
const titles = (gcode: string) => custom(gcode).issues.map((i) => i.title);
const HEAD = 'G21 G90\nT2 M6\nS8000 M3\n';

test('平刀直線切削的體積等於溝槽加兩端半圓', () => {
  const f = new Field(60, 40, 0.1, 0), r = cut(f, tool(2), -10, 0, -2, 10, 0, -2, 1);
  near(r.volume, (20 * 10 + Math.PI * 25) * 2, 6);
});

test('球刀斜線掃掠：分成很多小段切，結果和一次切完相同', () => {
  const a = new Field(40, 20, 0.2, 0), b = new Field(40, 20, 0.2, 0);
  cut(a, tool(4), -10, 0, -1, 10, 0, -6, 1);
  for (let k = 0; k < 400; k++) { const p = (q: number) => [-10 + q / 20, -1 - q / 80] as const; const [x0, z0] = p(k), [x1, z1] = p(k + 1); cut(b, tool(4), x0, 0, z0, x1, 0, z1, 1); }
  a.h.forEach((z, k) => near(z, b.h[k]!, 0.01));
});

test('圓弧：I/J 與 R 寫法走同一條路，整圓長度正確', () => {
  const len = (s: string) => parse('G90 G0 X10. Y0. Z0.\n' + s).moves.filter((m) => !m.rapid).reduce((v, m) => v + Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1]), 0);
  near(len('G3 X0. Y10. I-10. J0. F100'), Math.PI * 5, 0.02);
  near(len('G3 X0. Y10. R10. F100'), Math.PI * 5, 0.02);
  near(len('G2 X0. Y10. R10. F100'), Math.PI * 5, 0.02);
  near(len('G3 X0. Y10. R-10. F100'), Math.PI * 15, 0.05);
  near(len('G2 I-10. F100'), Math.PI * 20, 0.05);
});

test('增量座標、英制與啄鑽循環', () => {
  const p = parse('G90 G0 X0. Y0. Z0.\nG91 G1 X5. F100\nX5.\nG20 X1.\n').moves;
  near(p.at(-1)!.b[0], 35.4, 1e-6);
  const d = parse('G90 G98 G0 Z5.\nG83 X1. Y2. Z-9. R1. Q4. F100\nX3.\nG80').moves;
  assert.deepEqual([...new Set(d.filter((m) => !m.rapid).map((m) => m.b[2]))], [-3, -7, -9]);
  assert.deepEqual(d.at(-1)!.b, [3, 2, 5]);
});

for (const part of PARTS.filter((p) => p.id !== 'custom'))
  test(`預設工法：${part.name}沒有錯誤，成品符合圖面`, () => {
    const r = simulate({ part: structuredClone(part), text: TEXT, gcode: null });
    assert.deepEqual(r.issues, []);
    near(r.over, 0, 0.02, '過切'); near(r.under, 0, 0.03, '殘留');
  });

test('迷宮：每一格都到得了，只有一條路，同一個編號每次都一樣', () => {
  const { n, pitch } = MAZE;
  for (let seed = 1; seed <= 300; seed++) {
    const next = new Map<string, string[]>(), id = (x: number, y: number) => `${Math.round(x / pitch)},${Math.round(y / pitch)}`;
    const add = (a: string, b: string) => { if (!next.has(a)) next.set(a, []); next.get(a)!.push(b); };
    let steps = 0;
    for (const run of maze(seed).runs) for (let k = 1; k < run.length; k++) {
      const [x0, y0] = run[k - 1]!, [x1, y1] = run[k]!, m = Math.round((Math.abs(x1 - x0) + Math.abs(y1 - y0)) / pitch);
      assert.ok(x0 === x1 || y0 === y1);
      for (let j = 0; j < m; j++, steps++) {
        const a = id(x0 + ((x1 - x0) * j) / m, y0 + ((y1 - y0) * j) / m), b = id(x0 + ((x1 - x0) * (j + 1)) / m, y0 + ((y1 - y0) * (j + 1)) / m);
        add(a, b); add(b, a);
      }
    }
    // n² 格用 n² − 1 段路全部連起來，就一定沒有繞圈，也沒有走兩次的路
    const seen = new Set(['0,0']);
    for (const c of seen) for (const q of next.get(c)!) seen.add(q);
    assert.deepEqual([steps, seen.size], [n * n - 1, n * n], `第 ${seed} 號`);
  }
  assert.deepEqual(maze(99), maze(99));
  assert.notDeepEqual(maze(99), maze(100));
  assert.deepEqual(maze(99).goal, [0, 0]);
});

test('換成別的迷宮，預設工法一樣能用', () => {
  for (const seed of [1, 2024, 9999]) {
    const r = simulate({ part: { ...structuredClone(partById('maze')), seed }, text: TEXT, gcode: null });
    assert.deepEqual(r.issues, [], `第 ${seed} 號`);
    near(r.over, 0, 0.02, '過切'); near(r.under, 0, 0.03, '殘留');
  }
});

test('刻字：保留大小寫，刻不出來的字拿掉，太長就縮小', () => {
  assert.equal(engravable('Hello 你好 2026!'), 'Hello 2026');
  const box = (s: string) => { const p = textLines(s, 5, 3, 16, 84).lines.flat(), x = p.map((q) => q[0]), y = p.map((q) => q[1]); return [Math.min(...x), Math.max(...x), Math.min(...y), Math.max(...y)] as const; };
  const [x0, x1, y0, y1] = box('Hello');
  near((x0 + x1) / 2, 5, 1e-9); near(y0, 3 - 8, 1e-9); near(y1, 3 + 8, 1e-9);
  const wide = box('The quick brown fox 0123');
  near(wide[1] - wide[0], 84, 1e-9);
  for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789') assert.ok(textLines(c, 0, 0, 6, 9).lines.flat().every((q) => q.every(Number.isFinite)), c);
});

test('精修刀間距加大：時間變短、殘留變多', () => {
  const run = (ae: number) => { const p: Part = structuredClone(partById('mould')); p.ops[1]!.ae = ae; return simulate({ part: p, text: TEXT, gcode: null }); };
  const a = run(0.4), b = run(1.2);
  assert.ok(b.time < a.time * 0.7);
  near(scallop(6, 1.2), 0.0606, 0.0005);
  near(b.under, scallop(6, 1.2), 0.03);
});

test('會抓到的錯誤', () => {
  assert.ok(titles(HEAD + 'G0 X0. Y0. Z5.\nG0 Z-5.').includes('快速移動撞到材料'));
  assert.ok(titles('G21 G90\nT2 M6\nG0 X0. Y0. Z5.\nG1 Z-1. F100').includes('主軸沒有轉就切削'));
  assert.ok(titles(HEAD + 'G0 X0. Y0. Z5.\nG1 Z-21. F100').includes('切穿毛胚底面'));
  assert.ok(titles(HEAD + 'G0 X0. Y0. Z5.\nG1 Z-31. F100').includes('切到虎鉗底座'));
  assert.ok(titles(HEAD + 'G0 X-50. Y-34. Z5.\nG1 Z-18. F100\nX50.').includes('撞到虎鉗'));
  assert.ok(titles(HEAD + 'G0 X400. Y0.').includes('超出機台行程'));
  assert.ok(titles('G21 G90\nT9 M6\nS12000 M3\nG0 X0. Y0. Z5.\nG1 Z-5. F50').includes('Ø1 平刀刃長不夠'));
  assert.ok(titles('T9 M6\nS12000 M3\nG0 X0. Y0. Z5.\nG1 Z-1. F100\nX20. F6000').includes('Ø1 平刀進給太大'));
  assert.ok(titles(HEAD + 'G41 D1 X5. F100').includes('不支援 G41'));
  assert.ok(titles('T42 M6').includes('刀庫沒有 T42'));
  assert.ok(titles('#1=5').includes('不支援巨集程式'));
});

test('正確的程式不會誤報', () => {
  assert.deepEqual(titles(HEAD + 'G0 X-50. Y0. Z5.\nG1 Z-1. F800\nX50.\nG0 Z20.\nM30'), []);
});
