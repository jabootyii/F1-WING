import type { Vec3 } from '../core/frames';
import { MeshBuilder, normalize, type Finish, type Loop } from '../geometry/mesh';
import { roundedOutline, type Corner } from '../geometry/outline';

const ringLoop = (corners: readonly Corner[], inset: number, y: number, inPlane: number, ny: number, arc: number, step: number): Loop => {
  const pts = roundedOutline(corners, inset, arc, step);
  return {
    p: pts.map((q): Vec3 => [q.x, y, q.z]),
    n: pts.map((q) => normalize([q.nx * inPlane, ny, q.nz * inPlane])),
  };
};

/** Plate with a planar near face, a rounded rim and a far face that crowns up from thin to thick. */
export function addCrownedPlate(
  b: MeshBuilder,
  corners: readonly Corner[],
  opt: { y: number; side: -1 | 1; edge: number; thickness: number; taper: number; near: Finish; far: Finish; rim?: 'round' | 'chamfer' | 'square'; arc?: number; step?: number },
): void {
  const { y, side, edge, thickness, taper } = opt;
  const arc = opt.arc ?? 12;
  const step = opt.step ?? 12;
  const r = edge / 2;
  const loops: Loop[] = [];
  const round = opt.rim ?? 'round';
  if (round === 'round') {
    const rim = 6;
    for (let i = 0; i <= rim; i++) {
      const a = (Math.PI * i) / rim - Math.PI / 2;
      loops.push(ringLoop(corners, r - r * Math.cos(a), y + side * (r + r * Math.sin(a)), Math.cos(a), side * Math.sin(a), arc, step));
    }
  } else {
    // A square edge keeps a 0.2 mm break. A chamfer takes the outer half of the edge at 45 degrees.
    const c = round === 'square' ? Math.min(0.2, r / 2) : r;
    loops.push(ringLoop(corners, 0, y, 1, -side, arc, step), ringLoop(corners, 0, y + side * (edge - c), 1, 0, arc, step), ringLoop(corners, 0, y + side * (edge - c), 1, side, arc, step), ringLoop(corners, c, y + side * edge, 1, side, arc, step));
  }
  const crown = 12;
  if (thickness > edge) {
    const gain = thickness - edge;
    for (let i = 0; i <= crown; i++) {
      const s = i / crown;
      const e = s * s * (3 - 2 * s);
      const slope = (gain * 6 * s * (1 - s)) / taper;
      loops.push(ringLoop(corners, Math.max(r, round === 'square' ? 0.2 : r) + taper * s, y + side * (edge + gain * e), slope, side, arc, step));
    }
  }
  b.begin(opt.near);
  b.fill(loops[0].p, [0, -side, 0], (p) => [p[0], p[2]]);
  b.begin(opt.far);
  b.skin(loops, side === 1);
  b.fill(loops[loops.length - 1].p, [0, side, 0], (p) => [p[0], p[2]]);
}

/** Symmetric slab with softly broken edges, centred on `y`. */
export function addSlab(b: MeshBuilder, corners: readonly Corner[], y: number, thickness: number, bevel: number, finish: Finish): void {
  const h = thickness / 2;
  const loops: Loop[] = [];
  const steps = 4;
  for (let i = 0; i <= steps; i++) {
    const a = (Math.PI / 2) * (i / steps);
    loops.push(ringLoop(corners, bevel * (1 - Math.sin(a)), y - h + bevel * (1 - Math.cos(a)), Math.sin(a), -Math.cos(a), 10, 14));
  }
  for (let i = 0; i <= steps; i++) {
    const a = (Math.PI / 2) * (i / steps);
    loops.push(ringLoop(corners, bevel * (1 - Math.cos(a)), y + h - bevel * (1 - Math.sin(a)), Math.cos(a), Math.sin(a), 10, 14));
  }
  b.begin(finish);
  b.fill(loops[0].p, [0, -1, 0], (p) => [p[0], p[2]]);
  b.skin(loops, true);
  b.fill(loops[loops.length - 1].p, [0, 1, 0], (p) => [p[0], p[2]]);
}

/** Solid of revolution. `profile` is [radius, height] from the base to the axis along `axis`. */
export function addRevolve(b: MeshBuilder, centre: Vec3, axis: Vec3, profile: [number, number][], finish: Finish, segments = 28): void {
  const w = normalize(axis);
  const ref: Vec3 = Math.abs(w[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1];
  const e1 = normalize([ref[1] * w[2] - ref[2] * w[1], ref[2] * w[0] - ref[0] * w[2], ref[0] * w[1] - ref[1] * w[0]]);
  const e2: Vec3 = [w[1] * e1[2] - w[2] * e1[1], w[2] * e1[0] - w[0] * e1[2], w[0] * e1[1] - w[1] * e1[0]];
  const loop = ([r, h]: [number, number], nr: number, nh: number): Loop => {
    const p: Vec3[] = [];
    const n: Vec3[] = [];
    for (let j = 0; j < segments; j++) {
      const a = (2 * Math.PI * j) / segments;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const d: Vec3 = [e1[0] * c + e2[0] * s, e1[1] * c + e2[1] * s, e1[2] * c + e2[2] * s];
      p.push([centre[0] + d[0] * r + w[0] * h, centre[1] + d[1] * r + w[1] * h, centre[2] + d[2] * r + w[2] * h]);
      n.push(normalize([d[0] * nr + w[0] * nh, d[1] * nr + w[1] * nh, d[2] * nr + w[2] * nh]));
    }
    return { p, n };
  };
  const planar = (q: Vec3): [number, number] => {
    const v: Vec3 = [q[0] - centre[0], q[1] - centre[1], q[2] - centre[2]];
    return [v[0] * e1[0] + v[1] * e1[1] + v[2] * e1[2], v[0] * e2[0] + v[1] * e2[1] + v[2] * e2[2]];
  };
  b.begin(finish);
  const neg: Vec3 = [-w[0], -w[1], -w[2]];
  b.fill(loop(profile[0], 0, -1).p, neg, planar);
  for (let i = 0; i + 1 < profile.length; i++) {
    const dr = profile[i + 1][0] - profile[i][0];
    const dh = profile[i + 1][1] - profile[i][1];
    b.skin([loop(profile[i], dh, -dr), loop(profile[i + 1], dh, -dr)], false);
  }
  b.fill(loop(profile[profile.length - 1], 0, 1).p, w, planar);
}

/** Flush cap-screw head seen on outer faces: a chamfered disc with a socket recess. */
export function addFastener(b: MeshBuilder, centre: Vec3, axis: Vec3, r: number): void {
  addRevolve(b, centre, axis, [[r, -1.2], [r, 0.45], [r * 0.9, 0.8], [r * 0.5, 0.8], [r * 0.44, -0.9]], 'titanium', 24);
}
