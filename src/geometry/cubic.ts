import { hermite } from './hermite';

/**
 * Section drawn with cubic Bézier curves. Each surface has two segments that meet at one body node:
 *
 *   nose (0,0) ─ vertical handle ─ … ─ handle A ─ node (X,Z) ─ handle B ─ … ─ handle C ─ (1,0)
 *
 * Everything is a fraction of chord. The node tangent has slope S, so the surface is smooth there.
 * Both nose handles are vertical and their lengths come from one shared nose radius, so tangent and
 * curvature agree across the leading edge. Handles are stored as slopes and streamwise lengths,
 * which keeps every curve single valued in x and lets each number vary along the span.
 */
export const CUBIC_KEYS = [
  'nose', 'upX', 'upZ', 'upS', 'upA', 'upB', 'upT', 'upC', 'loX', 'loZ', 'loS', 'loA', 'loB', 'loT', 'loC',
] as const;
export type CubicKey = (typeof CUBIC_KEYS)[number];
export type CubicValues = Record<CubicKey, number>;
export type Surface = 'up' | 'lo';

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Nearest values that still describe a single-valued curve. */
export function legalCubic(v: CubicValues): CubicValues {
  const o = { ...v, nose: clamp(v.nose, 1e-5, 0.2) };
  for (const s of ['up', 'lo'] as const) {
    const X = (o[`${s}X`] = clamp(v[`${s}X`], 0.06, 0.94));
    o[`${s}A`] = clamp(v[`${s}A`], 0.03 * X, 0.97 * X);
    o[`${s}B`] = clamp(v[`${s}B`], 0.03 * (1 - X), 0.97 * (1 - X));
    o[`${s}C`] = clamp(v[`${s}C`], 0.03 * (1 - X), 0.97 * (1 - X));
    o[`${s}Z`] = clamp(v[`${s}Z`], -0.5, 0.5);
    o[`${s}S`] = clamp(v[`${s}S`], -3, 3);
    o[`${s}T`] = clamp(v[`${s}T`], -3, 3);
  }
  return o;
}

/** Bézier control points of one surface: x0…x6, z0…z6. Points 0–3 and 3–6 are the two segments. */
export function controlPoints(v: CubicValues, s: Surface): { x: number[]; z: number[] } {
  const g = s === 'up' ? 1 : -1;
  const X = v[`${s}X`];
  const Z = v[`${s}Z`];
  const S = v[`${s}S`];
  const b = X - v[`${s}A`];
  // Curvature of a cubic at its end is (2/3)·h/a², with a the handle length and h = b here.
  const a = Math.sqrt((2 * v.nose * b) / 3);
  return {
    x: [0, 0, b, X, X + v[`${s}B`], 1 - v[`${s}C`], 1],
    z: [0, g * a, Z - S * v[`${s}A`], Z, Z + S * v[`${s}B`], -v[`${s}T`] * v[`${s}C`], 0],
  };
}

const bez = (a: number, b: number, c: number, d: number, t: number) => {
  const q = 1 - t;
  return q * q * q * a + 3 * q * q * t * b + 3 * q * t * t * c + t * t * t * d;
};
const dbez = (a: number, b: number, c: number, d: number, t: number) => {
  const q = 1 - t;
  return 3 * (q * q * (b - a) + 2 * q * t * (c - b) + t * t * (d - c));
};

export class CubicShape {
  readonly values: CubicValues;
  private readonly up: { x: number[]; z: number[] };
  private readonly lo: { x: number[]; z: number[] };
  constructor(values: CubicValues) {
    this.values = legalCubic(values);
    this.up = controlPoints(this.values, 'up');
    this.lo = controlPoints(this.values, 'lo');
  }

  /** Segment start index and curve parameter where the surface reaches chord fraction u. */
  private locate(c: { x: number[] }, u: number): [number, number] {
    if (u <= 0) return [0, 0];
    if (u >= 1) return [3, 1];
    const k = u <= c.x[3] ? 0 : 3;
    const [a, b, d, e] = [c.x[k], c.x[k + 1], c.x[k + 2], c.x[k + 3]];
    let lo = 0;
    let hi = 1;
    let t = k === 0 ? Math.min(1, Math.sqrt(u / Math.max(1e-9, e))) : (u - a) / (e - a);
    for (let i = 0; i < 60; i++) {
      const f = bez(a, b, d, e, t) - u;
      if (Math.abs(f) < 1e-15) break;
      if (f > 0) hi = t; else lo = t;
      const s = dbez(a, b, d, e, t);
      let n = s > 1e-12 ? t - f / s : -1;
      if (!(n > lo && n < hi)) n = (lo + hi) / 2;
      if (Math.abs(n - t) < 1e-15) { t = n; break; }
      t = n;
    }
    return [k, t];
  }

  z(u: number, side: 1 | -1): number {
    const c = side === 1 ? this.up : this.lo;
    const [k, t] = this.locate(c, u);
    return bez(c.z[k], c.z[k + 1], c.z[k + 2], c.z[k + 3], t);
  }
  /** Direction of travel from nose to trailing edge. Vertical at the nose and never zero. */
  tangent(u: number, side: 1 | -1): [number, number] {
    const c = side === 1 ? this.up : this.lo;
    const [k, t] = this.locate(c, u);
    return [dbez(c.x[k], c.x[k + 1], c.x[k + 2], c.x[k + 3], t), dbez(c.z[k], c.z[k + 1], c.z[k + 2], c.z[k + 3], t)];
  }
  camber(u: number): number { return (this.z(u, 1) + this.z(u, -1)) / 2; }
}

/* ------------------------------------------------------------ measured form */

export interface SectionMeasure {
  /** Largest thickness across the chord line, chord fraction, and where it is. */
  thickness: number; thicknessAt: number;
  /** Largest camber, positive when it bows downwards, and where it is. */
  camber: number; camberAt: number;
  /** Chord fraction. */
  noseRadius: number;
  /** Angle between the two surfaces at the trailing edge, degrees. */
  teAngle: number;
}

const GRID = Array.from({ length: 161 }, (_, i) => (1 - Math.cos((Math.PI * i) / 160)) / 2);

const peak = (xs: number[], ys: number[]): [number, number] => {
  let i = 0;
  for (let k = 1; k < ys.length; k++) if (ys[k] > ys[i]) i = k;
  if (i === 0 || i === ys.length - 1) return [xs[i], ys[i]];
  const [x0, x1, x2, y0, y1, y2] = [xs[i - 1], xs[i], xs[i + 1], ys[i - 1], ys[i], ys[i + 1]];
  const d1 = (y1 - y0) / (x1 - x0);
  const d2 = ((y2 - y1) / (x2 - x1) - d1) / (x2 - x0);
  if (!(d2 < 0)) return [x1, y1];
  const x = (x0 + x1) / 2 - d1 / (2 * d2);
  return [x, y0 + d1 * (x - x0) + d2 * (x - x0) * (x - x1)];
};

export function measureSurfaces(up: (u: number) => number, lo: (u: number) => number): Omit<SectionMeasure, 'noseRadius' | 'teAngle'> {
  const U = GRID.map(up);
  const L = GRID.map(lo);
  const [ta, t] = peak(GRID, U.map((v, i) => v - L[i]));
  const [da, d] = peak(GRID, U.map((v, i) => -(v + L[i]) / 2));
  const [ua, u] = peak(GRID, U.map((v, i) => (v + L[i]) / 2));
  return { thickness: t, thicknessAt: ta, camber: d >= u ? d : -u, camberAt: d >= u ? da : ua };
}

const DEG = Math.PI / 180;
export function measureCubic(values: CubicValues): SectionMeasure {
  const s = new CubicShape(values);
  return {
    ...measureSurfaces((u) => s.z(u, 1), (u) => s.z(u, -1)),
    noseRadius: s.values.nose,
    teAngle: (Math.atan(s.values.loT) - Math.atan(s.values.upT)) / DEG,
  };
}

/* ----------------------------------------------------- edits by measurement */

/** Change the surfaces by functions of chord fraction, applied at the node and the trailing edge. */
function reshape(v: CubicValues, f: (s: Surface, z: number, x: number) => number): CubicValues {
  const shape = new CubicShape(v);
  const o = { ...shape.values };
  const h = 1e-4;
  for (const s of ['up', 'lo'] as const) {
    const side = s === 'up' ? 1 : -1;
    const at = (x: number) => f(s, shape.z(x, side), x) - shape.z(x, side);
    const X = o[`${s}X`];
    o[`${s}Z`] += at(X);
    o[`${s}S`] += (at(X + h) - at(X - h)) / (2 * h);
    o[`${s}T`] += (at(1) - at(1 - h)) / h;
  }
  return o;
}

/** Repeat an edit until the measured quantity equals the request. */
function reach(v: CubicValues, want: number, read: (m: SectionMeasure) => number, step: (q: CubicValues, target: number, now: number) => CubicValues): CubicValues {
  let q = v;
  for (let i = 0; i < 12; i++) {
    const now = read(measureCubic(q));
    if (Math.abs(now - want) < 1e-9) break;
    q = legalCubic(step(q, want, now));
  }
  return q;
}

export const withThickness = (v: CubicValues, want: number): CubicValues =>
  reach(v, clamp(want, 0.02, 0.35), (m) => m.thickness, (q, t, now) => {
    const k = t / Math.max(1e-6, now);
    const s = new CubicShape(q);
    return { ...reshape(q, (_, z, x) => { const c = s.camber(x); return c + k * (z - c); }), nose: q.nose * k * k };
  });

export const withCamber = (v: CubicValues, want: number): CubicValues =>
  reach(v, clamp(want, -0.12, 0.25), (m) => m.camber, (q, c, now) => {
    const s = new CubicShape(q);
    // A cambered line is scaled so its peak stays put. A straight one receives a parabola.
    return Math.abs(now) > 0.004 && c * now > 0
      ? reshape(q, (_, z, x) => z + (c / now - 1) * s.camber(x))
      : reshape(q, (_, z, x) => z - 4 * (c - now) * x * (1 - x));
  });

export const withCamberAt = (v: CubicValues, want: number): CubicValues =>
  reach(v, clamp(want, 0.15, 0.85), (m) => m.camberAt, (q, p, now) => {
    const s = new CubicShape(q);
    const g = 1 + 0.7 * (Math.log(clamp(now, 0.02, 0.98)) / Math.log(p) - 1);
    return reshape(q, (_, z, x) => z + s.camber(x ** g) - s.camber(x));
  });

export const withThicknessAt = (v: CubicValues, want: number): CubicValues =>
  reach(v, clamp(want, 0.12, 0.7), (m) => m.thicknessAt, (q, p, now) => {
    const d = 0.8 * (p - now);
    const s = new CubicShape(q);
    const o = { ...q };
    for (const k of ['up', 'lo'] as const) {
      const X = q[`${k}X`];
      const Y = clamp(X + d, 0.06, 0.94);
      o[`${k}X`] = Y;
      o[`${k}Z`] = s.camber(Y) + (q[`${k}Z`] - s.camber(X));
      o[`${k}A`] = (q[`${k}A`] * Y) / X;
      o[`${k}B`] = (q[`${k}B`] * (1 - Y)) / (1 - X);
      o[`${k}C`] = (q[`${k}C`] * (1 - Y)) / (1 - X);
    }
    return o;
  });

export const withNoseRadius = (v: CubicValues, r: number): CubicValues => legalCubic({ ...v, nose: r });

export function withTeAngle(v: CubicValues, deg: number): CubicValues {
  const mean = (Math.atan(v.upT) + Math.atan(v.loT)) / 2;
  const half = (clamp(deg, 2, 60) * DEG) / 2;
  return legalCubic({ ...v, upT: Math.tan(mean - half), loT: Math.tan(mean + half) });
}

/* ------------------------------------------------------------------ fitting */

function solveSymmetric(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k;
    [M[i], M[p]] = [M[p], M[i]];
    if (Math.abs(M[i][i]) < 1e-300) return b.map(() => 0);
    for (let k = i + 1; k < n; k++) {
      const f = M[k][i] / M[i][i];
      for (let j = i; j <= n; j++) M[k][j] -= f * M[i][j];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i][n];
    for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j];
    x[i] = s / M[i][i];
  }
  return x;
}

const FIT_U = Array.from({ length: 56 }, (_, i) => (1 - Math.cos((Math.PI * (i + 1)) / 58)) / 2);

/** Least-squares fit of one surface. Levenberg–Marquardt over the node, slopes, lengths and nose. */
function fitSide(z: (u: number) => number, s: Surface, nose: number | null): { v: Partial<CubicValues>; nose: number; error: number } {
  const target = FIT_U.map(z);
  let im = 0;
  target.forEach((t, i) => { if (Math.abs(t) > Math.abs(target[im])) im = i; });
  const X0 = clamp(FIT_U[im], 0.2, 0.6);
  const near = Math.max(1e-4, Math.abs(z(0.004)));
  let p = [X0, z(X0), 0, 0.5, 0.45, (z(1) - z(0.97)) / 0.03, 0.45, Math.log(nose ?? clamp(near ** 2 / 0.008, 5e-4, 0.1))];
  const free = nose === null ? 8 : 7;
  const build = (q: number[]): CubicValues => {
    const X = clamp(q[0], 0.08, 0.92);
    const side = { X, Z: q[1], S: q[2], A: clamp(q[3], 0.05, 0.95) * X, B: clamp(q[4], 0.05, 0.95) * (1 - X), T: q[5], C: clamp(q[6], 0.05, 0.95) * (1 - X) };
    const o = { nose: Math.exp(q[7]) } as CubicValues;
    for (const k of ['up', 'lo'] as const) for (const [n, val] of Object.entries(side)) o[`${k}${n}` as CubicKey] = val;
    return o;
  };
  const residual = (q: number[]) => { const c = new CubicShape(build(q)); return FIT_U.map((u, i) => c.z(u, s === 'up' ? 1 : -1) - target[i]); };
  const cost = (r: number[]) => r.reduce((a, b) => a + b * b, 0);
  let r = residual(p);
  let best = cost(r);
  let mu = 1e-3;
  for (let it = 0; it < 80; it++) {
    const J = Array.from({ length: free }, (_, k) => {
      const q = [...p];
      const h = 1e-6 * Math.max(1, Math.abs(p[k]));
      q[k] += h;
      const rq = residual(q);
      return rq.map((v, i) => (v - r[i]) / h);
    });
    const H = J.map((a) => J.map((b) => a.reduce((sum, v, i) => sum + v * b[i], 0)));
    const g = J.map((a) => -a.reduce((sum, v, i) => sum + v * r[i], 0));
    let moved = false;
    for (let tries = 0; tries < 8 && !moved; tries++) {
      const d = solveSymmetric(H.map((row, i) => row.map((v, j) => (i === j ? v * (1 + mu) + 1e-14 : v))), g);
      const q = p.map((v, k) => (k < free ? v + d[k] : v));
      const rq = residual(q);
      const c = cost(rq);
      if (Number.isFinite(c) && c < best) { moved = best - c > 1e-16; p = q; r = rq; best = c; mu = Math.max(1e-12, mu / 5); if (!moved) break; } else mu *= 6;
    }
    if (!moved) break;
  }
  const full = legalCubic(build(p));
  const v: Partial<CubicValues> = {};
  for (const k of CUBIC_KEYS) if (k.startsWith(s)) v[k] = full[k];
  return { v, nose: full.nose, error: Math.max(...r.map(Math.abs)) };
}

/** Cubic section closest to two given surfaces, sharing one nose radius. `error` is a chord fraction. */
export function fitCubic(up: (u: number) => number, lo: (u: number) => number, nose?: number): { values: CubicValues; error: number } {
  const r = nose ?? Math.sqrt(fitSide(up, 'up', null).nose * fitSide(lo, 'lo', null).nose);
  const a = fitSide(up, 'up', r);
  const b = fitSide(lo, 'lo', r);
  return { values: legalCubic({ ...a.v, ...b.v, nose: r } as CubicValues), error: Math.max(a.error, b.error) };
}

/** Refit one surface to a drawn stroke of (x,z) points in chord fractions, keeping the nose radius. */
export function fitStroke(v: CubicValues, s: Surface, stroke: readonly (readonly [number, number])[]): CubicValues | null {
  const pts = [...stroke].filter(([x]) => x > 0.01 && x < 0.99).sort((a, b) => a[0] - b[0]);
  if (pts.length < 6 || pts[pts.length - 1][0] - pts[0][0] < 0.45) return null;
  // Bin and join to the fixed end points, so hand jitter does not reach the fit.
  const bins = new Map<number, [number, number, number]>();
  for (const [x, z] of pts) { const k = Math.round(x * 28); const b = bins.get(k) ?? [0, 0, 0]; bins.set(k, [b[0] + x, b[1] + z, b[2] + 1]); }
  const q = [...bins.values()].map(([x, z, n]) => ({ x: x / n, z: z / n }));
  const knots = q.map((p, i) => {
    const a = q[Math.max(0, i - 1)];
    const b = q[Math.min(q.length - 1, i + 1)];
    return { y: p.x, v: p.z, m: b.x > a.x ? (b.z - a.z) / (b.x - a.x) : 0 };
  });
  const [first, last] = [q[0], q[q.length - 1]];
  const z = (x: number) => (x < first.x ? first.z * Math.sqrt(x / first.x) : x > last.x ? (last.z * (1 - x)) / (1 - last.x) : hermite(knots, x));
  return legalCubic({ ...v, ...fitSide(z, s, v.nose).v });
}
