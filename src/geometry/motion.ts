import type { MotionSpec, PoseName } from '../model/document';
import { DEG } from '../core/units';

/**
 * Absolute pose evaluation. The moving group is always evaluated from its Corner coordinates,
 * so returning to Corner reproduces them bit for bit and nothing can drift.
 *
 * `angle` is measured in the plotted XR,Z plane: positive takes +XR toward +Z. That is the
 * negative of a right-handed rotation about +Y.
 */
export const poseAngle = (m: MotionSpec, pose: PoseName): number =>
  pose === 'corner' ? m.cornerAngle : m.straightAngle;

export function rotatePlanar(m: MotionSpec, angleDeg: number, x: number, z: number): [number, number] {
  if (angleDeg === 0) return [x, z];
  const cs = Math.cos(angleDeg * DEG);
  const sn = Math.sin(angleDeg * DEG);
  const dx = x - m.axisX;
  const dz = z - m.axisZ;
  return [m.axisX + dx * cs - dz * sn, m.axisZ + dx * sn + dz * cs];
}

export function rotateContour(m: MotionSpec, angleDeg: number, xz: Float64Array): Float64Array {
  if (angleDeg === 0) return xz;
  const out = new Float64Array(xz.length);
  for (let i = 0; i < xz.length; i += 2) {
    const [x, z] = rotatePlanar(m, angleDeg, xz[i], xz[i + 1]);
    out[i] = x;
    out[i + 1] = z;
  }
  return out;
}

/** Column-major 4×4 for a design-frame group (millimetres). */
export function poseMatrix(m: MotionSpec, angleDeg: number): number[] {
  if (angleDeg === 0) return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const cs = Math.cos(angleDeg * DEG);
  const sn = Math.sin(angleDeg * DEG);
  const tx = m.axisX - m.axisX * cs + m.axisZ * sn;
  const tz = m.axisZ - m.axisX * sn - m.axisZ * cs;
  return [cs, 0, sn, 0, 0, 1, 0, 0, -sn, 0, cs, 0, tx, 0, tz, 1];
}

/** Ease used by the animation. Display only; solves use the two static endpoints. */
export const easePose = (t: number): number => {
  const s = Math.min(1, Math.max(0, t));
  return s * s * s * (s * (6 * s - 15) + 10);
};
