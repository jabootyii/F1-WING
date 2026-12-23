import {
  BufferAttribute, BufferGeometry, Color, DataTexture, DoubleSide, FloatType, Group, LinearFilter, Mesh, MeshBasicMaterial,
  MeshPhysicalMaterial, NearestFilter, RGBAFormat, ShaderMaterial, Vector2, Vector4, type Plane,
} from 'three';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { EvaluatedAssembly } from '../geometry/evaluate';
import { sectionPoint } from '../geometry/section';
import { BLEND, MAX_LEVELS, type PlaneWindow, type VelocityField } from '../field/levels';
import { LUT_SIZE, OVER, speedLookup, UNDER, type SpeedMap } from '../field/scale';
import { patchLighting } from './materials';

const blank = (): DataTexture => { const t = new DataTexture(new Float32Array(4), 1, 1, RGBAFormat, FloatType); t.needsUpdate = true; return t; };

/**
 * The opaque measuring plane at one span station. It lives in the design frame under the same root
 * transform as the wing, so solver samples, colours, cut outline and model share one set of coordinates.
 * The fragment shader repeats `velocityIn` from field/levels.ts: it interpolates velocity components
 * between fluid nodes on the same side of a solid, takes the magnitude, and only then looks up a colour.
 */
export class TunnelPlane {
  readonly group = new Group();
  /** Copy of the pose transform for the cut faces of moving elements. */
  private readonly moving = new Group();
  private readonly fixed = new Group();
  private readonly quad: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly capMaterial = new MeshBasicMaterial({ color: new Color('#12161a'), side: DoubleSide });
  private readonly cutLine = new LineMaterial({ color: new Color('#f3f5f5').getHex(), linewidth: 1.5, transparent: true });
  private readonly luts: Record<SpeedMap, DataTexture>;

  constructor() {
    const lut = (m: SpeedMap) => { const t = new DataTexture(speedLookup(m), LUT_SIZE, 1, RGBAFormat); t.magFilter = t.minFilter = LinearFilter; t.needsUpdate = true; return t; };
    this.luts = { speed: lut('speed'), uniform: lut('uniform') };
    const each = (f: (k: number) => string) => Array.from({ length: MAX_LEVELS }, (_, k) => f(k)).join('\n');
    const linear = (hex: string) => { const c = new Color(hex); return `vec3(${c.r.toFixed(6)}, ${c.g.toFixed(6)}, ${c.b.toFixed(6)})`; };
    this.quad = new Mesh(new BufferGeometry(), new ShaderMaterial({
      vertexShader: /* glsl */ `varying vec2 vP; void main(){ vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        precision highp float; precision highp sampler2D;
        varying vec2 vP;
        uniform sampler2D uDividers; uniform sampler2D uLut; uniform int uCount; uniform vec2 uRange; uniform float uAnchor; uniform vec3 uEmpty;
        ${each((k) => `uniform sampler2D uL${k}; uniform vec4 uF${k}; uniform vec2 uN${k};`)}
        // xy is the velocity and z is 1, or 0 where no fluid node may be used.
        vec3 onGrid(sampler2D t, vec4 frame, vec2 n, vec2 p){
          vec2 g = (p - frame.xy) / frame.z;
          vec2 c = clamp(floor(g), vec2(0.0), n - 2.0);
          vec2 f = g - c;
          ivec2 o = ivec2(c);
          vec4 q[4];
          q[0] = texelFetch(t, o, 0); q[1] = texelFetch(t, o + ivec2(1, 0), 0);
          q[2] = texelFetch(t, o + ivec2(0, 1), 0); q[3] = texelFetch(t, o + ivec2(1, 1), 0);
          float id = q[0].w;
          vec4 d = id > 0.5 ? texelFetch(uDividers, ivec2(mod(id - 1.0, 256.0), floor((id - 1.0) / 256.0)), 0) : vec4(0.0);
          bool mine = dot(d.xy, p) - d.z >= 0.0;
          vec3 s = vec3(0.0);
          for (int i = 0; i < 4; i++) {
            vec2 e = vec2(float(i & 1), float(i >> 1));
            if (q[i].z < 0.5) continue;
            if (id > 0.5 && (dot(d.xy, frame.xy + (c + e) * frame.z) - d.z >= 0.0) != mine) continue;
            float w = mix(1.0 - f.x, f.x, e.x) * mix(1.0 - f.y, f.y, e.y) + 1e-6;
            s += vec3(q[i].xy, 1.0) * w;
          }
          return s.z > 0.0 ? vec3(s.xy / s.z, 1.0) : vec3(0.0);
        }
        float border(vec4 frame, vec2 n, vec2 p){ vec2 a = (p - frame.xy) / frame.z; vec2 b = n - 1.0 - a; return min(min(a.x, a.y), min(b.x, b.y)); }
        void main(){
          vec3 v = vec3(0.0);
          ${each((k) => `if (uCount > ${k}) {
            float edge = border(uF${k}, uN${k}, vP);
            if (edge >= 0.0) {
              vec3 s = onGrid(uL${k}, uF${k}, uN${k}, vP);
              float t = ${k === 0 ? '1.0' : `min(1.0, edge / ${BLEND.toFixed(1)})`};
              if (s.z > 0.5) v = v.z > 0.5 ? vec3(mix(v.xy, s.xy, t), 1.0) : s; else if (t >= 1.0) v = vec3(0.0);
            }
          }`)}
          vec3 c = uEmpty;
          if (v.z > 0.5) {
            float speed = length(v.xy);
            float at = uAnchor > 0.5 ? (speed < 1.0 ? 0.5 * (speed - uRange.x) / (1.0 - uRange.x) : 0.5 + 0.5 * (speed - 1.0) / (uRange.y - 1.0)) : (speed - uRange.x) / (uRange.y - uRange.x);
            vec3 k = texture2D(uLut, vec2(clamp(at, 0.0, 1.0) * ${((LUT_SIZE - 1) / LUT_SIZE).toFixed(8)} + ${(0.5 / LUT_SIZE).toFixed(8)}, 0.5)).rgb;
            c = mix(k / 12.92, pow((k + 0.055) / 1.055, vec3(2.4)), step(0.04045, k));
            if (at > 1.0) c = ${linear(OVER)};
            if (at < 0.0) c = ${linear(UNDER)};
          }
          // Alpha 0 tells the output pass to leave this pixel as it is, so it matches the legend.
          gl_FragColor = vec4(c, 0.0);
        }`,
      uniforms: {
        uDividers: { value: blank() }, uLut: { value: this.luts.speed }, uCount: { value: 0 }, uRange: { value: new Vector2(0, 2) }, uAnchor: { value: 1 }, uEmpty: { value: new Color('#171b20') },
        ...Object.fromEntries(Array.from({ length: MAX_LEVELS }, (_, k) => [[`uL${k}`, { value: blank() }], [`uF${k}`, { value: new Vector4(0, 0, 1, 0) }], [`uN${k}`, { value: new Vector2(2, 2) }]]).flat()),
      },
      side: DoubleSide, toneMapped: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 6,
    }));
    this.quad.frustumCulled = false;
    this.moving.matrixAutoUpdate = false;
    this.group.add(this.quad, this.fixed, this.moving);
    this.group.visible = false;
  }

  get complete(): boolean { return this.quad.material.uniforms.uCount.value > 0; }
  setPose(m: number[]): void { this.moving.matrix.fromArray(m); this.moving.matrixWorldNeedsUpdate = true; }

  setWindow(w: PlaneWindow, y: number): void {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array([w.x0, y, w.z0, w.x1, y, w.z0, w.x1, y, w.z1, w.x0, y, w.z1]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.quad.geometry.dispose();
    this.quad.geometry = g;
  }

  /** Faces and outlines where the plane cuts the lifting elements. `toward` is the side of the camera, +1 or −1 along Y. */
  setCut(ev: EvaluatedAssembly | null, y: number, toward: 1 | -1): void {
    for (const g of [this.fixed, this.moving]) for (const c of [...g.children]) { (c as Mesh).geometry.dispose(); g.remove(c); }
    if (!ev) return;
    for (const b of ev.bodies) {
      const c = b.cut(y);
      if (!c || c.kind !== 'lifting') continue;
      const n = 96;
      const xz = c.contour(n);
      const pos = new Float32Array((2 * n + 1) * 3);
      for (let i = 0; i <= 2 * n; i++) pos.set([xz[i * 2], y, xz[i * 2 + 1]], i * 3);
      const idx: number[] = [];
      for (let i = 0; i < n; i++) idx.push(i, i + 1, 2 * n - i - 1, i, 2 * n - i - 1, 2 * n - i);
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(pos, 3));
      g.setIndex(idx);
      const cap = new Mesh(g, this.capMaterial);
      const line: number[] = [];
      for (let i = 0; i < 2 * n; i++) line.push(xz[i * 2], y + toward * 0.25, xz[i * 2 + 1], xz[i * 2 + 2], y + toward * 0.25, xz[i * 2 + 3]);
      const edge = new LineSegments2(new LineSegmentsGeometry().setPositions(line), this.cutLine);
      cap.frustumCulled = edge.frustumCulled = false;
      edge.renderOrder = 2;
      (c.group === 'moving' ? this.moving : this.fixed).add(cap, edge);
    }
  }

  setScale(lo: number, hi: number, map: SpeedMap): void {
    const u = this.quad.material.uniforms;
    u.uRange.value.set(lo, hi);
    u.uAnchor.value = map === 'speed' && lo < 1 && hi > 1 ? 1 : 0;
    u.uLut.value = this.luts[map];
  }

  /** Shows a field, or an empty plane. When only the numbers changed, the textures are filled again in place. */
  setField(f: VelocityField | null): void {
    const u = this.quad.material.uniforms;
    u.uCount.value = f ? f.levels.length : 0;
    if (!f) return;
    f.levels.forEach((L, k) => {
      const t = u[`uL${k}`].value as DataTexture;
      if (t.image.data === L.data) { t.needsUpdate = true; return; }
      t.dispose();
      const next = new DataTexture(L.data, L.nx, L.nz, RGBAFormat, FloatType);
      next.magFilter = next.minFilter = NearestFilter;
      next.needsUpdate = true;
      u[`uL${k}`].value = next;
      u[`uF${k}`].value.set(L.x0, L.z0, L.step, 0);
      u[`uN${k}`].value.set(L.nx, L.nz);
    });
    const rows = Math.max(1, Math.ceil(f.dividers.length / 4 / 256));
    const table = new Float32Array(rows * 256 * 4);
    table.set(f.dividers);
    u.uDividers.value.dispose();
    const d = new DataTexture(table, 256, rows, RGBAFormat, FloatType);
    d.magFilter = d.minFilter = NearestFilter;
    d.needsUpdate = true;
    u.uDividers.value = d;
  }

  dispose(): void {
    this.setCut(null, 0, 1);
    this.quad.geometry.dispose();
    const u = this.quad.material.uniforms;
    for (let k = 0; k < MAX_LEVELS; k++) (u[`uL${k}`].value as DataTexture).dispose();
    (u.uDividers.value as DataTexture).dispose();
    for (const t of Object.values(this.luts)) t.dispose();
    this.quad.material.dispose();
    this.capMaterial.dispose();
    this.cutLine.dispose();
  }
}

/** Matte neutral finishes that leave the colour in the picture to the field. */
export function neutralMaterials(clip: Plane[]): { wing: MeshPhysicalMaterial; support: MeshPhysicalMaterial } {
  const make = (color: string, roughness: number) => {
    const m = new MeshPhysicalMaterial({ color: new Color(color), roughness, metalness: 0, side: DoubleSide });
    m.clippingPlanes = clip;
    patchLighting(m);
    return m;
  };
  return { wing: make('#8c959c', 0.34), support: make('#2c3238', 0.42) };
}

/** Outline of the flat faces of a plate, where they meet the rounded rim. */
function rimOf(m: { positions: ArrayLike<number>; indices: ArrayLike<number> }): number[] {
  const { positions: p, indices: t } = m;
  const normal = (i: number): [number, number, number, number] => {
    const [a, b, c] = [t[i] * 3, t[i + 1] * 3, t[i + 2] * 3];
    const [ux, uy, uz] = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]];
    const [vx, vy, vz] = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]];
    const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    const l = Math.hypot(n[0], n[1], n[2]);
    return l > 1e-9 ? [n[0] / l, n[1] / l, n[2] / l, l] : [0, 0, 0, 0];
  };
  const all = Array.from({ length: t.length / 3 }, (_, i) => normal(i * 3));
  const main = all.reduce((a, b) => (b[3] > a[3] ? b : a), all[0]);
  const flat = all.map((n) => Math.abs(n[0] * main[0] + n[1] * main[1] + n[2] * main[2]) > 0.9995);
  const key = (i: number) => `${p[i * 3].toFixed(2)},${p[i * 3 + 1].toFixed(2)},${p[i * 3 + 2].toFixed(2)}`;
  // The rim is finer than the face it closes, so an edge counts when exactly one flat triangle has it.
  const edges = new Map<string, { a: number; b: number; flat: number }>();
  for (let i = 0; i < flat.length; i++) for (let q = 0; q < 3; q++) {
    if (!all[i][3] || !flat[i]) continue;
    const [a, b] = [t[i * 3 + q], t[i * 3 + ((q + 1) % 3)]];
    const [ka, kb] = [key(a), key(b)];
    if (ka === kb) continue;
    const k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    const e = edges.get(k) ?? { a, b, flat: 0 };
    e.flat++;
    edges.set(k, e);
  }
  const out: number[] = [];
  for (const e of edges.values()) if (e.flat === 1) for (const i of [e.a, e.b]) out.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
  return out;
}

/** Lines that define the shape: trailing edges, tips and the outlines of plates and mounts. */
export class FeatureLines {
  readonly fixed = new Group();
  readonly moving = new Group();
  private readonly material: LineMaterial;
  constructor(clip: Plane[]) {
    this.material = new LineMaterial({ color: new Color('#c9d0d4').getHex(), linewidth: 1.1, transparent: true, opacity: 0.8 });
    this.material.clippingPlanes = clip;
    this.material.clipping = true;
  }
  clear(): void { for (const g of [this.fixed, this.moving]) for (const c of [...g.children]) { (c as LineSegments2).geometry.dispose(); g.remove(c); } }
  build(ev: EvaluatedAssembly): void {
    this.clear();
    for (const b of ev.bodies) {
      const p = ev.assembly.parts.find((q) => q.id === b.partId);
      let line: number[] = [];
      if (p?.kind === 'wing-element') {
        const loft = ev.loft(p.id);
        const [a, c] = b.span;
        const n = 64;
        const at = (y: number, u: number, side: 1 | -1): number[] => { const [x, z] = sectionPoint(loft.paramsAt(y), u, side); return [x, y, z]; };
        for (let i = 0; i < n; i++) line.push(...at(a + ((c - a) * i) / n, 1, 1), ...at(a + ((c - a) * (i + 1)) / n, 1, 1));
      } else if (p?.kind === 'endplate') line = rimOf(b.tessellate('render'));
      if (!line.length) continue;
      const mesh = new LineSegments2(new LineSegmentsGeometry().setPositions(line), this.material);
      mesh.frustumCulled = false;
      mesh.renderOrder = 1;
      (b.group === 'moving' ? this.moving : this.fixed).add(mesh);
    }
  }
  dispose(): void { this.clear(); this.material.dispose(); }
}
