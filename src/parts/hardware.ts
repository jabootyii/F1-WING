import { TILT_Z, type EndplatePart, type PivotPart, type PylonPart } from '../model/document';
import { DEG } from '../core/units';
import type { Vec3 } from '../core/frames';
import { MeshBuilder, normalize, type Loop, type MeshData } from '../geometry/mesh';
import { camberPoint, sectionPoint } from '../geometry/section';
import { outlineToContour, roundedOutline, type Corner } from '../geometry/outline';
import { addCrownedPlate, addFastener, addRevolve, addSlab } from './solids';
import type { EvaluatedBody, PartDefinition } from './registry';


const contour = (corners: readonly Corner[]) => () => outlineToContour(roundedOutline(corners, 0, 6, 20));
/** Lean a finished vertical plate about its hinge line. */
const leaned = (m: MeshData, tilt: number, side: -1 | 1): MeshData => {
  if (tilt === 0) return m;
  const k = side * Math.tan(tilt * DEG);
  for (let i = 0; i < m.positions.length; i += 3) {
    m.positions[i + 1] += k * (m.positions[i + 2] - TILT_Z);
    const n = normalize([m.normals[i], m.normals[i + 1], m.normals[i + 2] - k * m.normals[i + 1]]);
    m.normals.set(n, i);
  }
  return m;
};
const once = <T>(fn: () => T): (() => T) => {
  let v: T | undefined;
  return () => (v ??= fn());
};

export const solid = (
  base: Omit<EvaluatedBody, 'tessellate' | 'cut' | 'signature'>,
  build: () => MeshData,
  outline?: () => Float64Array,
): EvaluatedBody => {
  const mesh = once(build);
  return {
    ...base,
    tessellate: mesh,
    cut: (y) => (y >= base.span[0] && y <= base.span[1] ? { kind: 'hardware', bodyId: base.id, label: base.label, group: base.group, outline } : null),
    signature: () => mesh().positions,
  };
};

/* ------------------------------------------------------------------ endplate */

export const endplateDefinition: PartDefinition<EndplatePart> = {
  kind: 'endplate',
  evaluate(part, ctx) {
    const s = part.side;
    const yIn = s * part.innerY;
    const yOut = s * (part.innerY + part.thickness);
    const lean = Math.tan(part.tilt * DEG);
    const zs = part.outline.map((c) => c.z - TILT_Z);
    const reach = [lean * Math.min(...zs), lean * Math.max(...zs), 0];
    const ends = [s * (part.innerY + Math.min(...reach)), s * (part.innerY + part.thickness + Math.max(...reach))];
    const body = solid(
      { id: `${part.id}/plate`, partId: part.id, patch: `rw_endplate_${s < 0 ? 'l' : 'r'}`, label: part.name, group: 'fixed', span: [Math.min(...ends), Math.max(...ends)] },
      () => {
        const b = new MeshBuilder();
        addCrownedPlate(b, part.outline, { y: yIn, side: s, edge: part.edgeThickness, thickness: part.thickness, taper: part.taperWidth, near: 'carbon', far: 'carbon', rim: part.edge });
        return leaned(b.build(), part.tilt, s);
      },
      contour(part.outline),
    );
    const fasteners = solid(
      { id: `${part.id}/fasteners`, partId: part.id, patch: 'rw_accessory', label: `${part.name} fasteners`, group: 'fixed', span: [Math.min(yOut - s * 1.2, yOut + s), Math.max(yOut - s * 1.2, yOut + s)] },
      () => {
        const b = new MeshBuilder();
        for (const id of ctx.assembly.elementOrder) {
          const p = ctx.loft(id).paramsAt(yIn);
          for (const u of p.chord > 160 ? [0.2, 0.45, 0.7] : [0.28, 0.62]) {
            const [x, z] = camberPoint(p, u);
            addFastener(b, [x, yOut, z], [0, s, 0], p.chord > 160 ? 4.6 : 3.4);
          }
        }
        return leaned(b.build(), part.tilt, s);
      },
    );
    return [body, fasteners];
  },
};

/* -------------------------------------------------------------------- pylon */

const catmull = (p0: number, p1: number, p2: number, p3: number, t: number) =>
  0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3);

/** The neck ends below the skin so its cap is buried in the mainplane. */
const EMBED = 5;

export const pylonDefinition: PartDefinition<PylonPart> = {
  kind: 'pylon',
  evaluate(part, ctx) {
    const loft = ctx.loft(part.mount.elementId);
    const p = loft.paramsAt(part.y);
    const surface = (x: number, y: number): number => {
      const q = loft.paramsAt(y);
      const u = Math.min(1, Math.max(0, (x - q.x) / (q.chord * Math.cos((q.incidence * Math.PI) / 180))));
      return sectionPoint(q, u, 1)[1];
    };
    const [mx, mz] = sectionPoint(p, part.mount.chordFraction, 1);
    const last = part.path[part.path.length - 1];
    // The mount follows the evaluated surface. The correction fades to zero at the fixed base.
    const n = part.path.length;
    const path = part.path.map((q, i) => {
      const f = i / (n - 1);
      const w = f * f * (3 - 2 * f);
      return { ...q, x: q.x + (mx - last.x) * w, z: q.z + (mz - EMBED - last.z) * w };
    });
    const maxT = Math.max(...path.map((q) => q.t));
    const sweep = solid(
      { id: `${part.id}/neck`, partId: part.id, patch: 'rw_pylon', label: part.name, group: 'fixed', span: [part.y - maxT / 2, part.y + maxT / 2] },
      () => {
        const b = new MeshBuilder();
        const loops: Loop[] = [];
        const per = 10;
        // Quadratic extrapolation past both ends keeps the end tangents on the curve.
        const beyond = (p: (typeof path)[0], q: (typeof path)[0], r: (typeof path)[0]) =>
          ({ x: r.x - 3 * q.x + 3 * p.x, z: r.z - 3 * q.z + 3 * p.z, w: p.w, t: p.t });
        const at = (i: number) => (i < 0 ? beyond(path[0], path[1], path[2]) : i >= n ? beyond(path[n - 1], path[n - 2], path[n - 3]) : path[i]);
        for (let i = 0; i < n - 1; i++)
          for (let k = 0; k < per + (i === n - 2 ? 1 : 0); k++) {
            const t = k / per;
            const mix = (key: 'x' | 'z' | 'w' | 't', tt: number) => catmull(at(i - 1)[key], at(i)[key], at(i + 1)[key], at(i + 2)[key], tt);
            const x = mix('x', t);
            const z = mix('z', t);
            const e = 1e-3;
            const dx = mix('x', t + e) - mix('x', t - e);
            const dz = mix('z', t + e) - mix('z', t - e);
            const l = Math.hypot(dx, dz) || 1;
            const nx = -dz / l;
            const nz = dx / l;
            const w = mix('w', t) / 2;
            const th = mix('t', t) / 2;
            const loop: Loop = { p: [], n: [] };
            const m = 40;
            for (let j = 0; j < m; j++) {
              const a = (2 * Math.PI * j) / m;
              const c = Math.cos(a);
              const s = Math.sin(a);
              // Flat-sided blade: (ξ/w)⁴ + (y/th)² = 1.
              const h = Math.sign(s) * Math.sqrt(Math.max(0, 1 - c ** 4));
              loop.p.push([x + nx * w * c, part.y + th * h, z + nz * w * c]);
              const g = (2 * c ** 3) / w;
              loop.n.push(normalize([nx * g, h / th, nz * g]));
            }
            loops.push(loop);
          }
        b.begin('graphite');
        const first = loops[0];
        const end = loops[loops.length - 1];
        const dir = (a: Loop, c: Loop): Vec3 => normalize([c.p[0][0] + c.p[20][0] - a.p[0][0] - a.p[20][0], 0, c.p[0][2] + c.p[20][2] - a.p[0][2] - a.p[20][2]]);
        const d0 = dir(first, loops[1]);
        const d1 = dir(loops[loops.length - 2], end);
        const planar = (d: Vec3) => (q: Vec3): [number, number] => [q[0] * -d[2] + q[2] * d[0], q[1]];
        b.skin(loops, true);
        b.fill(first.p, [-d0[0], 0, -d0[2]], planar(d0));
        b.fill(end.p, d1, planar(d1));
        return b.build();
      },
      () => {
        // Blade silhouette: the centreline offset by half its depth on both sides.
        const a: number[] = [];
        const c: number[] = [];
        for (let i = 0; i < n - 1; i++) for (let k = 0; k < 5 + (i === n - 2 ? 1 : 0); k++) {
          const t = k / 5;
          const q = [path[Math.max(0, i - 1)], path[i], path[i + 1], path[Math.min(n - 1, i + 2)]];
          const v = (key: 'x' | 'z' | 'w', tt: number) => catmull(q[0][key], q[1][key], q[2][key], q[3][key], tt);
          const dx = v('x', t + 0.01) - v('x', t - 0.01);
          const dz = v('z', t + 0.01) - v('z', t - 0.01);
          const l = Math.hypot(dx, dz) || 1;
          const w = v('w', t) / 2;
          a.push(v('x', t) - (dz / l) * w, v('z', t) + (dx / l) * w);
          c.unshift(v('x', t) + (dz / l) * w, v('z', t) - (dx / l) * w);
        }
        return Float64Array.from([...a, ...c, a[0], a[1]]);
      },
    );
    const pad = solid(
      { id: `${part.id}/mount`, partId: part.id, patch: 'rw_pylon', label: `${part.name} mount`, group: 'fixed', span: [part.y - 13, part.y + 13] },
      () => {
        const b = new MeshBuilder();
        const A = 54;
        const B = 12.5;
        const H = 3.2;
        const m = 56;
        const height = (r: number) => H * Math.sqrt(Math.max(0, 1 - r ** 6));
        const point = (r: number, a: number, lift: number): Vec3 => {
          const x = mx + A * r * Math.cos(a);
          const y = part.y + B * r * Math.sin(a);
          return [x, y, surface(x, y) + lift];
        };
        const radii = [1, 0.992, 0.97, 0.93, 0.86, 0.72, 0.5, 0.25];
        const loops: Loop[] = radii.map((r) => {
          const loop: Loop = { p: [], n: [] };
          for (let j = 0; j < m; j++) {
            const a = (2 * Math.PI * j) / m;
            const p0 = point(r, a, height(r));
            const tilt = Math.min(1, r ** 14 * 1.4);
            loop.p.push(p0);
            loop.n.push(normalize([Math.cos(a) * tilt * (B / A), Math.sin(a) * tilt, 1.02 - tilt]));
          }
          return loop;
        });
        const floor: Loop = { p: loops[0].p.map(([x, y, z]): Vec3 => [x, y, z - 2]), n: loops[0].n };
        b.begin('titanium');
        b.fill(floor.p, [0, 0, -1], (q) => [q[0], q[1]]);
        b.skin([floor, ...loops], false);
        b.fill(loops[loops.length - 1].p, [0, 0, 1], (q) => [q[0], q[1]]);
        for (const dx of [-43, 43]) addFastener(b, [mx + dx, part.y, surface(mx + dx, part.y) + H * 0.93], [0, 0, 1], 4);
        return b.build();
      },
      () => {
        const xs = Array.from({ length: 9 }, (_, i) => mx - 54 + (108 * i) / 8);
        const top = [...xs].reverse().flatMap((x) => [x, surface(x, part.y) + 4]);
        const low = xs.flatMap((x) => [x, surface(x, part.y) - 2]);
        return Float64Array.from([...low, ...top, low[0], low[1]]);
      },
    );
    const foot = path[0];
    const corners: Corner[] = [
      { x: foot.x - 58, z: foot.z - 13, r: 2.5 }, { x: foot.x + 58, z: foot.z - 13, r: 2.5 },
      { x: foot.x + 48, z: foot.z + 9, r: 9 }, { x: foot.x - 48, z: foot.z + 9, r: 9 },
    ];
    const base = solid(
      { id: `${part.id}/base`, partId: part.id, patch: 'rw_pylon', label: `${part.name} base`, group: 'fixed', span: [part.y - 17, part.y + 17] },
      () => {
        const b = new MeshBuilder();
        addSlab(b, corners, part.y, 34, 2, 'titanium');
        return b.build();
      },
      contour(corners),
    );
    return [sweep, pad, base];
  },
};

/* ------------------------------------------------------- hinge rib and pivot */

/**
 * Counter-clockwise outline of equal circles joined by their outer tangents. Only the convex hull of
 * the centres matters, so links and an axis in any arrangement give a valid plate.
 */
export function hullOutline(points: readonly [number, number][], g: number): Corner[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: [number, number][]) => {
    const h: [number, number][] = [];
    for (const p of list) { while (h.length > 1 && cross(h[h.length - 2], h[h.length - 1], p) <= 1e-9) h.pop(); h.push(p); }
    h.pop();
    return h;
  };
  const hull = [...half(sorted), ...half([...sorted].reverse())];
  const n = hull.length;
  if (n < 3) {
    // Two centres, or several in one line: a straight bar with rounded ends.
    const a = sorted[0];
    const b = sorted[sorted.length - 1];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const t = l > 1 ? [(b[0] - a[0]) / l, (b[1] - a[1]) / l] : [1, 0];
    const at = (p: [number, number], s: number, q: number): Corner => ({ x: p[0] + (t[0] * s - t[1] * q) * g, z: p[1] + (t[1] * s + t[0] * q) * g, r: g * 0.98 });
    return [at(a, -1, -1), at(b, 1, -1), at(b, 1, 1), at(a, -1, 1)];
  }
  return hull.map((p, i) => {
    const q0 = hull[(i + n - 1) % n];
    const q1 = hull[(i + 1) % n];
    const a = normalize([p[0] - q0[0], p[1] - q0[1], 0]);
    const c = normalize([q1[0] - p[0], q1[1] - p[1], 0]);
    const turn = Math.atan2(a[0] * c[1] - a[1] * c[0], a[0] * c[0] + a[1] * c[1]);
    // A sharp corner would shoot far past its circle, so the mitre is capped.
    const k = Math.min(2.2, Math.tan(turn / 2));
    return { x: p[0] + (a[1] + a[0] * k) * g, z: p[1] + (-a[0] + a[1] * k) * g, r: g };
  });
}

export const pivotDefinition: PartDefinition<PivotPart> = {
  kind: 'pivot',
  evaluate(part, ctx) {
    const { motion } = ctx;
    const s = part.side;
    const trim = ctx.trimAbsY(s);
    const yRib = s * (Math.min(motion.movableToAbsY, trim) - part.ribThickness / 2 - 0.4);
    const pts = part.links.map((l) => camberPoint(ctx.loft(l.elementId).paramsAt(yRib), l.chordFraction));
    const outline = hullOutline([...pts, [motion.axisX, motion.axisZ]], part.ribMargin);
    const rib = solid(
      { id: `${part.id}/rib`, partId: part.id, patch: 'rw_accessory', label: `${part.name} rib`, group: 'moving', span: [Math.min(yRib - part.ribThickness / 2, yRib + part.ribThickness / 2), Math.max(yRib - part.ribThickness / 2, yRib + part.ribThickness / 2)] },
      () => {
        const b = new MeshBuilder();
        addSlab(b, outline, yRib, part.ribThickness, 0.7, 'titanium');
        return b.build();
      },
      contour(outline),
    );
    const from = Math.min(motion.fixedFromAbsY, trim - 2);
    const y0 = s * from;
    const reach = trim - from;
    const boss = solid(
      { id: `${part.id}/boss`, partId: part.id, patch: 'rw_accessory', label: `${part.name} boss`, group: 'fixed', span: [Math.min(y0, s * trim), Math.max(y0, s * trim)] },
      () => {
        const b = new MeshBuilder();
        addRevolve(b, [motion.axisX, s * trim, motion.axisZ], [0, -s, 0], [[11, 0], [11, 2.2], [9.6, 3.6], [6.4, 6], [6.4, reach - 1], [5.6, reach]], 'titanium', 36);
        return b.build();
      },
    );
    return [rib, boss];
  },
};
