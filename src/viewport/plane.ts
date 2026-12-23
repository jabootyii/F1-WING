import {
  BufferAttribute, BufferGeometry, Color, DataTexture, DoubleSide, Group, LinearFilter, Matrix4, Mesh, MeshBasicMaterial,
  RGBAFormat, Scene, ShaderMaterial, Vector2,
} from 'three';
import { DESIGN_TO_SCENE_MATRIX } from '../core/frames';
import { CP_RANGE, cpLookup } from '../core/colormap';
import type { EvaluatedAssembly } from '../geometry/evaluate';
import type { FieldSample, Streamline } from '../solver/field';

/** Free-stream travel between two tracer pulses, mm, and how fast the display clock advances. */
export const TRACER_SPACING = 210;
export const TRACER_CLOCK = 230;

/** Everything drawn in the solved plane: Cp field, cut faces, streamlines. Never lit, never tone mapped. */
export class SectionPlane {
  readonly scene = new Scene();
  private readonly root = new Group();
  private readonly solids = new Group();
  private readonly moving = new Group();
  private field: Mesh | null = null;
  private lines: Mesh | null = null;
  private readonly solidMaterial = new MeshBasicMaterial({ color: new Color('#cfd2d2'), side: DoubleSide, depthTest: false, transparent: true });
  private readonly fieldMaterial: ShaderMaterial;
  private readonly lineMaterial: ShaderMaterial;

  constructor() {
    const lut = new DataTexture(cpLookup(), 512, 1, RGBAFormat);
    lut.magFilter = lut.minFilter = LinearFilter;
    lut.needsUpdate = true;
    this.fieldMaterial = new ShaderMaterial({
      vertexShader: /* glsl */ `attribute float cp; attribute vec2 edge; varying float vCp; varying vec2 vE;
        void main(){ vCp = cp; vE = edge; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `uniform sampler2D uLut; uniform float uOpacity; varying float vCp; varying vec2 vE;
        void main(){
          float s = (vCp - (${CP_RANGE.suction.toFixed(1)})) / ${(CP_RANGE.compression - CP_RANGE.suction).toFixed(1)};
          vec3 c = texture2D(uLut, vec2(clamp(s, 0.0, 1.0) * (511.0 / 512.0) + 0.5 / 512.0, 0.5)).rgb;
          float a = smoothstep(0.0, 0.10, vE.x) * smoothstep(0.0, 0.14, vE.y);
          gl_FragColor = vec4(c, a * uOpacity);
        }`,
      uniforms: { uLut: { value: lut }, uOpacity: { value: 0.84 } },
      transparent: true, depthTest: false, depthWrite: false, side: DoubleSide,
    });
    this.lineMaterial = new ShaderMaterial({
      vertexShader: /* glsl */ `attribute vec3 dir; attribute vec4 info; uniform vec2 uView; uniform float uWidth;
        varying float vSide; varying float vT; varying float vSpeed; varying float vFade;
        void main(){
          vec4 a = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          vec4 b = projectionMatrix * modelViewMatrix * vec4(position + dir, 1.0);
          vec2 d = normalize((b.xy / b.w - a.xy / a.w) * uView + vec2(1e-9, 0.0));
          a.xy += vec2(-d.y, d.x) * info.x * uWidth / uView * a.w * 2.0;
          vSide = info.x; vT = info.y; vSpeed = info.z; vFade = info.w;
          gl_Position = a;
        }`,
      fragmentShader: /* glsl */ `uniform float uTime; uniform float uWidth; uniform float uPulse;
        varying float vSide; varying float vT; varying float vSpeed; varying float vFade;
        void main(){
          float px = (1.0 - abs(vSide)) * uWidth;
          float body = smoothstep(0.0, 0.9, px);
          float phase = fract((uTime - vT) / ${TRACER_SPACING.toFixed(1)});
          float pulse = exp(-phase * 9.0) * smoothstep(0.0, 0.012, phase) * uPulse;
          float core = smoothstep(uWidth * 0.40, uWidth * 0.62, px);
          float a = max(core * 0.30, body * pulse) * vFade;
          vec3 c = mix(vec3(0.74, 0.82, 0.86), vec3(0.97, 0.99, 1.0), pulse);
          gl_FragColor = vec4(c, a);
        }`,
      uniforms: { uView: { value: new Vector2(1, 1) }, uWidth: { value: 1.7 }, uTime: { value: 0 }, uPulse: { value: 1 } },
      transparent: true, depthTest: false, depthWrite: false, side: DoubleSide,
    });
    const m = new Matrix4().fromArray([...DESIGN_TO_SCENE_MATRIX]);
    for (const g of [this.root, this.moving]) { g.matrixAutoUpdate = false; }
    this.root.matrix.copy(m);
    this.solids.add(this.moving);
    this.solids.renderOrder = 2;
    this.root.add(this.solids);
    this.scene.add(this.root);
  }

  get hasLines(): boolean { return this.lines !== null; }
  setTime(t: number): void { this.lineMaterial.uniforms.uTime.value = t; }
  setPulses(on: boolean): void { this.lineMaterial.uniforms.uPulse.value = on ? 1 : 0; }
  setView(w: number, h: number): void { this.lineMaterial.uniforms.uView.value.set(w, h); }
  setPose(matrix: number[]): void { this.moving.matrix.fromArray(matrix); this.moving.matrixWorldNeedsUpdate = true; }

  /** Filled cut faces, taken from the same station cut the solver uses. */
  setCut(ev: EvaluatedAssembly | null, y: number): void {
    const drop = (g: Group) => {
      for (const c of [...g.children]) if (c instanceof Mesh) { c.geometry.dispose(); g.remove(c); }
    };
    drop(this.solids);
    drop(this.moving);
    if (!ev) return;
    for (const b of ev.bodies) {
      const c = b.cut(y);
      if (!c || c.kind !== 'lifting') continue;
      const n = 80;
      const xz = c.contour(n);
      const pos = new Float32Array((2 * n + 1) * 3);
      for (let i = 0; i <= 2 * n; i++) { pos[i * 3] = xz[i * 2]; pos[i * 3 + 1] = y; pos[i * 3 + 2] = xz[i * 2 + 1]; }
      const idx: number[] = [];
      for (let i = 0; i < n; i++) idx.push(i, i + 1, 2 * n - i - 1, i, 2 * n - i - 1, 2 * n - i);
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(pos, 3));
      g.setIndex(idx);
      const mesh = new Mesh(g, this.solidMaterial);
      mesh.renderOrder = 2;
      mesh.frustumCulled = false;
      (c.group === 'moving' ? this.moving : this.solids).add(mesh);
    }
  }

  setField(f: FieldSample | null, y: number): void {
    if (this.field) { this.field.geometry.dispose(); this.root.remove(this.field); this.field = null; }
    if (!f) return;
    const nx = f.xs.length;
    const nz = f.zs.length;
    const pos = new Float32Array(nx * nz * 3);
    const edge = new Float32Array(nx * nz * 2);
    const lx = f.xs[nx - 1] - f.xs[0];
    const lz = f.zs[nz - 1] - f.zs[0];
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        pos[k * 3] = f.xs[i]; pos[k * 3 + 1] = y; pos[k * 3 + 2] = f.zs[j];
        edge[k * 2] = Math.min(f.xs[i] - f.xs[0], f.xs[nx - 1] - f.xs[i]) / lx;
        edge[k * 2 + 1] = Math.min(f.zs[j] - f.zs[0], f.zs[nz - 1] - f.zs[j]) / lz;
      }
    const idx = new Uint32Array((nx - 1) * (nz - 1) * 6);
    let o = 0;
    for (let j = 0; j + 1 < nz; j++)
      for (let i = 0; i + 1 < nx; i++) {
        const a = j * nx + i;
        idx.set([a, a + 1, a + nx + 1, a, a + nx + 1, a + nx], o);
        o += 6;
      }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('cp', new BufferAttribute(f.cp, 1));
    g.setAttribute('edge', new BufferAttribute(edge, 2));
    g.setIndex(new BufferAttribute(idx, 1));
    this.field = new Mesh(g, this.fieldMaterial);
    this.field.renderOrder = 0;
    this.field.frustumCulled = false;
    this.root.add(this.field);
  }

  setLines(lines: Streamline[] | null, y: number): void {
    if (this.lines) { this.lines.geometry.dispose(); this.root.remove(this.lines); this.lines = null; }
    if (!lines || lines.length === 0) return;
    const total = lines.reduce((a, l) => a + l.data.length / 4, 0);
    const pos = new Float32Array(total * 2 * 3);
    const dir = new Float32Array(total * 2 * 3);
    const info = new Float32Array(total * 2 * 4);
    const idx: number[] = [];
    let v = 0;
    lines.forEach((line, li) => {
      const d = line.data;
      const n = d.length / 4;
      const offset = ((li * 0.618034) % 1) * TRACER_SPACING;
      for (let i = 0; i < n; i++) {
        const a = Math.max(0, i - 1);
        const b = Math.min(n - 1, i + 1);
        const fade = Math.min(1, i / 3) * Math.min(1, (n - 1 - i) / 6);
        for (const s of [-1, 1]) {
          pos.set([d[i * 4], y, d[i * 4 + 1]], v * 3);
          dir.set([d[b * 4] - d[a * 4], 0, d[b * 4 + 1] - d[a * 4 + 1]], v * 3);
          info.set([s, d[i * 4 + 2] + offset, d[i * 4 + 3], fade], v * 4);
          v++;
        }
        if (i > 0) idx.push(v - 4, v - 3, v - 1, v - 4, v - 1, v - 2);
      }
    });
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('dir', new BufferAttribute(dir, 3));
    g.setAttribute('info', new BufferAttribute(info, 4));
    g.setIndex(idx);
    this.lines = new Mesh(g, this.lineMaterial);
    this.lines.renderOrder = 1;
    this.lines.frustumCulled = false;
    this.root.add(this.lines);
  }

  dispose(): void {
    this.setCut(null, 0);
    this.setField(null, 0);
    this.setLines(null, 0);
    this.solidMaterial.dispose();
    this.fieldMaterial.uniforms.uLut.value.dispose();
    this.fieldMaterial.dispose();
    this.lineMaterial.dispose();
  }
}
