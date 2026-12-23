/** Cubic Hermite interpolation over ordered knots. Clamped outside the knot range. */
export interface Knot { y: number; v: number; m: number }

export function hermite(knots: readonly Knot[], y: number): number {
  const n = knots.length;
  if (n === 0) return 0;
  if (n === 1 || y <= knots[0].y) return knots[0].v;
  if (y >= knots[n - 1].y) return knots[n - 1].v;
  let i = 0;
  while (y > knots[i + 1].y) i++;
  const a = knots[i];
  const b = knots[i + 1];
  if (a.v === b.v && a.m === 0 && b.m === 0) return a.v;
  const h = b.y - a.y;
  const s = (y - a.y) / h;
  const s2 = s * s;
  const s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * a.v + (s3 - 2 * s2 + s) * h * a.m
    + (-2 * s3 + 3 * s2) * b.v + (s3 - s2) * h * b.m;
}

export function hermiteSlope(knots: readonly Knot[], y: number): number {
  const n = knots.length;
  if (n < 2 || y < knots[0].y || y > knots[n - 1].y) return 0;
  let i = 0;
  while (i < n - 2 && y > knots[i + 1].y) i++;
  const a = knots[i];
  const b = knots[i + 1];
  const h = b.y - a.y;
  const s = (y - a.y) / h;
  return ((6 * s * s - 6 * s) * a.v + (-6 * s * s + 6 * s) * b.v) / h
    + (3 * s * s - 4 * s + 1) * a.m + (3 * s * s - 2 * s) * b.m;
}
