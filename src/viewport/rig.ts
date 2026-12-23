import { Matrix4, PerspectiveCamera } from 'three';
import { DEG } from '../core/units';
import { designToScene, type Vec3 } from '../core/frames';

/**
 * One camera around one object. All views, from the long-lens hero to the near-orthographic rear
 * elevation, are values of the same six numbers, so any change is a continuous move.
 */
export interface CameraState {
  /** Look-at point, design frame, mm. */
  x: number; y: number; z: number;
  /** Azimuth of the camera about Z, degrees from +X (aft) toward +Y (right). */
  yaw: number;
  pitch: number;
  /** CSS pixels per millimetre at the look-at point. */
  scale: number;
  /** Vertical field of view, degrees. */
  fov: number;
}

export interface Insets { left: number; right: number; top: number; bottom: number }

export interface Basis { right: Vec3; up: Vec3; back: Vec3 }

export function basisOf(yaw: number, pitch: number): Basis {
  const cy = Math.cos(yaw * DEG), sy = Math.sin(yaw * DEG), cp = Math.cos(pitch * DEG), sp = Math.sin(pitch * DEG);
  return { back: [cp * cy, cp * sy, sp], right: [-sy, cy, 0], up: [-sp * cy, -sp * sy, cp] };
}

const dot = (a: Readonly<Vec3>, b: Readonly<Vec3>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export class CameraRig {
  readonly camera = new PerspectiveCamera(20, 1, 0.01, 100);
  state: CameraState = { x: 400, y: 0, z: 790, yaw: 38, pitch: 24, scale: 0.7, fov: 17 };
  width = 1;
  height = 1;
  insets: Insets = { left: 0, right: 0, top: 0, bottom: 0 };
  /** Sub-pixel offset used while accumulating. */
  jitter: [number, number] = [0, 0];

  get distance(): number {
    return this.height / 2 / (this.state.scale * Math.tan((this.state.fov * DEG) / 2));
  }
  /** Screen centre of the unobstructed area. */
  get centre(): [number, number] {
    const { left, right, top, bottom } = this.insets;
    return [left + (this.width - left - right) / 2, top + (this.height - top - bottom) / 2];
  }
  get clear(): [number, number] {
    const { left, right, top, bottom } = this.insets;
    return [Math.max(50, this.width - left - right), Math.max(50, this.height - top - bottom)];
  }

  projectWith(s: CameraState, p: Readonly<Vec3>): [number, number] {
    const b = basisOf(s.yaw, s.pitch);
    const d: Vec3 = [p[0] - s.x, p[1] - s.y, p[2] - s.z];
    const D = this.height / 2 / (s.scale * Math.tan((s.fov * DEG) / 2));
    const k = (D / Math.max(1, D - dot(d, b.back))) * s.scale;
    const [cx, cy] = this.centre;
    return [cx + dot(d, b.right) * k, cy - dot(d, b.up) * k];
  }
  project(p: Readonly<Vec3>): [number, number] { return this.projectWith(this.state, p); }

  apply(): void {
    const s = this.state;
    const b = basisOf(s.yaw, s.pitch);
    const D = this.distance;
    const eye = designToScene([s.x + b.back[0] * D, s.y + b.back[1] * D, s.z + b.back[2] * D]);
    const r = designToScene([b.right[0] * 1000, b.right[1] * 1000, b.right[2] * 1000]);
    const u = designToScene([b.up[0] * 1000, b.up[1] * 1000, b.up[2] * 1000]);
    const k = designToScene([b.back[0] * 1000, b.back[1] * 1000, b.back[2] * 1000]);
    const c = this.camera;
    c.matrixAutoUpdate = false;
    c.matrix.copy(new Matrix4().set(r[0], u[0], k[0], eye[0], r[1], u[1], k[1], eye[1], r[2], u[2], k[2], eye[2], 0, 0, 0, 1));
    c.matrix.decompose(c.position, c.quaternion, c.scale);
    c.matrixWorldNeedsUpdate = true;
    c.updateMatrixWorld(true);
    c.fov = s.fov;
    c.aspect = this.width / this.height;
    const dm = D / 1000;
    c.near = Math.max(0.02, dm - 6);
    c.far = dm + 8;
    const [cx, cy] = this.centre;
    c.setViewOffset(this.width, this.height, this.width / 2 - cx + this.jitter[0], this.height / 2 - cy + this.jitter[1], this.width, this.height);
  }

  /** Frame a point set inside a fraction of the unobstructed area. Direction and lens are kept. */
  frame(points: readonly Vec3[], dir: { yaw: number; pitch: number; fov: number }, fraction: [number, number], bias: [number, number] = [0, 0]): CameraState {
    const s: CameraState = { ...this.state, ...dir };
    const n = points.length || 1;
    s.x = points.reduce((a, p) => a + p[0], 0) / n;
    s.y = points.reduce((a, p) => a + p[1], 0) / n;
    s.z = points.reduce((a, p) => a + p[2], 0) / n;
    const [w, h] = this.clear;
    const [cx, cy] = this.centre;
    for (let i = 0; i < 12; i++) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const p of points) {
        const [x, y] = this.projectWith(s, p);
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      const b = basisOf(s.yaw, s.pitch);
      const mx = ((x0 + x1) / 2 - cx - bias[0] * w) / s.scale;
      const my = -((y0 + y1) / 2 - cy - bias[1] * h) / s.scale;
      s.x += b.right[0] * mx + b.up[0] * my;
      s.y += b.right[1] * mx + b.up[1] * my;
      s.z += b.right[2] * mx + b.up[2] * my;
      s.scale *= Math.min((w * fraction[0]) / (x1 - x0), (h * fraction[1]) / (y1 - y0));
    }
    return s;
  }
}

export const mixState = (a: CameraState, b: CameraState, t: number): CameraState => {
  const m = (p: number, q: number) => p + (q - p) * t;
  let dy = b.yaw - a.yaw;
  dy -= 360 * Math.round(dy / 360);
  return {
    x: m(a.x, b.x), y: m(a.y, b.y), z: m(a.z, b.z), yaw: a.yaw + dy * t, pitch: m(a.pitch, b.pitch),
    scale: Math.exp(m(Math.log(a.scale), Math.log(b.scale))),
    // Interpolate focal length rather than angle so the perspective change reads evenly.
    fov: (2 / DEG) * Math.atan(1 / m(1 / Math.tan((a.fov * DEG) / 2), 1 / Math.tan((b.fov * DEG) / 2))),
  };
};
