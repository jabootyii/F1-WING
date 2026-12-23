export interface Corner { x: number; z: number; r: number }
export interface OutlinePoint { x: number; z: number; nx: number; nz: number }

/**
 * Rounded polygon in the XR,Z plane, inset by `d` millimetres (negative grows it).
 * Corners run counter-clockwise with XR right and Z up. Every inset of the same outline has the
 * same point count and correspondence, so rings can be skinned directly.
 */
export function roundedOutline(corners: readonly Corner[], d: number, arcSegments = 10, edgeStep = 14): OutlinePoint[] {
  const n = corners.length;
  const dir = corners.map((c, i) => {
    const e = corners[(i + 1) % n];
    const l = Math.hypot(e.x - c.x, e.z - c.z);
    return { x: (e.x - c.x) / l, z: (e.z - c.z) / l, l };
  });
  const bend = corners.map((_, i) => {
    const d0 = dir[(i + n - 1) % n];
    const d1 = dir[i];
    const turn = Math.atan2(d0.x * d1.z - d0.z * d1.x, d0.x * d1.x + d0.z * d1.z);
    return { turn, s: turn >= 0 ? 1 : -1, half: Math.tan(Math.abs(turn) / 2) };
  });
  // Neighbouring arcs share an edge. Where they would overlap at this inset, both radii shrink to fit.
  const want = corners.map((c, i) => (bend[i].s > 0 ? Math.max(c.r - d, 0) : c.r + d));
  const fit = corners.map((_, i) => {
    const j = (i + 1) % n;
    const room = dir[i].l - d * (bend[i].s * bend[i].half + bend[j].s * bend[j].half);
    const need = want[i] * bend[i].half + want[j] * bend[j].half;
    return need > room ? Math.max(0, room / need) * 0.999 : 1;
  });
  const arcs = corners.map((c, i) => {
    const d0 = dir[(i + n - 1) % n];
    const { turn, s, half } = bend[i];
    // Inset corner: move along both inward normals.
    const k = (d * half) * s;
    const px = c.x - d0.z * d - d0.x * k;
    const pz = c.z + d0.x * d - d0.z * k;
    const r = want[i] * Math.min(fit[i], fit[(i + n - 1) % n]);
    const sx = px - d0.x * r * half;
    const sz = pz - d0.z * r * half;
    const cx = sx - d0.z * r * s;
    const cz = sz + d0.x * r * s;
    const pts: OutlinePoint[] = [];
    for (let j = 0; j <= arcSegments; j++) {
      const a = (turn * j) / arcSegments;
      const cs = Math.cos(a);
      const sn = Math.sin(a);
      // Outward normal is the tangent turned clockwise.
      const tx = d0.x * cs - d0.z * sn;
      const tz = d0.x * sn + d0.z * cs;
      const nx = tz;
      const nz = -tx;
      pts.push({ x: cx + nx * r * s, z: cz + nz * r * s, nx, nz });
    }
    return pts;
  });
  const out: OutlinePoint[] = [];
  for (let i = 0; i < n; i++) {
    out.push(...arcs[i]);
    const a = arcs[i][arcSegments];
    const b = arcs[(i + 1) % n][0];
    const steps = Math.max(1, Math.round(dir[i].l / edgeStep));
    for (let j = 1; j < steps; j++) {
      const s = j / steps;
      out.push({ x: a.x + (b.x - a.x) * s, z: a.z + (b.z - a.z) * s, nx: a.nx, nz: a.nz });
    }
  }
  return out;
}

export const outlineToContour = (pts: OutlinePoint[]): Float64Array => {
  const a = new Float64Array(pts.length * 2 + 2);
  pts.forEach((p, i) => { a[i * 2] = p.x; a[i * 2 + 1] = p.z; });
  a[pts.length * 2] = pts[0].x;
  a[pts.length * 2 + 1] = pts[0].z;
  return a;
};
