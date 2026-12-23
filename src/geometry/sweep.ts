import type { DesignDocument, MotionSpec } from '../model/document';
import { hasMotion, isWingElement, wingStations } from '../model/document';
import { DEG } from '../core/units';
import { cutBodies, evaluateAssembly, type EvaluatedAssembly } from './evaluate';
import { rotateContour } from './motion';
import { insidePolygon, polylineGap, polylinesIntersect } from './planar';

/**
 * Swept-volume check of the moving group. The hinge axis is transverse, so every point stays in its
 * own Y plane during the motion and the volume problem separates into independent plane problems.
 * In each plane the check advances by the angle that the present clearance makes safe: a point at
 * radius R cannot cover a gap g in less than g/R radians. Nothing between two angles is skipped.
 * Planes are sampled, contours are polylines, and both counts are reported.
 */
interface Shape { partId: string; label: string; xz: Float64Array }
interface Plane { y: number; moving: Shape[]; fixed: Shape[]; radius: number }

export interface Collision {
  /** Pose angle of first contact and its share of the travel. */
  angle: number; fraction: number; y: number;
  moving: { partId: string; label: string }; fixed: { partId: string; label: string };
  at: [number, number];
}
export interface Clearance { gap: number; angle: number; y: number; moving: string; fixed: string; from: [number, number]; to: [number, number] }
export interface SweepReport {
  collision: Collision | null;
  /** Smallest clearance over the travel that was possible. */
  tightest: Clearance | null;
  planes: number;
  steps: number;
  /** Fixed parts against which the moving group was tested. */
  against: string[];
}

const CONTACT = 0.05;

export function sweepPlanes(ev: EvaluatedAssembly): number[] {
  const { assembly: a } = ev;
  const edge = Math.min(a.motion.movableToAbsY, ev.ctx.trimAbsY(-1), ev.ctx.trimAbsY(1)) - 0.5;
  const ys = new Set<number>([0, edge, -edge]);
  for (const y of wingStations(a)) if (Math.abs(y) < edge) ys.add(y);
  for (let k = 1; k < 6; k++) { ys.add((edge * k) / 6); ys.add((-edge * k) / 6); }
  // Planes through hardware: mounts and the hinge ribs.
  for (const b of ev.bodies) if (b.span[0] !== b.span[1] && Math.abs(b.span[1] - b.span[0]) < 60) { const m = (b.span[0] + b.span[1]) / 2; if (Math.abs(m) <= edge + 1) ys.add(m); }
  const list = [...ys].sort((p, q) => p - q);
  return a.linked ? list.filter((y) => y >= 0) : list;
}

function plane(ev: EvaluatedAssembly, y: number, n: number): Plane | null {
  const { lifting, hardware } = cutBodies(ev, y);
  const { axisX, axisZ } = ev.assembly.motion;
  const moving: Shape[] = [];
  const fixed: Shape[] = [];
  const name = (id: string) => ev.assembly.parts.find((p) => p.id === id)?.name ?? id;
  const put = (group: string, s: Shape) => (group === 'moving' ? moving : fixed).push(s);
  for (const c of lifting) put(c.group, { partId: c.elementId, label: name(c.elementId), xz: c.contour(n) });
  for (const c of hardware) if (c.outline) put(c.group, { partId: c.bodyId.split('/')[0], label: c.label, xz: c.outline() });
  if (!moving.length || !fixed.length) return null;
  let radius = 0;
  for (const m of moving) for (let i = 0; i < m.xz.length; i += 2) radius = Math.max(radius, Math.hypot(m.xz[i] - axisX, m.xz[i + 1] - axisZ));
  return { y, moving, fixed, radius };
}

const box = (xz: Float64Array) => {
  let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i < xz.length; i += 2) { x0 = Math.min(x0, xz[i]); x1 = Math.max(x1, xz[i]); z0 = Math.min(z0, xz[i + 1]); z1 = Math.max(z1, xz[i + 1]); }
  return [x0, x1, z0, z1] as const;
};
const boxGap = (a: readonly number[], b: readonly number[]) => Math.hypot(Math.max(0, a[0] - b[1], b[0] - a[1]), Math.max(0, a[2] - b[3], b[2] - a[3]));

export function sweep(ev: EvaluatedAssembly, opt: { planes?: number[]; n?: number; to?: number } = {}): SweepReport {
  const m = ev.assembly.motion;
  const n = opt.n ?? 48;
  const planes = (opt.planes ?? sweepPlanes(ev)).map((y) => plane(ev, y, n)).filter((p): p is Plane => p !== null);
  const from = m.cornerAngle;
  const to = opt.to ?? m.straightAngle;
  const dir = Math.sign(to - from) || 1;
  const travel = Math.abs(to - from);
  let collision: Collision | null = null;
  let tightest: Clearance | null = null;
  let steps = 0;
  const against = new Set<string>();
  for (const p of planes) {
    for (const f of p.fixed) against.add(f.label);
    const fixedBoxes = p.fixed.map((f) => box(f.xz));
    let done = 0;
    // A collision already found in another plane bounds the travel worth testing here.
    const limit = () => (collision ? collision.fraction * travel : travel);
    while (done <= limit()) {
      const angle = from + dir * done;
      steps++;
      let least = Infinity;
      for (const mv of p.moving) {
        const xz = rotateContour(m, angle, mv.xz);
        const b = box(xz);
        for (let k = 0; k < p.fixed.length; k++) {
          const fx = p.fixed[k];
          const far = boxGap(b, fixedBoxes[k]);
          if (far > Math.min(least, tightest?.gap ?? Infinity) && far > 25) { least = Math.min(least, far); continue; }
          const g = polylineGap(xz, fx.xz);
          const hit = g.gap < CONTACT || polylinesIntersect(xz, fx.xz);
          if (hit) {
            collision = {
              angle, fraction: travel > 0 ? done / travel : 0, y: p.y, moving: { partId: mv.partId, label: mv.label }, fixed: { partId: fx.partId, label: fx.label },
              at: insidePolygon(fx.xz, xz[0], xz[1]) ? [xz[0], xz[1]] : g.to,
            };
            least = 0;
            break;
          }
          if (!tightest || g.gap < tightest.gap) tightest = { gap: g.gap, angle, y: p.y, moving: mv.label, fixed: fx.label, from: g.from, to: g.to };
          least = Math.min(least, g.gap);
        }
        if (least === 0) break;
      }
      if (least === 0) break;
      if (done >= limit()) break;
      const safe = (least / p.radius) / DEG;
      done = Math.min(limit(), done + Math.min(3, Math.max(0.03, safe * 0.98)));
    }
  }
  return { collision, tightest, planes: planes.length, steps, against: [...against] };
}

/** The part of the travel, from Corner, that keeps at least `margin` to every fixed part. */
export function clearTravel(ev: EvaluatedAssembly, margin = 4): number | null {
  const m = ev.assembly.motion;
  const report = sweep(ev);
  if (!report.collision) return m.straightAngle;
  let lo = m.cornerAngle;
  let hi = report.collision.angle;
  if (Math.abs(hi - lo) < 0.5) return null;
  const planes = sweepPlanes(ev);
  const good = (a: number) => { const r = sweep(ev, { planes, n: 32, to: a }); return !r.collision && (r.tightest?.gap ?? Infinity) >= margin; };
  for (let i = 0; i < 9; i++) { const mid = (lo + hi) / 2; if (good(mid)) lo = mid; else hi = mid; }
  const a = Math.trunc(lo * 2) / 2;
  return Math.abs(a - m.cornerAngle) >= 1 ? a : null;
}

/**
 * Nearest hinge position that keeps the full travel clear by `margin`. The hinge ribs are rebuilt for
 * each trial, because their outline contains the axis.
 */
export function findHinge(doc: DesignDocument, margin = 4, reach = 120, step = 15): { axisX: number; axisZ: number; tightest: number } | null {
  const m = doc.assembly.motion;
  const tries: [number, number][] = [];
  for (let i = -Math.round(reach / step); i * step <= reach; i++) for (let j = -Math.round(reach / step); j * step <= reach; j++) tries.push([i * step, j * step]);
  tries.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));
  for (const [dx, dz] of tries) {
    const motion: MotionSpec = { ...m, axisX: m.axisX + dx, axisZ: m.axisZ + dz };
    const ev = evaluateAssembly({ ...doc.assembly, motion });
    const all = sweepPlanes(ev);
    const few = [all[0], all[Math.floor(all.length / 2)], all[all.length - 1]];
    const quick = sweep(ev, { planes: few, n: 20 });
    if (quick.collision || (quick.tightest?.gap ?? Infinity) < margin) continue;
    const full = sweep(ev);
    if (!full.collision && (full.tightest?.gap ?? Infinity) >= margin) return { axisX: motion.axisX, axisZ: motion.axisZ, tightest: full.tightest?.gap ?? Infinity };
  }
  return null;
}

export const sweepable = (doc: DesignDocument): boolean => hasMotion(doc.assembly) && doc.assembly.parts.some((p) => isWingElement(p) && !p.movableInboard);
