import type { GurneyPart } from '../model/document';
import type { Vec3 } from '../core/frames';
import { MeshBuilder, normalize, type Loop } from '../geometry/mesh';
import { sectionPoint } from '../geometry/section';
import type { EvaluatedBody, MotionGroup, PartDefinition } from './registry';
import { solid } from './hardware';

/** Sunk into the skin so the tab is a separate closed solid without a coincident face. */
const EMBED = 0.6;

/** Tab across the upper trailing edge. It is split and moved exactly as its element is. */
export const gurneyDefinition: PartDefinition<GurneyPart> = {
  kind: 'gurney',
  evaluate(part, ctx) {
    const loft = ctx.loft(part.elementId);
    const { movableInboard } = loft.part;
    const lo = Math.max(Math.min(part.fromY, part.toY), -ctx.trimAbsY(-1));
    const hi = Math.min(Math.max(part.fromY, part.toY), ctx.trimAbsY(1));
    const inb = ctx.motion.movableToAbsY;
    const out = ctx.motion.fixedFromAbsY;
    const pieces: [string, number, number, MotionGroup][] = movableInboard
      ? [['inboard', Math.max(lo, -inb), Math.min(hi, inb), 'moving'], ['outboard-l', lo, Math.min(hi, -out), 'fixed'], ['outboard-r', Math.max(lo, out), hi, 'fixed']]
      : [['full', lo, hi, 'fixed']];
    /** Corners in the cut plane, counter-clockwise: aft foot, aft top, front top, front foot. */
    const corners = (y: number): [number, number][] => {
      const p = loft.paramsAt(y);
      const [tx, tz] = sectionPoint(p, 1, 1);
      const [fx, fz] = sectionPoint(p, 1 - 6 / p.chord, 1);
      const l = Math.hypot(tx - fx, tz - fz) || 1;
      const t = [(tx - fx) / l, (tz - fz) / l];
      const n = [-t[1], t[0]];
      const at = (a: number, h: number): [number, number] => [tx + t[0] * a + n[0] * h, tz + t[1] * a + n[1] * h];
      return [at(0, -EMBED), at(0, part.height), at(-part.thickness, part.height), at(-part.thickness, -EMBED)];
    };
    return pieces.filter(([, a, b]) => b - a > 1).map(([k, a, b, group]): EvaluatedBody => {
      const body = solid(
        { id: `${part.id}/${k}`, partId: part.id, patch: 'rw_gurney', label: part.name, group, span: [a, b] },
        () => {
          const m = new MeshBuilder();
          const rows = Math.max(2, Math.ceil((b - a) / 14));
          const loops: Loop[] = [];
          for (let i = 0; i <= rows; i++) {
            const y = a + ((b - a) * i) / rows;
            const c = corners(y);
            // Every corner is written twice, once for each face it belongs to, so the edges stay crisp.
            const p: Vec3[] = [];
            const nrm: Vec3[] = [];
            c.forEach((q, j) => {
              const r = c[(j + 1) % 4];
              const nv = normalize([r[1] - q[1], 0, -(r[0] - q[0])]);
              p.push([q[0], y, q[1]], [r[0], y, r[1]]);
              nrm.push(nv, nv);
            });
            loops.push({ p, n: nrm });
          }
          m.begin('carbon');
          m.skin(loops, true);
          const flat = (q: Vec3): [number, number] => [q[0], q[2]];
          const ring = (l: Loop) => l.p.filter((_, i) => i % 2 === 0);
          m.fill(ring(loops[0]), [0, -1, 0], flat);
          m.fill(ring(loops[loops.length - 1]), [0, 1, 0], flat);
          return m.build();
        },
      );
      return {
        ...body,
        cut: (y) => (y >= a && y <= b ? {
          kind: 'hardware', bodyId: body.id, label: part.name, group,
          reason: 'The cut passes through the Gurney flap. The separated flow behind it is outside this inviscid method. Shorten its span to solve beside it.',
          outline: () => { const c = corners(y); return Float64Array.from([...c, c[0]].flat()); },
        } : null),
      };
    });
  },
};
