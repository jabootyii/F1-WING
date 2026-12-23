import { insidePolygon } from '../geometry/planar';

/**
 * Velocity on nested regular grids in one plane, from coarse to fine. Lengths are millimetres in the
 * design frame (XR, Z). Velocities are divided by the free-stream speed.
 *
 * The display shader and the probe read these numbers in the same way (`velocityIn`), so a probe value
 * is the value behind the colour. Components are interpolated first and turned into speed afterwards.
 */
export interface LevelSpec { x0: number; z0: number; step: number; nx: number; nz: number }
export interface Level extends LevelSpec {
  /** Four numbers for each node: vx, vz, 1 for fluid or 0 for no data, and 1 + the index of a divider or 0. */
  data: Float32Array;
}
export interface VelocityField {
  levels: Level[];
  /** Closed outlines of the solids, interleaved x, z. */
  contours: Float64Array[];
  /** Lines through thin solids: nx, nz, d, 0. Nodes on the other side of a line are never mixed in. */
  dividers: Float32Array;
}
export interface PlaneWindow { x0: number; x1: number; z0: number; z1: number }

export const MAX_LEVELS = 3;
/** Width of the blend from one grid to the next, in steps of the finer grid. */
export const BLEND = 6;

export function boundsOf(contours: readonly Float64Array[]): PlaneWindow {
  let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const c of contours) for (let i = 0; i < c.length; i += 2) { x0 = Math.min(x0, c[i]); x1 = Math.max(x1, c[i]); z0 = Math.min(z0, c[i + 1]); z1 = Math.max(z1, c[i + 1]); }
  return { x0, x1, z0, z1 };
}

/** A regular grid that covers a box, with its nodes on whole multiples of the step. */
export function gridOver(b: PlaneWindow, step: number): LevelSpec {
  const x0 = Math.floor(b.x0 / step) * step;
  const z0 = Math.floor(b.z0 / step) * step;
  return { x0, z0, step, nx: Math.ceil((b.x1 - x0) / step) + 1, nz: Math.ceil((b.z1 - z0) / step) + 1 };
}
const grow = (b: PlaneWindow, by: number): PlaneWindow => ({ x0: b.x0 - by, x1: b.x1 + by, z0: b.z0 - by, z1: b.z1 + by });

/** The far field changes slowly and the slots do not: 12 mm outside, 4 mm near the wing, 1.25 mm or less around the solids. */
export function planLevels(contours: readonly Float64Array[], window: PlaneWindow, minGap = Infinity): LevelSpec[] {
  const b = boundsOf(contours);
  let fine = Math.min(1.25, Math.max(0.5, minGap / 8));
  const inner = grow(b, 26);
  const area = (inner.x1 - inner.x0) * (inner.z1 - inner.z0);
  fine = Math.max(fine, Math.sqrt(area / 120_000));
  return [gridOver(window, 12), gridOver(grow(b, 96), 4), gridOver(inner, fine)];
}

const nodes = (s: LevelSpec): number => s.nx * s.nz;
export const emptyLevel = (s: LevelSpec): Level => ({ ...s, data: new Float32Array(nodes(s) * 4) });

/** Row spans of a polygon, so a whole grid is masked without testing every node against every edge. */
export function markSolids(spec: LevelSpec, contours: readonly Float64Array[]): Uint8Array {
  const solid = new Uint8Array(nodes(spec));
  for (const c of contours) for (let j = 0; j < spec.nz; j++) {
    const z = spec.z0 + j * spec.step;
    const cross: number[] = [];
    for (let i = 0, k = c.length - 2; i < c.length; k = i, i += 2) {
      const [za, zb] = [c[i + 1], c[k + 1]];
      if (za > z !== zb > z) cross.push(((c[k] - c[i]) * (z - za)) / (zb - za) + c[i]);
    }
    cross.sort((a, b) => a - b);
    for (let q = 0; q + 1 < cross.length; q += 2) {
      const from = Math.max(0, Math.ceil((cross[q] - spec.x0) / spec.step));
      const to = Math.min(spec.nx - 1, Math.floor((cross[q + 1] - spec.x0) / spec.step));
      for (let i = from; i <= to; i++) solid[j * spec.nx + i] = 1;
    }
  }
  return solid;
}

/**
 * Finds the cells where a solid is thinner than the grid, which happens near each trailing edge. The
 * mid-line of the solid divides such a cell, so that air above and below is never averaged together.
 * Contours run from the trailing edge over one surface and back along the other.
 */
export function divide(levels: Level[], contours: readonly Float64Array[]): Float32Array {
  const lines: number[] = [];
  for (const L of levels) for (const c of contours) {
    const n = c.length / 2 - 1;
    let from: [number, number] | null = null;
    for (let i = 0; i <= n / 2; i++) {
      const [ax, az, bx, bz] = [c[2 * i], c[2 * i + 1], c[2 * (n - i)], c[2 * (n - i) + 1]];
      const at: [number, number] = [(ax + bx) / 2, (az + bz) / 2];
      if (from) {
        const [dx, dz] = [at[0] - from[0], at[1] - from[1]];
        const l = Math.hypot(dx, dz);
        if (l > 1e-9) {
          const [px, pz] = [-dz / l, dx / l];
          const id = lines.length / 4 + 1;
          lines.push(px, pz, px * at[0] + pz * at[1], 0);
          for (let t = 0, m = Math.ceil((l / L.step) * 4); t <= m; t++) {
            const ci = Math.floor((from[0] + (dx * t) / m - L.x0) / L.step);
            const cj = Math.floor((from[1] + (dz * t) / m - L.z0) / L.step);
            if (ci >= 0 && cj >= 0 && ci < L.nx - 1 && cj < L.nz - 1 && !L.data[(cj * L.nx + ci) * 4 + 3]) L.data[(cj * L.nx + ci) * 4 + 3] = id;
          }
        }
        if (Math.hypot(ax - bx, az - bz) > 2 * L.step) break;
      }
      from = at;
    }
  }
  return Float32Array.from(lines);
}

/** Interpolated velocity on one level, or null where every usable node is solid. */
export function velocityOn(L: Level, dividers: Float32Array, x: number, z: number, out: [number, number]): boolean {
  const u = (x - L.x0) / L.step;
  const w = (z - L.z0) / L.step;
  const i = Math.min(L.nx - 2, Math.max(0, Math.floor(u)));
  const j = Math.min(L.nz - 2, Math.max(0, Math.floor(w)));
  const [a, b] = [u - i, w - j];
  const k = (j * L.nx + i) * 4;
  const id = L.data[k + 3];
  let [px, pz, pd] = [0, 0, 0];
  if (id) { const q = (id - 1) * 4; px = dividers[q]; pz = dividers[q + 1]; pd = dividers[q + 2]; }
  const mine = px * x + pz * z - pd >= 0;
  let [sx, sz, sw] = [0, 0, 0];
  for (let q = 0; q < 4; q++) {
    const [di, dj] = [q & 1, q >> 1];
    const m = k + (di + dj * L.nx) * 4;
    if (!L.data[m + 2]) continue;
    if (id && px * (L.x0 + (i + di) * L.step) + pz * (L.z0 + (j + dj) * L.step) - pd >= 0 !== mine) continue;
    const weight = (di ? a : 1 - a) * (dj ? b : 1 - b) + 1e-6;
    sx += L.data[m] * weight; sz += L.data[m + 1] * weight; sw += weight;
  }
  if (sw === 0) return false;
  out[0] = sx / sw; out[1] = sz / sw;
  return true;
}

/** Velocity at a point, exactly as it is drawn. Null inside a solid, outside the plane, or without data. */
export function velocityIn(f: VelocityField, x: number, z: number): [number, number] | null {
  if (f.contours.some((c) => insidePolygon(c, x, z))) return null;
  let out: [number, number] | null = null;
  for (const L of f.levels) {
    const edge = Math.min(x - L.x0, z - L.z0, L.x0 + (L.nx - 1) * L.step - x, L.z0 + (L.nz - 1) * L.step - z) / L.step;
    if (edge < 0) continue;
    const v: [number, number] = [0, 0];
    const known = velocityOn(L, f.dividers, x, z, v);
    if (!out) { out = known ? v : null; continue; }
    const t = Math.min(1, edge / BLEND);
    if (!known) { if (t >= 1) return null; continue; }
    out = [out[0] + (v[0] - out[0]) * t, out[1] + (v[1] - out[1]) * t];
  }
  return out;
}

export const speedOf = (v: readonly [number, number]): number => Math.hypot(v[0], v[1]);

/** Share of the coarse grid outside a range, and the extremes over every level. For the legend. */
export function rangeOf(f: VelocityField): { min: number; max: number } {
  let [min, max] = [Infinity, 0];
  for (const L of f.levels) for (let k = 0; k < L.data.length; k += 4) if (L.data[k + 2]) { const s = Math.hypot(L.data[k], L.data[k + 1]); if (s < min) min = s; if (s > max) max = s; }
  return { min, max };
}
