/** Planar helpers on interleaved coordinate arrays. */

export function pointSegmentDistance(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const l2 = dx * dx + dz * dz;
  const s = l2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
  return Math.hypot(px - ax - s * dx, pz - az - s * dz);
}

/** Smallest vertex-to-vertex distance: the "point-sample estimate" used by the seed regression. */
export function pointSetGap(a: Float64Array, b: Float64Array): { gap: number; ia: number; ib: number } {
  let best = Infinity;
  let ia = 0;
  let ib = 0;
  for (let i = 0; i < a.length; i += 2) {
    for (let j = 0; j < b.length; j += 2) {
      const dx = a[i] - b[j];
      const dz = a[i + 1] - b[j + 1];
      const d = dx * dx + dz * dz;
      if (d < best) { best = d; ia = i / 2; ib = j / 2; }
    }
  }
  return { gap: Math.sqrt(best), ia, ib };
}

/** Smallest distance between two closed polylines, vertices against segments in both directions. */
export function polylineGap(a: Float64Array, b: Float64Array): { gap: number; from: [number, number]; to: [number, number] } {
  let best = Infinity;
  let from: [number, number] = [0, 0];
  let to: [number, number] = [0, 0];
  const scan = (p: Float64Array, q: Float64Array, flip: boolean) => {
    for (let i = 0; i < p.length; i += 2) {
      const px = p[i];
      const pz = p[i + 1];
      for (let j = 0; j + 3 < q.length; j += 2) {
        const dx = q[j + 2] - q[j];
        const dz = q[j + 3] - q[j + 1];
        const l2 = dx * dx + dz * dz;
        const s = l2 > 0 ? Math.min(1, Math.max(0, ((px - q[j]) * dx + (pz - q[j + 1]) * dz) / l2)) : 0;
        const cx = q[j] + s * dx;
        const cz = q[j + 1] + s * dz;
        const d = (px - cx) ** 2 + (pz - cz) ** 2;
        if (d < best) {
          best = d;
          from = flip ? [cx, cz] : [px, pz];
          to = flip ? [px, pz] : [cx, cz];
        }
      }
    }
  };
  scan(a, b, false);
  scan(b, a, true);
  return { gap: Math.sqrt(best), from, to };
}

/** Even-odd test. Points exactly on the boundary may fall either way. */
export function insidePolygon(poly: Float64Array, x: number, z: number): boolean {
  let inside = false;
  const n = poly.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) {
    const zi = poly[i + 1];
    const zj = poly[j + 1];
    if (zi > z !== zj > z && x < ((poly[j] - poly[i]) * (z - zi)) / (zj - zi) + poly[i]) inside = !inside;
  }
  return inside;
}

export function signedArea(poly: Float64Array): number {
  let a = 0;
  for (let i = 0; i + 3 < poly.length; i += 2) a += poly[i] * poly[i + 3] - poly[i + 2] * poly[i + 1];
  return a / 2;
}

const orient = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number) =>
  (bx - ax) * (cz - az) - (bz - az) * (cx - ax);

function segmentsCross(p: Float64Array, i: number, q: Float64Array, j: number): boolean {
  const a = orient(q[j], q[j + 1], q[j + 2], q[j + 3], p[i], p[i + 1]);
  const b = orient(q[j], q[j + 1], q[j + 2], q[j + 3], p[i + 2], p[i + 3]);
  const c = orient(p[i], p[i + 1], p[i + 2], p[i + 3], q[j], q[j + 1]);
  const d = orient(p[i], p[i + 1], p[i + 2], p[i + 3], q[j + 2], q[j + 3]);
  return a * b < 0 && c * d < 0;
}

export function polylinesIntersect(a: Float64Array, b: Float64Array): boolean {
  for (let i = 0; i + 3 < a.length; i += 2)
    for (let j = 0; j + 3 < b.length; j += 2)
      if (segmentsCross(a, i, b, j)) return true;
  return insidePolygon(b, a[0], a[1]) || insidePolygon(a, b[0], b[1]);
}

export function selfIntersects(a: Float64Array): boolean {
  const last = a.length - 4;
  for (let i = 0; i + 3 < a.length; i += 2)
    for (let j = i + 4; j + 3 < a.length; j += 2) {
      if (i === 0 && j === last) continue; // the shared trailing-edge vertex
      if (segmentsCross(a, i, a, j)) return true;
    }
  return false;
}
