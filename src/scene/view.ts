import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { Part } from '../core/parts.ts';
import type { Result } from '../core/simulate.ts';
import type { Tool } from '../core/tools.ts';
import { opColor } from '../ui/colors.ts';
import { Machine } from './machine.ts';
import { Stock } from './stock.ts';

export type Shot = 'part' | 'machine' | 'top';

export class View {
  readonly stock = new Stock();
  readonly machine = new Machine();
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(32, 1, 5, 6000);
  private controls: OrbitControls;
  private paths = new THREE.Group();
  private triad = this.axes();
  private sun = new THREE.DirectionalLight(0xffffff, 2.1);
  private part!: Part;
  /** 畫面上是幾號刀；NaN = 要重畫 */
  private tool = NaN;
  private tools: Tool[] = [];
  private stale = true;
  private host: HTMLElement;

  constructor(host: HTMLElement) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    const r = this.renderer;
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.shadowMap.enabled = true;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    host.append(r.domElement);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.minDistance = 40; this.controls.maxDistance = 4000;
    this.controls.maxPolarAngle = Math.PI * 0.52;
    this.controls.addEventListener('change', () => this.touch());
    const pm = new THREE.PMREMGenerator(r);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.03).texture;
    this.scene.environmentRotation.x = Math.PI / 2;
    this.scene.environmentIntensity = 0.75;
    const { sun } = this;
    sun.position.set(-190, -260, 420);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -480, right: 480, top: 480, bottom: -480, near: 50, far: 1500 });
    sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.6;
    this.machine.work.add(this.stock.root, this.paths, this.triad);
    this.scene.add(sun, sun.target, this.machine.root);
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
  }

  private axes() {
    const g = new THREE.Group();
    for (const [v, c] of [[[1, 0, 0], 0xd0342c], [[0, 1, 0], 0x2a9d5f], [[0, 0, 1], 0x2b6fd0]] as const)
      g.add(new THREE.ArrowHelper(new THREE.Vector3(...v), new THREE.Vector3(), 14, c, 4, 2));
    return g;
  }

  touch() { this.stale = true; }
  render() { if (this.stale) { this.stale = false; this.renderer.render(this.scene, this.camera); } }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.touch();
  }

  load(part: Part, result: Result, reframe: boolean) {
    this.part = part;
    this.tools = result.tools;
    this.machine.setup(part);
    this.stock.load(part, result);
    this.buildPaths(result, !!part.setup);
    this.tool = NaN;
    if (reframe) this.shot('part');
    this.touch();
  }

  shot(s: Shot) {
    const size = Math.max(this.part.stock.w, this.part.stock.d);
    const narrow = this.camera.aspect < 1.1 ? 1.35 : 1;
    const [p, t] = s === 'machine' ? [[-1450, -2150, 1050], [0, 130, 110]] : s === 'top' ? [[0, -1, size * 3.6], [0, 0, 0]] : [[-size * 1.35, -size * 2.05, size * 1.55], [0, 0, 2]];
    this.camera.position.set(p[0]! * narrow, p[1]! * narrow, p[2]! * narrow);
    this.controls.target.set(t[0]!, t[1]!, t[2]!);
    this.controls.update();
    this.touch();
  }

  /** hidden：被材料擋住的切削路徑也畫淡淡的，開啟別人的檔案時才看得出放對沒有 */
  private buildPaths(r: Result, hidden: boolean) {
    this.paths.traverse((o) => { if (o instanceof THREE.LineSegments) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); } });
    this.paths.clear();
    const { chunks: c } = r, sets = new Map<string, number[]>();
    for (let q = 0; q < c.n; q++) {
      const key = c.rapid[q] ? 'rapid' : opColor(c.op[q]!);
      let a = sets.get(key);
      if (!a) sets.set(key, (a = []));
      const o = q * 6;
      for (let i = 0; i < 6; i++) a.push(c.p[o + i]!);
    }
    for (const [key, a] of sets) {
      const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(a, 3));
      const rapid = key === 'rapid', color = rapid ? '#8a949c' : key;
      this.paths.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: rapid ? 0.3 : 0.75 })));
      if (hidden && !rapid) this.paths.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.35, depthTest: false })));
    }
  }

  show(what: 'machine' | 'paths', on: boolean) {
    if (what === 'machine') this.machine.body.visible = on;
    else this.paths.visible = this.triad.visible = on;
    this.touch();
  }

  setTool(id: number) {
    if (id === this.tool) return;
    this.tool = id;
    this.machine.setTool(this.tools.find((t) => t.id === id));
    this.touch();
  }
  snapshot(): string { this.renderer.render(this.scene, this.camera); return this.renderer.domElement.toDataURL('image/png'); }
}
