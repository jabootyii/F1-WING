import {
  BufferAttribute, BufferGeometry, Color, DirectionalLight, Group, HemisphereLight, Matrix4, Mesh, MeshBasicMaterial,
  MeshPhysicalMaterial, PCFShadowMap, Plane, PlaneGeometry, Raycaster, Scene, Vector2, Vector3, WebGLRenderer,
  type Texture, type WebGLRenderTarget,
} from 'three';
import { DESIGN_TO_SCENE_MATRIX, designToScene, sceneToDesign, type Vec3 } from '../core/frames';
import type { EvaluatedAssembly } from '../geometry/evaluate';
import { easePose, poseMatrix } from '../geometry/motion';
import { envelopeFloor, PROFILE_ENVELOPE } from '../geometry/checks';
import type { Tessellation } from '../geometry/mesh';
import type { FieldSample, Streamline } from '../solver/field';
import { createMaterials, patchLighting, type MaterialSet } from './materials';
import { buildStudioEnvironment } from './studio';
import { hdrTarget, Passes } from './passes';
import type { PlaneWindow, VelocityField } from '../field/levels';
import type { SpeedMap } from '../field/scale';
import { basisOf, CameraRig, mixState, type CameraState, type Insets } from './rig';
import { SectionPlane, TRACER_CLOCK } from './plane';
import { FeatureLines, neutralMaterials, TunnelPlane } from './tunnel';

export const STUDIO_FLOOR_Z = 493;
const BACKGROUND = '#0B0D10';
const TUNNEL_BACKGROUND = '#07090B';
/** Within this many degrees of a square-on view the wing in front of the plane has withdrawn completely, and by the second it is whole. */
const CLEAR_VIEW: readonly [number, number] = [5, 16];

export interface ViewportStats {
  frames: number;
  /** CPU time of the last frame callback, ms. */
  frameMs: number;
  geometryMs: number;
  accumulated: number;
  settled: boolean;
  software: boolean;
  renderer: string;
  triangles: number;
  geometries: number;
  textures: number;
}

export interface ViewportOptions { samples?: number; reducedMotion: boolean }

interface Tween { from: CameraState; to: CameraState; t0: number; ms: number }

/** Name of the graphics device, read from a throwaway context so the real one can be configured for it. */
function rendererName(): string {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) throw new Error('WebGL 2 is not available.');
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return name;
}

/**
 * Imperative renderer. Renders on demand: interactive frames while something moves, then a bounded
 * run of accumulated samples (area shadows, ambient occlusion, antialiasing), then nothing at all.
 */
export class Viewport {
  readonly rig = new CameraRig();
  readonly plane = new SectionPlane();
  readonly stats: ViewportStats;
  onFrame: (() => void) | null = null;
  onPick: ((partId: string | null, double: boolean) => void) | null = null;
  /** Section mode pans instead of orbiting so the solved plane stays square to the view. */
  planar = false;
  quiet = false;
  playing = true;
  /** Station of the display cut, or null when the wing is whole. */
  private cutTarget: number | null = null;
  private cutY = -700;
  private cutTween: { from: number; to: number; t0: number; ms: number } | null = null;
  private studio = 1;
  private studioTween: { from: number; to: number; t0: number; ms: number } | null = null;

  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly fixed = new Group();
  private readonly moving = new Group();
  private readonly guide = new Group();
  private readonly passes: Passes;
  private readonly materials: MaterialSet;
  private readonly mask = new MeshBasicMaterial({ color: 0xffffff, side: 2 });
  private readonly ghost = new MeshBasicMaterial({ color: new Color('#7d8b98'), transparent: true, opacity: 0.1, depthWrite: false });
  /** See through the near endplate in side elevations even without a selection. */
  private seeThrough = false;
  /** Bodies seen through because they stand between a side-on camera and the selected part. */
  private ghosted = new Set<string>();
  private readonly environment: Texture;
  private readonly key = new DirectionalLight(new Color('#fffaf3'), 1);
  private readonly dome = new DirectionalLight(new Color('#e9f1fb'), 1);
  private readonly sky = new HemisphereLight(new Color('#e9f1fb'), new Color('#0c0d0f'), 1);
  private readonly floor: Mesh<PlaneGeometry, MeshPhysicalMaterial>;
  private readonly floorFade = { value: 1 };
  private readonly clip = new Plane(new Vector3(0, 0, -1), 10);
  /** Second limit, used only in the tunnel: how far the kept half reaches from the plane. */
  private readonly clipOuter = new Plane(new Vector3(0, 0, 1), 10);
  readonly tunnel = new TunnelPlane();
  private readonly lines: FeatureLines;
  private readonly neutral: ReturnType<typeof neutralMaterials>;
  private tunnelOn = false;
  private tunnelY = 0;
  private near: { side: 1 | -1; reach: number } = { side: -1, reach: 1 };
  /** Snapshots are being played: each is drawn once at full size, without refinement. */
  private streaming = false;
  private mounts = false;
  onPlane: ((point: [number, number]) => void) | null = null;
  /** The person turned the camera by hand. */
  onOrbit: (() => void) | null = null;
  private rtHigh: WebGLRenderTarget | null = null;
  private rtLow: WebGLRenderTarget | null = null;
  private rtAccum: WebGLRenderTarget | null = null;
  private rtMask: WebGLRenderTarget | null = null;
  private dpr = 1;
  private raf = 0;
  private accumulated = 0;
  private sceneDirty = true;
  /** Shadow maps hold the interactive light rig for the current geometry and pose. */
  private shadowsCurrent = false;
  /** Drag-quality geometry is on screen. */
  private shaping = false;
  private held = false;
  private maskDirty = true;
  private interactiveUntil = 0;
  private tween: Tween | null = null;
  private goal: CameraState | null = null;
  private poseTween: { from: number; to: number; t0: number; ms: number } | null = null;
  private angle = 0;
  private time = 0;
  private lastTick = 0;
  private lastDraw = 0;
  private bodies = new Map<string, Mesh>();
  private ev: EvaluatedAssembly | null = null;
  private selected: string | null = null;
  private isolated: string | null = null;
  private readonly samples: number;
  private readonly abort = new AbortController();
  private readonly observer: ResizeObserver;

  constructor(readonly canvas: HTMLCanvasElement, private readonly options: ViewportOptions) {
    const name = rendererName();
    const software = /swiftshader|llvmpipe|software|basic render/i.test(name);
    this.renderer = new WebGLRenderer({ canvas, antialias: !software, alpha: false, powerPreference: 'high-performance' });
    this.stats = { frames: 0, frameMs: 0, geometryMs: 0, accumulated: 0, settled: false, software, renderer: name, triangles: 0, geometries: 0, textures: 0 };
    this.samples = options.samples ?? (software ? 24 : 64);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.setClearColor(new Color(BACKGROUND), 1);
    this.renderer.localClippingEnabled = true;
    this.passes = new Passes(this.renderer);
    this.environment = buildStudioEnvironment(this.renderer, software ? 256 : 512);
    this.scene.environment = this.environment;
    this.scene.background = new Color(BACKGROUND);
    const clips = [this.clip, this.clipOuter];
    this.materials = createMaterials(clips);
    this.mask.clippingPlanes = this.ghost.clippingPlanes = clips;
    this.neutral = neutralMaterials(clips);
    this.lines = new FeatureLines(clips);

    const m = new Matrix4().fromArray([...DESIGN_TO_SCENE_MATRIX]);
    const root = new Group();
    for (const g of [root, this.moving]) g.matrixAutoUpdate = false;
    root.matrix.copy(m);
    root.add(this.fixed, this.moving, this.guide, this.tunnel.group, this.lines.fixed);
    this.moving.add(this.lines.moving);
    this.scene.add(root);

    const map = software ? 1024 : 2048;
    for (const l of [this.key, this.dome]) {
      l.castShadow = true;
      l.shadow.mapSize.set(map, map);
      const c = l.shadow.camera;
      c.left = -0.78; c.right = 0.78; c.top = 0.78; c.bottom = -0.78; c.near = 0.5; c.far = 5;
      l.shadow.bias = -0.0006;
      l.shadow.normalBias = 0.0012;
      l.target.position.set(0.4, 0.72, 0);
      this.scene.add(l, l.target);
    }
    this.scene.add(this.sky);

    const floorMaterial = new MeshPhysicalMaterial({ color: new Color('#3a3f45'), roughness: 0.7, metalness: 0, transparent: true });
    floorMaterial.onBeforeCompile = (shader) => {
      shader.uniforms.uFade = this.floorFade;
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vFloor;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFloor = position.xy;');
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vFloor;\nuniform float uFade;')
        .replace('#include <opaque_fragment>', `#include <opaque_fragment>
          float r = length(vFloor * vec2(1.05, 0.95));
          gl_FragColor.a = uFade * 0.72 * pow(1.0 - smoothstep(0.0, 1.05, r), 1.7);`);
    };
    patchLighting(floorMaterial);
    this.floor = new Mesh(new PlaneGeometry(5, 5), floorMaterial);
    this.floor.rotateX(-Math.PI / 2);
    this.floor.position.set(...designToScene([390, 0, STUDIO_FLOOR_Z]));
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);
    this.buildGuide();

    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    this.bindPointer();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { cancelAnimationFrame(this.raf); this.raf = 0; } else this.invalidate();
    }, { signal: this.abort.signal });
    this.resize();
  }

  /* ----------------------------------------------------------- scene input */

  setGeometry(ev: EvaluatedAssembly, quality: Tessellation): void {
    const t0 = performance.now();
    this.ev = ev;
    const keep = new Set<string>();
    let tris = 0;
    for (const b of ev.bodies) {
      keep.add(b.id);
      const data = b.tessellate(quality);
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(data.positions), 3));
      g.setAttribute('normal', new BufferAttribute(data.normals, 3));
      g.setAttribute('uv', new BufferAttribute(data.uvs, 2));
      g.setIndex(new BufferAttribute(data.indices, 1));
      data.groups.forEach((q, i) => g.addGroup(q.start, q.count, i));
      tris += data.indices.length / 3;
      let mesh = this.bodies.get(b.id);
      if (mesh) mesh.geometry.dispose();
      else {
        mesh = new Mesh();
        mesh.castShadow = mesh.receiveShadow = true;
        mesh.frustumCulled = false;
        mesh.userData.partId = b.partId;
        this.bodies.set(b.id, mesh);
      }
      // An element can join or leave the moving group between two revisions.
      const home = b.group === 'moving' ? this.moving : this.fixed;
      if (mesh.parent !== home) home.add(mesh);
      mesh.geometry = g;
      mesh.userData.studio = data.groups.map((q) => this.materials[q.finish]);
      mesh.userData.plain = data.groups.map(() => (ev.assembly.parts.find((p) => p.id === b.partId)?.kind === 'wing-element' ? this.neutral.wing : this.neutral.support));
      mesh.userData.finishes = this.tunnelOn ? mesh.userData.plain : mesh.userData.studio;
      mesh.userData.span = b.span;
      mesh.userData.mount = !['wing-element', 'endplate'].includes(ev.assembly.parts.find((p) => p.id === b.partId)?.kind ?? '');
      mesh.material = this.ghosted.has(b.id) ? data.groups.map(() => this.ghost) : mesh.userData.finishes;
    }
    for (const [id, mesh] of this.bodies) if (!keep.has(id)) { mesh.geometry.dispose(); mesh.removeFromParent(); this.bodies.delete(id); }
    this.stats.triangles = tris;
    this.shaping = quality === 'drag';
    this.setAngle(this.angle);
    if (this.cutTarget !== null) this.plane.setCut(ev, this.cutTarget);
    if (this.tunnelOn) { this.tunnel.setCut(ev, this.tunnelY, this.near.side); this.lines.build(ev); }
    this.applyVisibility();
    this.stats.geometryMs = performance.now() - t0;
    this.touch(quality === 'drag');
  }

  setSelection(id: string | null): void { if (id !== this.selected) { this.selected = id; this.maskDirty = true; this.invalidate(); } }
  setIsolated(id: string | null): void { if (id !== this.isolated) { this.isolated = id; this.applyVisibility(); this.touch(); } }
  /** Stop refining the image after one sample while a solve needs the processor. */
  setHold(on: boolean): void { if (on !== this.held) { this.held = on; this.invalidate(); } }
  setSeeThrough(on: boolean): void { if (on !== this.seeThrough) { this.seeThrough = on; this.touch(); } }
  setGuide(on: boolean): void { this.guide.visible = on; this.touch(); }
  setInsets(i: Insets, animate = true): void {
    const old = this.rig.insets;
    if (old.left === i.left && old.right === i.right && old.top === i.top && old.bottom === i.bottom) return;
    // Keep the framing relative to the clear area: rescale by how much that area changed.
    const [w0, h0] = this.rig.clear;
    this.rig.insets = i;
    const [w1, h1] = this.rig.clear;
    const k = Math.min(w1 / w0, h1 / h0);
    if (animate && !this.planar && Number.isFinite(k)) this.moveTo({ ...(this.tween?.to ?? this.goal ?? this.rig.state), scale: (this.tween?.to ?? this.rig.state).scale * k }, 320);
    this.touch();
  }

  /** Rotate the moving group. The angle is always evaluated from the absolute pose. */
  setPose(angle: number, ms: number): void {
    if (angle === (this.poseTween?.to ?? this.angle)) return;
    if (ms <= 0 || this.options.reducedMotion) { this.poseTween = null; this.setAngle(angle); this.touch(); return; }
    this.poseTween = { from: this.angle, to: angle, t0: performance.now(), ms };
    this.touch(true);
  }
  get poseAngle(): number { return this.angle; }
  private setAngle(a: number): void {
    this.angle = a;
    if (!this.ev) return;
    const m = poseMatrix(this.ev.assembly.motion, a);
    this.moving.matrix.fromArray(m);
    this.moving.matrixWorldNeedsUpdate = true;
    this.shadowsCurrent = false;
    this.plane.setPose(m);
    this.tunnel.setPose(m);
  }

  /** Cut the display at a station, or restore the whole wing. The design itself is never cut. */
  setCut(y: number | null, ms: number): void {
    const opening = this.cutTarget === null && y !== null;
    const closing = this.cutTarget !== null && y === null;
    if (this.cutTarget === y) return;
    this.cutTarget = y;
    const dur = this.options.reducedMotion ? 0 : ms;
    const to = y ?? -700;
    if ((opening || closing) && dur > 0) {
      this.cutTween = { from: this.cutY, to, t0: performance.now(), ms: dur };
      this.studioTween = { from: this.studio, to: y === null ? 1 : 0, t0: performance.now(), ms: dur };
    } else { this.cutTween = this.studioTween = null; this.setClip(to); this.setStudio(y === null ? 1 : 0); }
    this.plane.setCut(y === null ? null : this.ev, y ?? 0);
    this.touch();
  }
  private setClip(y: number): void { this.cutY = y; this.clip.constant = -y / 1000; }
  private setStudio(v: number): void { this.studio = v; this.floorFade.value = v; this.floor.visible = v > 0.01 && !this.tunnelOn; }

  /* ---------------------------------------------------------------- tunnel */

  /** Switch the stage between the studio and the measuring plane. The wing itself is the same geometry. */
  setTunnel(on: boolean, y: number, window: PlaneWindow): void {
    const changed = on !== this.tunnelOn;
    this.tunnelOn = on;
    this.tunnelY = y;
    this.tunnel.group.visible = this.lines.fixed.visible = this.lines.moving.visible = on;
    if (on) {
      this.tunnel.setWindow(window, y);
      this.tunnel.setCut(this.ev, y, this.near.side);
      if (changed && this.ev) this.lines.build(this.ev);
      this.near = { ...this.near, reach: -1 };
    } else if (changed) {
      this.lines.clear();
      this.tunnel.setCut(null, 0, 1);
      this.tunnel.setField(null);
      this.streaming = false;
      this.clip.set(new Vector3(0, 0, -1), 10);
      this.clipOuter.constant = 10;
      this.fixed.visible = this.moving.visible = true;
      this.setClip(this.cutTarget ?? -700);
    }
    if (changed) {
      this.scene.background = new Color(on ? TUNNEL_BACKGROUND : BACKGROUND);
      for (const m of this.bodies.values()) { m.userData.finishes = on ? m.userData.plain : m.userData.studio; m.material = m.userData.finishes; }
      this.ghosted.clear();
      this.setStudio(this.studio);
      this.applyVisibility();
    }
    this.touch();
  }
  setTunnelField(f: VelocityField | null): void { this.tunnel.setField(f); this.touch(); }
  setTunnelScale(lo: number, hi: number, map: SpeedMap): void { this.tunnel.setScale(lo, hi, map); this.touch(); }
  /** Mounts take no part in a 2D cut and stand in front of it, so the tunnel can leave them out. */
  setMounts(on: boolean): void { if (on !== this.mounts) { this.mounts = on; this.applyVisibility(); this.touch(); } }
  setStreaming(on: boolean): void { if (on !== this.streaming) { this.streaming = on; this.touch(); } }
  /** How much of the near half stands in front of the plane, 0 to 1. */
  get foreground(): number { return this.tunnelOn ? Math.max(0, this.near.reach) : 1; }

  /** Keep the half on the camera's side. Seen square on, that half withdraws so the cut stands alone. */
  private updateTunnel(): void {
    if (!this.tunnelOn) return;
    const { yaw, pitch } = this.rig.state;
    const n = basisOf(yaw, pitch).back[1];
    const side = n > 0.02 ? 1 : n < -0.02 ? -1 : this.near.side;
    const off = (Math.acos(Math.min(1, Math.abs(n))) * 180) / Math.PI;
    const t = Math.min(1, Math.max(0, (off - CLEAR_VIEW[0]) / (CLEAR_VIEW[1] - CLEAR_VIEW[0])));
    const reach = t * t * (3 - 2 * t);
    if (side === this.near.side && reach === this.near.reach) return;
    if (side !== this.near.side) this.tunnel.setCut(this.ev, this.tunnelY, side);
    this.near = { side, reach };
    const far = ((this.ev?.assembly.halfSpan ?? 575) + Math.abs(this.tunnelY) + 40) * reach;
    // Scene z is −Y. A point stays when side·(Y − station) lies between 0 and `far`.
    this.clip.set(new Vector3(0, 0, -side), (-side * this.tunnelY) / 1000);
    this.clipOuter.set(new Vector3(0, 0, side), (side * this.tunnelY + far) / 1000);
    this.fixed.visible = this.moving.visible = this.lines.fixed.visible = reach > 0;
    this.shadowsCurrent = false;
    this.sceneDirty = true;
  }

  /** Design coordinates XR and Z of the point of the plane under a screen position, or null when it faces away. */
  planePoint(clientX: number, clientY: number): [number, number] | null {
    const rect = this.canvas.getBoundingClientRect();
    this.rig.jitter = [0, 0];
    this.rig.apply();
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(((clientX - rect.left) / rect.width) * 2 - 1, 1 - ((clientY - rect.top) / rect.height) * 2), this.rig.camera);
    const hit = ray.ray.intersectPlane(new Plane(new Vector3(0, 0, 1), this.tunnelY / 1000), new Vector3());
    if (!hit) return null;
    const p = sceneToDesign([hit.x, hit.y, hit.z]);
    return [p[0], p[2]];
  }
  /** True when part of the wing stands between the camera and a point of the plane. */
  hidden(x: number, z: number): boolean {
    if (!this.tunnelOn || this.near.reach <= 0) return false;
    const [px, py] = this.rig.project([x, this.tunnelY, z]);
    const rect = this.canvas.getBoundingClientRect();
    return this.pick(px + rect.left, py + rect.top) !== null;
  }

  setFlow(field: FieldSample | null, lines: Streamline[] | null, y: number): void {
    this.plane.setField(field, y);
    this.plane.setLines(lines, y);
    this.invalidate();
  }

  /** Low views from behind look at faces turned away from the main banks, so reflections are lifted there. */
  private updateStudioLevel(): void {
    const { yaw, pitch } = this.rig.state;
    const behind = Math.max(0, Math.cos((yaw * Math.PI) / 180)) ** 2;
    const low = Math.min(1, Math.max(0, (18 - Math.abs(pitch)) / 14));
    this.scene.environmentIntensity = 1 + 1.3 * behind * low * low * (3 - 2 * low);
  }

  /** In a side elevation the near endplate hides the profiles. See through it while one is selected. */
  private updateGhosts(): void {
    const { yaw, pitch } = this.rig.state;
    const sideways = Math.sin((yaw * Math.PI) / 180);
    const on = !this.tunnelOn && (this.selected !== null || this.seeThrough) && this.isolated === null && this.cutTarget === null && Math.abs(sideways) > 0.94 && Math.abs(pitch) < 30;
    const limit = (this.ev?.assembly.halfSpan ?? 575) * 0.86;
    const next = new Set<string>();
    if (on) for (const [id, m] of this.bodies) {
      const span = m.userData.span as [number, number];
      const outboard = sideways > 0 ? Math.min(...span) > limit : Math.max(...span) < -limit;
      if (outboard && m.userData.partId !== this.selected) next.add(id);
    }
    if (next.size === this.ghosted.size && [...next].every((id) => this.ghosted.has(id))) return;
    this.ghosted = next;
    for (const [id, m] of this.bodies) {
      const finishes = m.userData.finishes as MeshPhysicalMaterial[];
      m.material = next.has(id) ? finishes.map(() => this.ghost) : finishes;
    }
    this.sceneDirty = true;
  }

  private applyVisibility(): void {
    this.shadowsCurrent = false;
    for (const mesh of this.bodies.values()) mesh.visible = this.tunnelOn ? this.mounts || !mesh.userData.mount : this.isolated === null || mesh.userData.partId === this.isolated;
    this.maskDirty = true;
  }

  private buildGuide(): void {
    const E = PROFILE_ENVELOPE;
    const ys = [-E.absY, -E.rampFrom, E.rampFrom, E.absY];
    const pos: number[] = [];
    const idx: number[] = [];
    for (const y of ys) for (const x of [E.xMin, E.xMax]) pos.push(x, y, envelopeFloor(y), x, y, E.zMax);
    const at = (i: number, x: number, top: number) => i * 4 + x * 2 + top;
    const quad = (a: number, b: number, c: number, d: number) => idx.push(a, b, c, a, c, d);
    for (let i = 0; i < 3; i++) quad(at(i, 0, 0), at(i, 1, 0), at(i + 1, 1, 0), at(i + 1, 0, 0));
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    g.setIndex(idx);
    const under = new Mesh(g, new MeshBasicMaterial({ color: new Color('#98D9F0').multiplyScalar(0.5), transparent: true, opacity: 0.16, side: 2, depthWrite: false }));
    under.renderOrder = 3;
    this.guide.add(under);
    this.guide.visible = false;
  }

  /* ---------------------------------------------------------------- camera */

  moveTo(to: CameraState, ms: number): void {
    this.goal = null;
    if (ms <= 0 || this.options.reducedMotion) { this.tween = null; this.rig.state = { ...to }; this.touch(); return; }
    this.tween = { from: { ...this.rig.state }, to: { ...to }, t0: performance.now(), ms };
    this.touch(true);
  }
  get moving_(): boolean { return this.tween !== null || this.goal !== null || this.poseTween !== null; }
  project(p: Readonly<Vec3>): [number, number] { return this.rig.project(p); }

  private bindPointer(): void {
    const c = this.canvas;
    const signal = this.abort.signal;
    let drag: { x: number; y: number; moved: number; pan: boolean; s: CameraState } | null = null;
    let last: { id: string | null; x: number; y: number; t: number } | null = null;
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      this.tween = null;
      drag = { x: e.clientX, y: e.clientY, moved: 0, pan: this.planar || e.button !== 0 || e.shiftKey, s: { ...this.rig.state } };
      this.goal = { ...this.rig.state };
    }, { signal });
    c.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
      if (drag.moved < 3) return;
      if (!drag.pan) this.onOrbit?.();
      this.goal = drag.pan ? this.panned(drag.s, dx, dy) : { ...drag.s, yaw: drag.s.yaw - dx * 0.28, pitch: Math.min(89.9, Math.max(-60, drag.s.pitch + dy * 0.24)) };
      this.touch(true);
    }, { signal });
    const end = (e: PointerEvent) => {
      if (!drag) return;
      if (e.type === 'pointerup' && drag.moved < 3) {
        // The first click may open the inspector and reframe, so a second one reuses the first pick.
        const again = last && e.timeStamp - last.t < 450 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 8 ? last : null;
        const id = again ? again.id : this.pick(e.clientX, e.clientY);
        last = again ? null : { id, x: e.clientX, y: e.clientY, t: e.timeStamp };
        const point = this.tunnelOn && id === null ? this.planePoint(e.clientX, e.clientY) : null;
        if (point) this.onPlane?.(point); else this.onPick?.(id, again !== null);
      }
      drag = null;
    };
    c.addEventListener('pointerup', end, { signal });
    c.addEventListener('pointercancel', end, { signal });
    c.addEventListener('contextmenu', (e) => e.preventDefault(), { signal });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.tween = null;
      const base = this.goal ?? this.rig.state;
      const unit = e.deltaMode === 1 ? 16 : 1;
      if (this.planar && !e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) this.goal = this.panned(base, -e.deltaX * unit, 0);
      else {
        const rect = c.getBoundingClientRect();
        const k = Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.009 : 0.0013));
        const scale = Math.min(12, Math.max(0.12, base.scale * k));
        const f = scale / base.scale;
        const [cx, cy] = this.rig.centre;
        const ox = e.clientX - rect.left - cx;
        const oy = e.clientY - rect.top - cy;
        // Keep the point under the cursor in place.
        this.goal = { ...this.panned(base, ox * (1 - f) / f, oy * (1 - f) / f), scale };
      }
      this.touch(true);
    }, { signal, passive: false });
  }
  private panned(s: CameraState, dx: number, dy: number): CameraState {
    const r = Math.PI / 180;
    const cy = Math.cos(s.yaw * r), sy = Math.sin(s.yaw * r), cp = Math.cos(s.pitch * r), sp = Math.sin(s.pitch * r);
    const a = -dx / s.scale;
    const b = dy / s.scale;
    return { ...s, x: s.x - sy * a - sp * cy * b, y: s.y + cy * a - sp * sy * b, z: s.z + cp * b };
  }

  pick(clientX: number, clientY: number): string | null {
    const rect = this.canvas.getBoundingClientRect();
    this.rig.jitter = [0, 0];
    this.rig.apply();
    const ndc = new Vector2(((clientX - rect.left) / rect.width) * 2 - 1, 1 - ((clientY - rect.top) / rect.height) * 2);
    const ray = new Raycaster();
    ray.setFromCamera(ndc, this.rig.camera);
    if (this.tunnelOn && this.near.reach <= 0) return null;
    const hits = ray.intersectObjects([...this.bodies.values()].filter((m) => m.visible), false).filter((h) => (h.object as Mesh).material instanceof Array && ((h.object as Mesh).material as unknown[])[0] !== this.ghost);
    const hit = hits.find((h) => this.clip.distanceToPoint(h.point) >= 0 && this.clipOuter.distanceToPoint(h.point) >= 0);
    return hit ? (hit.object.userData.partId as string) : null;
  }

  /* ------------------------------------------------------------- rendering */

  private resize(): void {
    const w = Math.max(1, this.canvas.clientWidth);
    const h = Math.max(1, this.canvas.clientHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const k = this.rig.width > 1 ? Math.min(w / this.rig.width, h / this.rig.height) : 1;
    this.rig.width = w;
    this.rig.height = h;
    this.rig.state.scale *= k;
    if (this.tween) this.tween.to.scale *= k;
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(w, h, false);
    for (const t of [this.rtHigh, this.rtLow, this.rtAccum, this.rtMask]) t?.dispose();
    const msaa = this.stats.software ? 0 : 4;
    const W = Math.round(w * this.dpr);
    const H = Math.round(h * this.dpr);
    // Moving frames trade resolution for rate. A software rasteriser needs to trade more.
    const low = this.stats.software ? 0.6 : Math.min(this.dpr, 1.25);
    this.rtHigh = hdrTarget(W, H, msaa, true);
    this.rtLow = low < this.dpr ? hdrTarget(Math.round(w * low), Math.round(h * low), msaa, true) : null;
    this.rtAccum = hdrTarget(W, H, 0, false);
    this.rtMask = hdrTarget(W, H, msaa, true);
    this.plane.setView(w, h);
    this.touch();
  }

  /** Something visible changed. `active` keeps the interactive path for a moment. */
  touch(active = false): void {
    this.sceneDirty = true;
    this.maskDirty = true;
    this.accumulated = 0;
    this.stats.settled = false;
    if (active) this.interactiveUntil = performance.now() + 110;
    this.invalidate();
  }
  invalidate(): void {
    if (!this.raf && !document.hidden) this.raf = requestAnimationFrame(this.tick);
  }

  private readonly tick = (now: number): void => {
    this.raf = 0;
    const animating = this.plane.hasLines && this.playing && this.cutTarget !== null && !this.options.reducedMotion;
    if (this.quiet && now - this.lastDraw < 31) { this.invalidate(); return; }
    const t0 = performance.now();
    const dt = Math.min(0.1, (now - (this.lastTick || now)) / 1000);
    this.lastTick = now;
    this.lastDraw = now;
    let active = now < this.interactiveUntil;

    if (this.tween) {
      const s = Math.min(1, (now - this.tween.t0) / this.tween.ms);
      this.rig.state = mixState(this.tween.from, this.tween.to, s < 0 ? 0 : easePose(s));
      if (s >= 1) { this.rig.state = { ...this.tween.to }; this.tween = null; }
      active = true;
      this.sceneDirty = true;
    } else if (this.goal) {
      const k = this.options.reducedMotion ? 1 : 1 - Math.exp(-Math.max(dt, 0.004) / 0.045);
      const s = mixState(this.rig.state, this.goal, k);
      const g = this.goal;
      const px = Math.hypot(s.x - g.x, s.y - g.y, s.z - g.z) * s.scale;
      const done = px < 0.1 && Math.abs(s.yaw - g.yaw) < 0.01 && Math.abs(s.pitch - g.pitch) < 0.01 && Math.abs(s.scale / g.scale - 1) < 1e-4;
      this.rig.state = done ? { ...g } : s;
      if (done) this.goal = null;
      active = true;
      this.sceneDirty = true;
    }
    if (this.poseTween) {
      const s = Math.min(1, Math.max(0, (now - this.poseTween.t0) / this.poseTween.ms));
      this.setAngle(s >= 1 ? this.poseTween.to : this.poseTween.from + (this.poseTween.to - this.poseTween.from) * easePose(s));
      if (s >= 1) this.poseTween = null;
      active = true;
      this.sceneDirty = true;
    }
    for (const [key, apply] of [['cutTween', (v: number) => this.setClip(v)], ['studioTween', (v: number) => this.setStudio(v)]] as const) {
      const tw = this[key];
      if (!tw) continue;
      const s = Math.min(1, Math.max(0, (now - tw.t0) / tw.ms));
      apply(s >= 1 ? tw.to : tw.from + (tw.to - tw.from) * easePose(s));
      if (s >= 1) this[key] = null;
      active = true;
      this.sceneDirty = true;
    }

    this.updateGhosts();
    this.updateTunnel();
    this.updateStudioLevel();
    if (active || this.sceneDirty) { this.accumulated = 0; this.maskDirty = true; }
    const budget = this.quiet ? Math.min(16, this.samples) : this.samples;
    if (active) {
      this.renderScene(this.rtLow ?? this.rtHigh, null);
      this.stats.settled = false;
    } else if (this.streaming) {
      if (this.sceneDirty) this.renderScene(this.rtHigh, null);
      this.accumulated = budget;
    } else if (this.accumulated < (this.held ? 1 : budget)) {
      this.renderScene(this.rtHigh, this.accumulated);
      this.passes.blend((this.rtHigh as WebGLRenderTarget).texture, this.rtAccum as WebGLRenderTarget, 1 / (this.accumulated + 1));
      this.accumulated++;
    }
    this.sceneDirty = false;
    this.renderMask();
    const source = active ? (this.rtLow ?? this.rtHigh) : this.streaming ? this.rtHigh : this.rtAccum;
    const u = this.passes.output.uniforms;
    u.tMap.value = (source as WebGLRenderTarget).texture;
    u.tMask.value = this.rtMask?.texture;
    u.uMask.value = this.selected && this.cutTarget === null && !this.tunnelOn ? 0.95 : 0;
    u.uFlat.value = this.tunnelOn ? 1 : 0;
    u.uPx.value.set(1.1 / this.rig.width, 1.1 / this.rig.height);
    u.uDim.value = 1 - 0.55 * (1 - this.studio);
    this.passes.run(this.passes.output, null);

    if (this.cutTarget !== null) {
      if (animating) this.time += dt * TRACER_CLOCK;
      this.plane.setTime(this.time);
      this.plane.setPulses(!this.options.reducedMotion);
      this.rig.jitter = [0, 0];
      this.rig.apply();
      const auto = this.renderer.autoClear;
      this.renderer.autoClear = false;
      this.renderer.setRenderTarget(null);
      this.renderer.render(this.plane.scene, this.rig.camera);
      this.renderer.autoClear = auto;
    }

    this.stats.frames++;
    this.stats.accumulated = this.accumulated;
    this.stats.settled = !active && this.accumulated >= budget;
    this.stats.frameMs = performance.now() - t0;
    this.stats.geometries = this.renderer.info.memory.geometries;
    this.stats.textures = this.renderer.info.memory.textures;
    this.onFrame?.();
    if (active || this.accumulated < (this.held ? 1 : budget) || animating || this.goal || this.tween || this.poseTween) this.invalidate();
    else this.lastTick = 0;
  };

  /** `sample` null renders the interactive approximation; otherwise one area-light sample. */
  private renderScene(target: WebGLRenderTarget | null, sample: number | null): void {
    const KEY = 1.3;
    const SKY = 0.8;
    const place = (l: DirectionalLight, x: number, y: number, z: number) => {
      const n = 2.4 / Math.hypot(x, y, z);
      l.position.set(l.target.position.x + x * n, l.target.position.y + y * n, l.target.position.z + z * n);
      l.updateMatrixWorld();
    };
    if (sample === null) {
      place(this.key, -0.62, 1, 0.42);
      this.key.intensity = KEY;
      this.key.shadow.radius = 5;
      place(this.dome, 0.1, 1, -0.05);
      this.dome.intensity = SKY * 0.55;
      this.dome.shadow.radius = 9;
      this.sky.intensity = SKY * 0.6;
      this.rig.jitter = [0, 0];
      // The light rig is fixed while the camera moves, so its shadows are drawn once.
      // While the shape changes, the soft dome refreshes on every fourth frame only. A software
      // rasteriser refreshes both that rarely.
      const full = !this.shaping || this.stats.frames % 4 === 0;
      this.renderer.shadowMap.needsUpdate = !this.shadowsCurrent && (full || !this.stats.software);
      this.dome.shadow.autoUpdate = full;
      this.shadowsCurrent ||= full;
    } else {
      // R2 low-discrepancy sequence: area light, sky direction and pixel position all vary.
      const i = sample + 1;
      const a = (i * 0.7548776662) % 1;
      const b = (i * 0.569840291) % 1;
      const c = (i * 0.8191725134) % 1;
      const d = (i * 0.6710436067) % 1;
      place(this.key, -0.62 + (a - 0.5) * 0.9, 1, 0.42 + (b - 0.5) * 1.1);
      this.key.intensity = KEY;
      this.key.shadow.radius = 2;
      const h = 1 - c * 1.18;
      const az = d * Math.PI * 2;
      const s = Math.sqrt(Math.max(0, 1 - h * h));
      place(this.dome, s * Math.cos(az), h, s * Math.sin(az));
      this.dome.intensity = 2 * SKY * (h < 0 ? 0.22 : 1);
      this.dome.shadow.radius = 2;
      this.sky.intensity = 0;
      this.renderer.shadowMap.needsUpdate = true;
      this.dome.shadow.autoUpdate = true;
      this.shadowsCurrent = false;
      this.rig.jitter = sample === 0 ? [0, 0] : [a - 0.5, b - 0.5].map((v) => v / this.dpr) as [number, number];
    }
    this.rig.apply();
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.rig.camera);
  }

  private renderMask(): void {
    if (!this.maskDirty || !this.selected || this.cutTarget !== null || this.tunnelOn) return;
    this.maskDirty = false;
    const hidden: Mesh[] = [];
    for (const m of this.bodies.values()) if (m.visible && m.userData.partId !== this.selected) { m.visible = false; hidden.push(m); }
    const guide = this.guide.visible;
    const floor = this.floor.visible;
    this.guide.visible = this.floor.visible = false;
    const bg = this.scene.background;
    this.scene.background = null;
    this.scene.overrideMaterial = this.mask;
    this.rig.jitter = [0, 0];
    this.rig.apply();
    this.renderer.setRenderTarget(this.rtMask);
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.clear();
    this.renderer.render(this.scene, this.rig.camera);
    this.renderer.setClearColor(new Color(BACKGROUND), 1);
    this.scene.overrideMaterial = null;
    this.scene.background = bg;
    this.guide.visible = guide;
    this.floor.visible = floor;
    for (const m of hidden) m.visible = true;
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.abort.abort();
    this.observer.disconnect();
    for (const m of this.bodies.values()) m.geometry.dispose();
    for (const m of Object.values(this.materials)) { m.anisotropyMap?.dispose(); m.roughnessMap?.dispose(); m.dispose(); }
    this.scene.traverse((o) => { if (o instanceof Mesh) o.geometry.dispose(); });
    this.floor.material.dispose();
    this.mask.dispose();
    this.ghost.dispose();
    this.environment.dispose();
    this.plane.dispose();
    this.tunnel.dispose();
    this.lines.dispose();
    this.neutral.wing.dispose();
    this.neutral.support.dispose();
    this.passes.dispose();
    for (const t of [this.rtHigh, this.rtLow, this.rtAccum, this.rtMask]) t?.dispose();
    this.renderer.dispose();
  }
}
