import { insidePolygon } from '../geometry/planar';
import { velocityAt, type PanelSolution } from './panel';

/** Rectangular sampling window in the solved plane, millimetres. A display window, not a flow boundary. */
export interface FieldWindow { x0: number; x1: number; z0: number; z1: number }

export interface FieldGrid { xs: Float32Array; zs: Float32Array }
export interface FieldSample extends FieldGrid {
  /** Cp at each node, row-major by z. */
  cp: Float32Array;
  /** 1 inside a solid. Those values are filled from fluid neighbours so interpolation stays clean. */
  mask: Uint8Array;
}

function axis(lo: number, a: number, b: number, hi: number, fine: number, coarse: number): Float32Array {
  const v: number[] = [];
  const nl = Math.max(1, Math.ceil((a - lo) / coarse));
  for (let i = 0; i < nl; i++) v.push(lo + ((a - lo) * i) / nl);
  const nm = Math.max(1, Math.ceil((b - a) / fine));
  for (let i = 0; i < nm; i++) v.push(a + ((b - a) * i) / nm);
  const nh = Math.max(1, Math.ceil((hi - b) / coarse));
  for (let i = 0; i <= nh; i++) v.push(b + ((hi - b) * i) / nh);
  return Float32Array.from(v);
}

/** Tensor grid, fine around the solids and coarse outside. */
export function planGrid(sol: PanelSolution, w: FieldWindow, fine = 3, coarse = 16): FieldGrid {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const c of sol.contours)
    for (let i = 0; i < c.length; i += 2) {
      x0 = Math.min(x0, c[i]); x1 = Math.max(x1, c[i]);
      z0 = Math.min(z0, c[i + 1]); z1 = Math.max(z1, c[i + 1]);
    }
  const pad = 26;
  return {
    xs: axis(w.x0, Math.max(w.x0 + 1, x0 - pad), Math.min(w.x1 - 1, x1 + pad), w.x1, fine, coarse),
    zs: axis(w.z0, Math.max(w.z0 + 1, z0 - pad), Math.min(w.z1 - 1, z1 + pad), w.z1, fine, coarse),
  };
}

export function sampleField(sol: PanelSolution, grid: FieldGrid): FieldSample {
  const { xs, zs } = grid;
  const nx = xs.length;
  const nz = zs.length;
  const cp = new Float32Array(nx * nz);
  const mask = new Uint8Array(nx * nz);
  const v: [number, number] = [0, 0];
  for (let j = 0; j < nz; j++)
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (sol.contours.some((c) => insidePolygon(c, xs[i], zs[j]))) { mask[k] = 1; continue; }
      velocityAt(sol, xs[i], zs[j], v);
      cp[k] = 1 - v[0] * v[0] - v[1] * v[1];
    }
  // Extend fluid values a few cells into the solids. The solid is drawn on top of them.
  let front = mask.slice();
  for (let pass = 0; pass < 4; pass++) {
    const next = front.slice();
    for (let j = 1; j < nz - 1; j++)
      for (let i = 1; i < nx - 1; i++) {
        const k = j * nx + i;
        if (!front[k]) continue;
        let s = 0;
        let n = 0;
        for (const q of [k - 1, k + 1, k - nx, k + nx]) if (!front[q]) { s += cp[q]; n++; }
        if (n) { cp[k] = s / n; next[k] = 0; }
      }
    front = next;
  }
  return { xs, zs, cp, mask };
}

export type LineEnd = 'exit' | 'solid' | 'stagnation' | 'limit';
/** `data` is interleaved x, z, t, |V|/U∞. t is in millimetres of free-stream travel. */
export interface Streamline { data: Float32Array; end: LineEnd }

export interface StreamOptions { tolerance?: number; maxStep?: number; maxPoints?: number }

/** Adaptive Bogacki–Shampine 3(2) integration through the solved velocity field. */
export function traceStreamline(sol: PanelSolution, x: number, z: number, w: FieldWindow, opt: StreamOptions = {}): Streamline {
  const tol = opt.tolerance ?? 0.02;
  const maxStep = opt.maxStep ?? 18;
  const maxPoints = opt.maxPoints ?? 900;
  const data: number[] = [];
  const inside = (px: number, pz: number) => sol.contours.some((c) => insidePolygon(c, px, pz));
  const boxes = sol.contours.map((c) => {
    let a = Infinity, b = -Infinity, d = Infinity, e = -Infinity;
    for (let i = 0; i < c.length; i += 2) { a = Math.min(a, c[i]); b = Math.max(b, c[i]); d = Math.min(d, c[i + 1]); e = Math.max(e, c[i + 1]); }
    return [a - 16, b + 16, d - 16, e + 16];
  });
  const near = (px: number, pz: number) => boxes.some(([a, b, c, d]) => px > a && px < b && pz > c && pz < d);
  if (inside(x, z)) return { data: new Float32Array(), end: 'solid' };
  const k1: [number, number] = [0, 0];
  const k2: [number, number] = [0, 0];
  const k3: [number, number] = [0, 0];
  const k4: [number, number] = [0, 0];
  let t = 0;
  let h = 6;
  velocityAt(sol, x, z, k1);
  data.push(x, z, 0, Math.hypot(k1[0], k1[1]));
  let end: LineEnd = 'limit';
  while (data.length / 4 < maxPoints) {
    const speed = Math.hypot(k1[0], k1[1]);
    if (speed < 0.015) { end = 'stagnation'; break; }
    const cap = (near(x, z) ? 5 : maxStep) / speed;
    h = Math.min(h, cap);
    velocityAt(sol, x + 0.5 * h * k1[0], z + 0.5 * h * k1[1], k2);
    velocityAt(sol, x + 0.75 * h * k2[0], z + 0.75 * h * k2[1], k3);
    const nx = x + h * (2 / 9 * k1[0] + 1 / 3 * k2[0] + 4 / 9 * k3[0]);
    const nz = z + h * (2 / 9 * k1[1] + 1 / 3 * k2[1] + 4 / 9 * k3[1]);
    velocityAt(sol, nx, nz, k4);
    const ex = h * (-5 / 72 * k1[0] + 1 / 12 * k2[0] + 1 / 9 * k3[0] - 1 / 8 * k4[0]);
    const ez = h * (-5 / 72 * k1[1] + 1 / 12 * k2[1] + 1 / 9 * k3[1] - 1 / 8 * k4[1]);
    const err = Math.hypot(ex, ez);
    const solid = inside(nx, nz);
    if ((err > tol || solid) && h * speed > 0.05) { h *= solid ? 0.5 : Math.max(0.25, 0.9 * Math.cbrt(tol / err)); continue; }
    if (solid) { end = 'solid'; break; }
    x = nx; z = nz; t += h;
    k1[0] = k4[0]; k1[1] = k4[1];
    data.push(x, z, t, Math.hypot(k1[0], k1[1]));
    if (x < w.x0 || x > w.x1 || z < w.z0 || z > w.z1) { end = 'exit'; break; }
    h *= Math.min(3, Math.max(0.4, 0.9 * Math.cbrt(tol / Math.max(err, 1e-9))));
  }
  return { data: Float32Array.from(data), end };
}
