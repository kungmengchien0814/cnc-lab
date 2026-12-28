import { simulate, type Job } from './core/simulate.ts';

self.onmessage = (e: MessageEvent<{ id: number; job: Job }>) => {
  const { id, job } = e.data;
  try {
    const r = simulate(job);
    const c = r.chunks;
    const buffers = [c.p, c.t, c.load, c.f, c.s, c.line, c.tool, c.op, c.rapid, ...r.snapshots.flatMap((s) => [s.h, s.by]), ...(r.target ? [r.target] : [])].map((a) => a.buffer as ArrayBuffer);
    postMessage({ id, result: r }, { transfer: buffers });
  } catch (err) {
    postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
