import type { Result } from '../core/simulate.ts';
import { opColor } from './colors.ts';
import { $, h, mmss } from './dom.ts';

/** 時間軸：橫軸是加工時間，高度是負載，直接在圖上拖曳就能跳轉 */
export class Track {
  private cv = $<HTMLCanvasElement>('load');
  private plot = document.createElement('canvas');
  private result: Result | null = null;
  private time = 0;
  private seek: (t: number) => void;

  constructor(seek: (t: number) => void) {
    this.seek = seek;
    const { cv } = this;
    const at = (e: PointerEvent) => {
      const r = cv.getBoundingClientRect();
      seek(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (this.result?.time ?? 0));
    };
    cv.addEventListener('pointerdown', (e) => { cv.setPointerCapture(e.pointerId); at(e); });
    cv.addEventListener('pointermove', (e) => { if (cv.hasPointerCapture(e.pointerId)) at(e); });
    cv.addEventListener('keydown', (e) => {
      const T = this.result?.time ?? 0, d = { ArrowRight: T / 100, ArrowLeft: -T / 100, PageUp: T / 10, PageDown: -T / 10, Home: -T, End: T }[e.key];
      if (d === undefined) return;
      e.preventDefault();
      this.seek(Math.min(T, Math.max(0, this.time + d)));
    });
    new ResizeObserver(() => this.redraw()).observe(cv);
  }

  load(r: Result) {
    this.result = r;
    this.cv.setAttribute('aria-valuemin', '0');
    this.cv.setAttribute('aria-valuemax', String(Math.round(r.time)));
    $('strip').replaceChildren(...r.ops.map((o, k) => h('span', { style: `flex:${Math.max(o.time, 0.01)} 1 0;border-color:${opColor(k + 1)}`, title: o.name }, o.time / r.time > 0.09 ? o.name : '\u00a0')));
    this.redraw();
  }

  redraw() {
    const { cv, plot, result: r } = this, dpr = Math.min(devicePixelRatio, 2);
    const w = Math.round(cv.clientWidth * dpr), H = Math.round(cv.clientHeight * dpr);
    if (!r || !w) return;
    cv.width = plot.width = w; cv.height = plot.height = H;
    const g = plot.getContext('2d')!, css = getComputedStyle(document.documentElement);
    g.fillStyle = css.getPropertyValue('--paper'); g.fillRect(0, 0, w, H);
    const top = Math.max(100, r.peak * 1.08), c = r.chunks, y = (v: number) => H - (v / top) * (H - 2);
    // 每個像素取該段時間內的最大負載
    const max = new Float32Array(w), op = new Uint8Array(w);
    for (let q = 0, from = 0; q < c.n; q++) {
      const to = c.t[q]!, a = Math.min(w - 1, Math.floor((from / r.time) * w)), b = Math.min(w - 1, Math.floor((to / r.time) * w));
      for (let x = a; x <= b; x++) if (c.load[q]! >= max[x]!) { max[x] = c.load[q]!; op[x] = c.op[q]!; }
      from = to;
    }
    for (let x = 0; x < w; x++) if (max[x]! > 0) {
      g.fillStyle = max[x]! > 100 ? '#d0342c' : opColor(op[x]!);
      g.fillRect(x, y(max[x]!), 1, H);
    }
    g.strokeStyle = css.getPropertyValue('--ink-3'); g.lineWidth = dpr; g.setLineDash([4 * dpr, 4 * dpr]);
    g.beginPath(); g.moveTo(0, y(100)); g.lineTo(w, y(100)); g.stroke();
    g.fillStyle = css.getPropertyValue('--ink-3'); g.font = `500 ${11 * dpr}px "Barlow Semi Condensed", sans-serif`; g.textBaseline = 'top';
    g.fillText('100%', 4 * dpr, y(100) + 3 * dpr);
    this.at(this.time);
  }

  at(t: number) {
    this.time = t;
    const { cv, plot, result: r } = this;
    if (!r || !cv.width) return;
    const g = cv.getContext('2d')!, dpr = Math.min(devicePixelRatio, 2), x = r.time ? (t / r.time) * (cv.width - 2 * dpr) : 0;
    g.drawImage(plot, 0, 0);
    g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--ink');
    g.fillRect(x, 0, 2 * dpr, cv.height);
    cv.setAttribute('aria-valuenow', String(Math.round(t)));
    cv.setAttribute('aria-valuetext', `${mmss(t)}，共 ${mmss(r.time)}`);
  }
}
