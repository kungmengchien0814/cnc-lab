import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { BED, GRIP, riseOf, TABLE_DROP, viseWidth, type Part } from '../core/parts.ts';
import { HOLDER_LENGTH, holderRadius, tipHeight, type Tool } from '../core/tools.ts';

const paint = (color: number, roughness = 0.55, metalness = 0.05) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
const M = {
  cast: paint(0xc9d1d6), blue: paint(0x1c6ea4, 0.45), dark: paint(0x2a333b, 0.6), rail: paint(0xaab3ba, 0.25, 0.9),
  table: paint(0x7d878f, 0.42, 0.7), slot: paint(0x3b444c, 0.7, 0.4), vise: paint(0x59646d, 0.4, 0.65),
  carbide: paint(0x5d646b, 0.28, 0.85), shank: paint(0xc6ccd1, 0.22, 0.95), holder: paint(0x8f989f, 0.25, 0.95), insert: paint(0xc79a2e, 0.35, 0.8), stop: paint(0xc0392b, 0.5),
};

function box(w: number, d: number, h: number, x: number, y: number, z: number, mat: THREE.Material, r = 4): THREE.Mesh {
  const m = new THREE.Mesh(r ? new RoundedBoxGeometry(w, d, h, 2, Math.min(r, w / 2.1, d / 2.1, h / 2.1)) : new THREE.BoxGeometry(w, d, h), mat);
  m.position.set(x, y, z);
  m.castShadow = m.receiveShadow = true;
  return m;
}
/** 直立圓柱；z 為底面高度 */
function rod(r0: number, r1: number, h: number, z: number, mat: THREE.Material, seg = 72): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, h, seg).rotateX(Math.PI / 2), mat);
  m.position.z = z + h / 2;
  m.castShadow = true;
  return m;
}

function sign(text: string, color: string): THREE.Mesh {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 128;
  const g = c.getContext('2d')!, map = new THREE.CanvasTexture(c);
  const draw = () => {
    g.clearRect(0, 0, 1024, 128);
    g.fillStyle = color;
    g.font = '600 116px Barlow, sans-serif';
    g.textBaseline = 'middle'; g.textAlign = 'center';
    g.fillText(text, 512, 68);
    map.needsUpdate = true;
  };
  draw();
  document.fonts?.load('600 116px Barlow').then(draw);
  map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(400, 50).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ map, transparent: true }));
  return m;
}

/** 立式加工中心：床台走 X、鞍座走 Y、主軸頭走 Z */
export class Machine {
  readonly root = new THREE.Group();
  readonly body = new THREE.Group();
  /** 跟著床台一起動的東西：虎鉗、毛胚、刀路 */
  readonly work = new THREE.Group();
  private frame = new THREE.Group();
  private saddle = new THREE.Group();
  private table = new THREE.Group();
  private vise = new THREE.Group();
  private head = new THREE.Group();
  private toolRoot = new THREE.Group();
  private nose = 100;
  /** 毛胚中心在工件座標的位置 */
  private cx = 0;
  private cy = 0;

  constructor() {
    const { frame, saddle, table, head } = this;
    // 以下高度都以床台頂面為 z = 0
    table.add(box(700, 330, 50, 0, 0, -25, M.table, 3), box(704, 334, 12, 0, 0, -45, M.dark, 2));
    for (let k = -1; k <= 1; k++) table.add(box(700.5, 14, 14, 0, k * 100, -6.8, M.slot, 0));
    saddle.add(box(440, 300, 52, 0, 0, -78, M.cast, 8), box(444, 304, 12, 0, 0, -98, M.blue, 3));
    for (const s of [-1, 1]) saddle.add(box(640, 26, 14, 0, s * 95, -56, M.rail, 2));

    frame.add(box(600, 1010, 190, 0, 150, -225, M.cast, 14), box(612, 1022, 20, 0, 150, -326, M.dark, 4));
    for (const s of [-1, 1]) frame.add(box(30, 660, 24, s * 150, -10, -118, M.rail, 2), box(90, 660, 10, s * 235, -10, -127, M.dark, 2));
    // 立柱與 Z 軸導軌
    frame.add(box(380, 250, 900, 0, 495, 320, M.cast, 14), box(384, 254, 30, 0, 495, 690, M.blue, 4), box(230, 12, 700, 0, 368, 370, M.dark, 2));
    for (const s of [-1, 1]) frame.add(box(26, 18, 700, s * 84, 358, 370, M.rail, 2));
    // 傘型刀庫
    const drum = new THREE.Group();
    drum.position.set(-300, 330, 520);
    drum.add(rod(120, 120, 46, 0, M.dark), rod(60, 60, 60, 20, M.cast), box(130, 60, 40, 110, 60, 66, M.dark, 4));
    for (let k = 0; k < 10; k++) {
      const a = (k * Math.PI) / 5, h = rod(13, 17, 56, -44, M.holder, 24);
      h.position.x = Math.cos(a) * 98; h.position.y = Math.sin(a) * 98;
      drum.add(h);
    }
    frame.add(drum);
    // 操作面板
    const panel = new THREE.Group();
    panel.position.set(430, 40, 330); panel.rotation.z = -0.45;
    const screen = sign('CNC', '#8fd0f5');
    screen.scale.setScalar(0.42); screen.position.set(0, -23, 42);
    panel.add(box(190, 40, 250, 0, 0, 0, M.cast, 8), box(160, 6, 110, 0, -19, 42, M.dark, 3), box(160, 6, 80, 0, -19, -68, M.table, 3));
    for (let k = 0; k < 10; k++) panel.add(box(20, 6, 16, -56 + (k % 5) * 28, -23, -52 - Math.floor(k / 5) * 30, k === 9 ? M.stop : M.cast, 2));
    frame.add(panel, box(36, 36, 400, 440, 110, 20, M.dark, 4), box(170, 36, 36, 370, 110, -165, M.dark, 4), box(36, 100, 36, 440, 78, 200, M.dark, 4));

    // 主軸頭：z = 0 為主軸端面
    head.add(rod(34, 38, 16, 0, M.rail), rod(44, 46, 46, 16, M.dark), box(150, 330, 210, 0, 92, 167, M.cast, 12), box(152, 332, 20, 0, 92, 78, M.blue, 3));
    head.add(box(216, 90, 250, 0, 300, 170, M.cast, 8), box(230, 20, 260, 0, 344, 170, M.dark, 4), rod(48, 48, 120, 272, M.dark));
    const logo = sign('CNC', '#1c6ea4');
    logo.scale.setScalar(0.9); logo.position.set(0, -74, 190);
    head.add(logo);
    const nozzle = rod(3.2, 2, 46, -34, M.dark, 14);
    nozzle.position.x = 40; nozzle.rotation.y = 0.42;
    head.add(nozzle);
    this.body.add(frame, saddle, table, head);
    this.work.add(this.vise);
    this.root.add(this.body, this.work, this.toolRoot);
  }

  /** 依零件擺放床台與虎鉗 */
  setup(part: Part) {
    const { w, d, bottom, cx = 0, cy = 0 } = part.stock, T = bottom - TABLE_DROP;
    this.cx = cx; this.cy = cy;
    this.root.position.z = -riseOf(part);
    for (const g of [this.frame, this.saddle, this.table]) g.position.z = T;
    this.vise.clear();
    this.vise.position.set(cx, cy, 0);
    const jw = viseWidth(part.stock), bed = TABLE_DROP - 34 - BED;
    this.vise.add(box(jw + 26, d + 90, 34, 0, 0, T + 17, M.vise, 4), box(jw, d + 60, bed, 0, 0, T + 34 + bed / 2, M.vise, 2));
    for (const s of [-1, 1]) {
      this.vise.add(box(jw, 24, 30 + GRIP, 0, s * (d / 2 + 12), bottom + GRIP - (30 + GRIP) / 2, M.vise, 2));
      this.vise.add(box(w * 0.9, 6, 11, 0, s * (d / 2 - 12), bottom - 5.6, M.rail, 1));
    }
    const screw = rod(9, 9, 46, 0, M.rail, 6);
    screw.rotation.x = Math.PI / 2; screw.position.set(0, -d / 2 - 46, T + 44);
    this.vise.add(screw);
  }

  setTool(t: Tool | undefined) {
    this.toolRoot.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    this.toolRoot.clear();
    this.nose = (t?.out ?? 30) + HOLDER_LENGTH;
    if (!t) return;
    const g = this.toolRoot, R = t.d / 2, hr = holderRadius(t);
    if (t.type === 'face') {
      g.add(rod(R * 0.94, R * 0.8, 22, 1, M.shank), rod(12, 16, t.out - 23, 23, M.holder));
      for (let k = 0; k < t.z; k++) {
        const a = (k * 2 * Math.PI) / t.z, m = box(5, 10, 9, Math.cos(a) * (R - 2.6), Math.sin(a) * (R - 2.6), 4.5, M.insert, 1);
        m.rotation.z = a; g.add(m);
      }
    } else {
      const tip = tipHeight(t);
      if (t.type === 'ball') {
        const m = new THREE.Mesh(new THREE.SphereGeometry(R, 32, 16), M.carbide);
        m.position.z = R; m.castShadow = true; g.add(m);
      } else if (tip) g.add(rod(0.05, R, tip, 0, M.carbide));
      const shank = t.d < 3 ? 2 : R;
      g.add(rod(R, R, Math.max(0.1, t.flute - tip), tip, M.carbide));
      if (shank > R) g.add(rod(R, shank, 5, t.flute, M.shank));
      const from = Math.max(tip, t.flute + (shank > R ? 5 : 0));
      if (t.out > from) g.add(rod(shank, shank, t.out - from, from, M.shank));
      // 刃溝：兩條螺旋細線
      if (t.type !== 'vee') for (let k = 0; k < t.z; k++) {
        const pts = Array.from({ length: 40 }, (_, i) => {
          const u = i / 39, a = (k * 2 * Math.PI) / t.z + (u * (t.flute - tip)) / (R * (t.type === 'drill' ? 1.7 : 1.3));
          return new THREE.Vector3(Math.cos(a) * R * 1.0, Math.sin(a) * R * 1.0, tip + u * (t.flute - tip));
        });
        const m = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 60, R * 0.13, 6), M.shank);
        g.add(m);
      }
    }
    g.add(rod(hr * 0.8, hr, 8, t.out, M.holder), rod(hr, hr, 20, t.out + 8, M.holder), rod(hr * 1.35, hr * 1.35, 9, t.out + 32, M.dark), rod(hr, hr * 1.2, HOLDER_LENGTH - 28, t.out + 28, M.holder));
  }

  /** 加工結束又隱藏機台時，刀具也收起來，免得擋住成品 */
  park(done: boolean) { this.toolRoot.visible = this.body.visible || !done; }

  /** 刀尖在工件座標 (x, y, z)。看得到機台時床台移動、主軸原地；隱藏機台時工件不動，改成刀具移動。 */
  move(x: number, y: number, z: number, spin: number) {
    const real = this.body.visible, { cx, cy } = this, tx = real ? -x : -cx, ty = real ? -y : -cy;
    this.work.position.set(tx, ty, 0);
    this.table.position.x = tx + cx; this.table.position.y = ty + cy;
    this.saddle.position.y = ty + cy;
    this.toolRoot.position.set(x + tx, y + ty, z);
    this.toolRoot.rotation.z = spin;
    this.head.position.z = z + this.nose;
  }
}
