import { conditionEstimate, luFactor, luSolve } from './linear';
import { insidePolygon, polylineGap, polylinesIntersect, selfIntersects, signedArea } from '../geometry/planar';

/**
 * Coupled Hess–Smith panel method: steady, incompressible, inviscid, two-dimensional.
 *
 * Every contour is a closed counter-clockwise polygon in XR,Z that starts and ends at its trailing
 * edge. Each panel carries its own constant source strength σ. Each lifting contour adds one
 * unknown vortex strength γ, constant over that contour. The equations are no-penetration at every
 * panel midpoint and one Kutta condition per lifting contour (equal tangential speed leaving the
 * two trailing-edge panels). All contours are solved in a single matrix; isolated-airfoil
 * solutions are never superposed.
 *
 * Free stream has unit magnitude along +X. Lengths may be in any single unit: velocities depend
 * only on ratios, so the design millimetres are used directly and forces are scaled in `loads.ts`.
 *
 * Panel frame: tangent t from node 1 to node 2, outward normal n = (t_z, −t_x).
 * With ξ along t and η along the left normal (−n), and β the angle subtended by the panel:
 *   source: u_ξ = ln(r1/r2)/2π,  u_η = β/2π
 *   vortex: u_ξ = −β/2π,         u_η = ln(r1/r2)/2π   (counter-clockwise positive)
 * On the outer face β = −π, which gives the analytic self terms +σ/2 along n and +γ/2 along t.
 */
export interface PanelContour { id: string; xz: Float64Array; lifting: boolean }

export interface PanelSolution {
  ids: string[];
  lifting: boolean[];
  /** Index of the first panel of each contour, plus the total. */
  offsets: Int32Array;
  n: number;
  x1: Float64Array; z1: Float64Array; x2: Float64Array; z2: Float64Array;
  xc: Float64Array; zc: Float64Array;
  tx: Float64Array; tz: Float64Array;
  len: Float64Array;
  sigma: Float64Array;
  /** Vortex strength per contour, zero when non-lifting. */
  gamma: Float64Array;
  /** Tangential velocity / U∞ on the outer face at each midpoint. */
  vt: Float64Array;
  cp: Float64Array;
  contours: Float64Array[];
  diagnostics: PanelDiagnostics;
}

export interface PanelDiagnostics {
  panels: number;
  /** max |V·n|/U∞ at the collocation points, evaluated again from the influence functions. */
  penetration: number;
  /** max |Vt(first) + Vt(last)|/U∞ over the lifting contours. */
  kutta: number;
  /** max over contours of |Σσℓ| / (U∞ · contour streamwise extent). Zero for a perfectly closed body. */
  sourceFlux: number;
  condition: number;
  /** Smallest gap between contours divided by the longest panel facing it. */
  slotResolution: number;
  minGap: number;
}

export class PanelError extends Error {
  constructor(readonly code: 'degenerate' | 'self-intersection' | 'intersection' | 'under-resolved' | 'singular' | 'kutta', message: string) {
    super(message);
    this.name = 'PanelError';
  }
}

const INV_2PI = 1 / (2 * Math.PI);

function validate(contours: PanelContour[]): { minGap: number; slotResolution: number } {
  for (const c of contours) {
    const m = c.xz.length;
    if (m < 14 || c.xz[0] !== c.xz[m - 2] || c.xz[1] !== c.xz[m - 1]) throw new PanelError('degenerate', `${c.id}: the contour is not closed`);
    for (let i = 0; i < m; i++) if (!Number.isFinite(c.xz[i])) throw new PanelError('degenerate', `${c.id}: non-finite coordinates`);
    const area = signedArea(c.xz);
    if (!(area > 0)) throw new PanelError('degenerate', `${c.id}: the contour has no positive area`);
    for (let i = 0; i + 3 < m; i += 2)
      if (Math.hypot(c.xz[i + 2] - c.xz[i], c.xz[i + 3] - c.xz[i + 1]) < 1e-9) throw new PanelError('degenerate', `${c.id}: zero-length panel`);
    if (m <= 1300 && selfIntersects(c.xz)) throw new PanelError('self-intersection', `${c.id}: the section crosses itself`);
  }
  let minGap = Infinity;
  let slotResolution = Infinity;
  const localPanel = (xz: Float64Array, x: number, z: number): number => {
    let best = Infinity;
    let len = 0;
    for (let i = 0; i + 3 < xz.length; i += 2) {
      const d = (0.5 * (xz[i] + xz[i + 2]) - x) ** 2 + (0.5 * (xz[i + 1] + xz[i + 3]) - z) ** 2;
      if (d < best) { best = d; len = Math.hypot(xz[i + 2] - xz[i], xz[i + 3] - xz[i + 1]); }
    }
    return len;
  };
  for (let i = 0; i < contours.length; i++)
    for (let j = i + 1; j < contours.length; j++) {
      if (polylinesIntersect(contours[i].xz, contours[j].xz)) throw new PanelError('intersection', `${contours[i].id} and ${contours[j].id} intersect`);
      const g = polylineGap(contours[i].xz, contours[j].xz);
      const l = Math.max(localPanel(contours[i].xz, ...g.from), localPanel(contours[j].xz, ...g.to));
      if (g.gap < minGap) minGap = g.gap;
      slotResolution = Math.min(slotResolution, g.gap / l);
    }
  if (slotResolution < 0.75) throw new PanelError('under-resolved', `The slot is ${minGap.toFixed(2)} mm, narrower than the panels facing it. Refine the section or open the slot.`);
  return { minGap, slotResolution };
}

export function solvePanels(contours: PanelContour[]): PanelSolution {
  if (contours.length === 0) throw new PanelError('degenerate', 'No contours to solve');
  const { minGap, slotResolution } = validate(contours);
  const offsets = new Int32Array(contours.length + 1);
  contours.forEach((c, i) => { offsets[i + 1] = offsets[i] + c.xz.length / 2 - 1; });
  const n = offsets[contours.length];
  const make = () => new Float64Array(n);
  const x1 = make(), z1 = make(), x2 = make(), z2 = make(), xc = make(), zc = make(), tx = make(), tz = make(), len = make();
  contours.forEach((c, e) => {
    for (let k = 0; k < offsets[e + 1] - offsets[e]; k++) {
      const p = offsets[e] + k;
      x1[p] = c.xz[k * 2]; z1[p] = c.xz[k * 2 + 1];
      x2[p] = c.xz[k * 2 + 2]; z2[p] = c.xz[k * 2 + 3];
      const l = Math.hypot(x2[p] - x1[p], z2[p] - z1[p]);
      len[p] = l;
      tx[p] = (x2[p] - x1[p]) / l; tz[p] = (z2[p] - z1[p]) / l;
      xc[p] = (x1[p] + x2[p]) / 2; zc[p] = (z1[p] + z2[p]) / 2;
    }
  });

  const lift = contours.map((c, i) => ({ c, i })).filter(({ c }) => c.lifting).map(({ i }) => i);
  const m = n + lift.length;
  const A = new Float64Array(m * m);
  const b = new Float64Array(m);
  // Influence of σ_j on (normal, tangential) at i; the vortex terms follow by a 90° turn.
  const At = new Float64Array(n * n);
  const Bn = new Float64Array(n * lift.length);
  const Bt = new Float64Array(n * lift.length);
  const liftOf = new Int32Array(n).fill(-1);
  lift.forEach((e, k) => { for (let p = offsets[e]; p < offsets[e + 1]; p++) liftOf[p] = k; });

  for (let i = 0; i < n; i++) {
    const nx = tz[i];
    const nz = -tx[i];
    for (let j = 0; j < n; j++) {
      let us: number;
      let vs: number;
      if (i === j) { us = 0; vs = -0.5; } else {
        const dx = xc[i] - x1[j];
        const dz = zc[i] - z1[j];
        const xi = dx * tx[j] + dz * tz[j];
        const eta = -dx * tz[j] + dz * tx[j];
        const L = len[j];
        const xl = xi - L;
        us = 0.5 * Math.log((xi * xi + eta * eta) / (xl * xl + eta * eta)) * INV_2PI;
        vs = Math.atan2(eta * L, xi * xl + eta * eta) * INV_2PI;
      }
      // Back to the global frame: (ξ,η) → ξ t + η (−n_j).
      const gx = us * tx[j] - vs * tz[j];
      const gz = us * tz[j] + vs * tx[j];
      const an = gx * nx + gz * nz;
      const at = gx * tx[i] + gz * tz[i];
      A[i * m + j] = an;
      At[i * n + j] = at;
      const k = liftOf[j];
      if (k >= 0) {
        // Vortex velocity is the source velocity turned +90°: (gx,gz) → (−gz, gx).
        Bn[i * lift.length + k] += -gz * nx + gx * nz;
        Bt[i * lift.length + k] += -gz * tx[i] + gx * tz[i];
      }
    }
    for (let k = 0; k < lift.length; k++) A[i * m + n + k] = Bn[i * lift.length + k];
    b[i] = -nx;
  }
  lift.forEach((e, k) => {
    const f = offsets[e];
    const l = offsets[e + 1] - 1;
    const row = (n + k) * m;
    for (let j = 0; j < n; j++) A[row + j] = At[f * n + j] + At[l * n + j];
    for (let q = 0; q < lift.length; q++) A[row + n + q] = Bt[f * lift.length + q] + Bt[l * lift.length + q];
    b[n + k] = -(tx[f] + tx[l]);
  });

  const Acopy = Float64Array.from(A);
  const lu = luFactor(A, m);
  if (lu.singular) throw new PanelError('singular', 'The influence matrix is singular for this section');
  const s = luSolve(lu, b);
  for (let i = 0; i < m; i++) if (!Number.isFinite(s[i])) throw new PanelError('singular', 'The linear solve did not produce finite strengths');
  const condition = conditionEstimate(lu);
  if (condition > 1e12) throw new PanelError('singular', `The influence matrix is ill conditioned (estimate ${condition.toExponential(1)})`);

  const sigma = s.slice(0, n);
  const gamma = new Float64Array(contours.length);
  lift.forEach((e, k) => { gamma[e] = s[n + k]; });

  const vt = new Float64Array(n);
  const cp = new Float64Array(n);
  let penetration = 0;
  for (let i = 0; i < n; i++) {
    let t = tx[i];
    let nn = tz[i];
    for (let j = 0; j < n; j++) { t += At[i * n + j] * sigma[j]; nn += Acopy[i * m + j] * sigma[j]; }
    for (let k = 0; k < lift.length; k++) { t += Bt[i * lift.length + k] * s[n + k]; nn += Bn[i * lift.length + k] * s[n + k]; }
    vt[i] = t;
    cp[i] = 1 - t * t;
    penetration = Math.max(penetration, Math.abs(nn));
  }
  let kutta = 0;
  for (const e of lift) kutta = Math.max(kutta, Math.abs(vt[offsets[e]] + vt[offsets[e + 1] - 1]));
  // Both surfaces must run towards the trailing edge there. If not, the imposed condition is a fiction.
  for (const e of lift) if (!(vt[offsets[e]] <= 1e-9 && vt[offsets[e + 1] - 1] >= -1e-9)) throw new PanelError('kutta', `The solved flow does not leave the trailing edge of ${contours[e].id}, so the result is not used`);
  let sourceFlux = 0;
  contours.forEach((c, e) => {
    let q = 0;
    for (let p = offsets[e]; p < offsets[e + 1]; p++) q += sigma[p] * len[p];
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < c.xz.length; i += 2) { lo = Math.min(lo, c.xz[i]); hi = Math.max(hi, c.xz[i]); }
    sourceFlux = Math.max(sourceFlux, Math.abs(q) / (hi - lo));
  });

  return {
    ids: contours.map((c) => c.id), lifting: contours.map((c) => c.lifting), offsets, n,
    x1, z1, x2, z2, xc, zc, tx, tz, len, sigma, gamma, vt, cp,
    contours: contours.map((c) => c.xz),
    diagnostics: { panels: n, penetration, kutta, sourceFlux, condition, slotResolution, minGap },
  };
}

/** Velocity / U∞ at any exterior point, from the same influence functions as the matrix. */
export function velocityAt(sol: PanelSolution, x: number, z: number, out: [number, number]): void {
  const { x1, z1, tx, tz, len, sigma, gamma, offsets } = sol;
  let u = 0;
  let w = 0;
  for (let e = 0; e < gamma.length; e++) {
    const g = gamma[e];
    for (let j = offsets[e]; j < offsets[e + 1]; j++) {
      const dx = x - x1[j];
      const dz = z - z1[j];
      const tjx = tx[j];
      const tjz = tz[j];
      const xi = dx * tjx + dz * tjz;
      const eta = -dx * tjz + dz * tjx;
      const L = len[j];
      const xl = xi - L;
      const e2 = eta * eta + 1e-18;
      const us = 0.5 * Math.log((xi * xi + e2) / (xl * xl + e2));
      const vs = Math.atan2(eta * L, xi * xl + eta * eta);
      const s = sigma[j];
      const a = s * us - g * vs; // along t
      const b = s * vs + g * us; // along the left normal
      u += a * tjx - b * tjz;
      w += a * tjz + b * tjx;
    }
  }
  out[0] = 1 + u * INV_2PI;
  out[1] = w * INV_2PI;
}

export const insideAnySolid = (sol: PanelSolution, x: number, z: number): boolean =>
  sol.contours.some((c) => insidePolygon(c, x, z));
