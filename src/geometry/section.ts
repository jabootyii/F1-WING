import { DEG } from '../core/units';
import { measureCubic, measureSurfaces, type CubicShape, type SectionMeasure } from './cubic';

/**
 * Closed sharp-trailing-edge section. Two families share every function below: the equations
 * documented in the seed, implemented as typed functions, and drawn cubic curves (`cubic.ts`).
 * The strings in the seed file are never evaluated.
 */
export interface SectionParams {
  /** Leading-edge origin, including span rise and offsets. */
  x: number;
  z: number;
  chord: number;
  /** m, chord fraction. Positive m bows the section downwards (inverted wing). */
  camber: number;
  /** t, chord fraction. */
  thickness: number;
  /** Degrees. Positive raises the trailing edge. */
  incidence: number;
  /** Drawn section. When present it alone defines the surface, and `camber` and `thickness` are unused. */
  cubic?: CubicShape;
}

export type Side = 1 | -1;

const TE_SLOPE = 0.2969 / 2 - 0.126 - 0.7032 + 0.8529 - 0.4144;

export const camberOffset = (u: number, c: number, m: number): number => -4 * m * c * u * (1 - u);

export const halfThickness = (u: number, c: number, t: number): number =>
  5 * t * c * (0.2969 * Math.sqrt(u) - 0.126 * u - 0.3516 * u * u + 0.2843 * u ** 3 - 0.1036 * u ** 4);

export const cosineSample = (i: number, n: number): number => (1 - Math.cos((Math.PI * i) / n)) / 2;

/** Local (a,b) → plotted (XR,Z). Degrees are converted exactly once, here. */
export function placeLocal(p: SectionParams, a: number, b: number): [number, number] {
  const th = p.incidence * DEG;
  const cs = Math.cos(th);
  const sn = Math.sin(th);
  return [p.x + a * cs - b * sn, p.z + a * sn + b * cs];
}

export function sectionPoint(p: SectionParams, u: number, side: Side): [number, number] {
  if (p.cubic) return placeLocal(p, p.chord * u, p.chord * p.cubic.z(u, side));
  return placeLocal(p, p.chord * u, camberOffset(u, p.chord, p.camber) + side * halfThickness(u, p.chord, p.thickness));
}

export const trailingEdge = (p: SectionParams): [number, number] => placeLocal(p, p.chord, 0);

/** Point on the camber line, optionally offset normal to the chord by `lift` millimetres. */
export const camberPoint = (p: SectionParams, u: number, lift = 0): [number, number] =>
  placeLocal(p, p.chord * u, (p.cubic ? p.chord * p.cubic.camber(u) : camberOffset(u, p.chord, p.camber)) + lift);

/** Surface height above the chord line, chord fraction. */
export const surfaceHeight = (p: SectionParams, u: number, side: Side): number =>
  (p.cubic ? p.cubic.z(u, side) : (camberOffset(u, 1, p.camber) + side * halfThickness(u, 1, p.thickness)));

/** Thickness, camber, nose radius and trailing-edge angle as they come out of the evaluated curves. */
export function measureSection(p: SectionParams): SectionMeasure {
  if (p.cubic) return measureCubic(p.cubic.values);
  return {
    ...measureSurfaces((u) => surfaceHeight(p, u, 1), (u) => surfaceHeight(p, u, -1)),
    noseRadius: (5 * p.thickness * 0.2969) ** 2 / 2,
    teAngle: (2 * Math.atan(-5 * p.thickness * TE_SLOPE)) / DEG,
  };
}

/**
 * Derivative of the local coordinates with respect to θ, where u = (1 − cos θ)/2.
 * Smooth through the nose. At the trailing edge the u-derivative is returned instead,
 * which has the same direction and does not vanish.
 */
export function localTangent(p: SectionParams, u: number, side: Side): [number, number] {
  const { chord: c, camber: m, thickness: t } = p;
  if (p.cubic) { const [dx, dz] = p.cubic.tangent(u, side); return [c * dx, c * dz]; }
  if (u > 1 - 1e-12) return [c, 4 * m * c + side * 5 * t * c * TE_SLOPE];
  const sinHalf = Math.sqrt(u);
  const cosHalf = Math.sqrt(1 - u);
  const du = sinHalf * cosHalf; // sin θ / 2
  const dHalf = 5 * t * c * (0.2969 * cosHalf / 2 + (-0.126 - 0.7032 * u + 0.8529 * u * u - 0.4144 * u ** 3) * du);
  return [c * du, -4 * m * c * (1 - 2 * u) * du + side * dHalf];
}

/**
 * Closed contour, counter-clockwise in a plot with XR to the right and Z up:
 * trailing edge → upper surface → nose → lower surface → trailing edge.
 * Returns interleaved XR,Z for 2N+1 nodes; the last node repeats the first exactly.
 */
export function sectionContour(p: SectionParams, nPerSide: number): Float64Array {
  const out = new Float64Array((2 * nPerSide + 1) * 2);
  let o = 0;
  for (let i = nPerSide; i >= 0; i--) {
    const [x, z] = sectionPoint(p, cosineSample(i, nPerSide), 1);
    out[o++] = x; out[o++] = z;
  }
  for (let i = 1; i < nPerSide; i++) {
    const [x, z] = sectionPoint(p, cosineSample(i, nPerSide), -1);
    out[o++] = x; out[o++] = z;
  }
  out[o++] = out[0];
  out[o] = out[1];
  return out;
}
