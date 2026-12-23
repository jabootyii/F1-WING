import { mmToM, mToMm } from './units';

/**
 * Design frame (right handed): +X aft from the rear axle (XR), +Y driver's right, +Z up.
 * Positive incident flow travels along +X at zero yaw. Downforce is reported as −Fz.
 *
 * Two adapters leave this frame. Nothing else in the code base may re-map axes.
 */
export type Vec3 = [number, number, number];

/** Graphics adapter: millimetres in the design frame → metres in a Y-up right-handed scene. */
export const designToScene = (p: Readonly<Vec3>): Vec3 => [p[0] / 1000, p[2] / 1000, -p[1] / 1000];
export const sceneToDesign = (p: Readonly<Vec3>): Vec3 => [p[0] * 1000, -p[2] * 1000, p[1] * 1000];

/** Column-major 4×4 equivalent of `designToScene`, for use on a scene root. det(R) = +1. */
export const DESIGN_TO_SCENE_MATRIX: readonly number[] = [
  0.001, 0, 0, 0,
  0, 0, -0.001, 0,
  0, 0.001, 0, 0,
  0, 0, 0, 1,
];

/** SI export adapter: same axes, metres. Used by every solver and by future CFD export. */
export const designToSI = (p: Readonly<Vec3>): Vec3 => [mmToM(p[0]), mmToM(p[1]), mmToM(p[2])];
export const siToDesign = (p: Readonly<Vec3>): Vec3 => [mToMm(p[0]), mToMm(p[1]), mToMm(p[2])];
