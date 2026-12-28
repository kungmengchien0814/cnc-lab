import type { Op, Part, PartId } from '../core/parts.ts';
import { partById } from '../core/parts.ts';
import type { Result } from '../core/simulate.ts';
import { MATERIALS, TOOLS, toolName } from '../core/tools.ts';

/** 參數實驗的一筆紀錄 */
export interface Run { part: PartId; time: number; peak: number; scallop: number | null; under: number; errors: number; what: string }

const KEY = 'cnc-lab-runs';
export function loadRuns(): Run[] {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}
export function storeRuns(r: Run[]) { try { localStorage.setItem(KEY, JSON.stringify(r)); } catch { /* 無痕模式存不了，忽略 */ } }

export const LABEL: Partial<Record<keyof Op, string>> = { s: 'S', f: 'F', ap: '切深', ae: '刀間距', allow: '預留', angle: '角度' };

/** 和預設工法不同的地方 */
export function changes(part: Part): string {
  const base = partById(part.id), list: string[] = [];
  if (part.material !== base.material) list.push(MATERIALS[part.material].name);
  if (part.seed !== base.seed) list.push(`第 ${part.seed} 號迷宮`);
  part.ops.forEach((op, k) => {
    const b = base.ops[k]!, d: string[] = [];
    if (op.tool !== b.tool) d.push(toolName(TOOLS.find((t) => t.id === op.tool)!));
    for (const key of ['s', 'f', 'ap', 'ae', 'allow', 'angle'] as const) if (op[key] !== b[key]) d.push(`${LABEL[key]} ${b[key]} 改 ${op[key]}`);
    if (d.length) list.push(`${op.name}：${d.join('、')}`);
  });
  return list.join('；') || '預設工法';
}

export const makeRun = (part: Part, r: Result, manual: boolean): Run => ({
  part: part.id, time: r.time, peak: r.peak, under: r.under,
  scallop: r.ops.reduce<number | null>((m, o) => (o.scallop === null ? m : Math.max(m ?? 0, o.scallop)), null),
  errors: r.issues.filter((i) => i.level === 'error').length,
  what: part.setup ? part.setup.file || (manual ? '貼上的 G 碼' : '範例程式') : manual ? '手動編輯的 G 碼' : changes(part),
});

export function toCsv(runs: Run[]): string {
  const cell = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = runs.map((r, k) => [k + 1, partById(r.part).name, r.time.toFixed(1), r.peak.toFixed(1), r.scallop?.toFixed(5), r.errors, r.what]);
  return '\ufeff' + [['次', '零件', '時間 (s)', '最高負載 (%)', '理論殘留高度 (mm)', '錯誤數', '改了什麼'], ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
}
