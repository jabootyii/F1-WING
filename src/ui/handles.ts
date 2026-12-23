import type { DesignDocument, WingElementPart } from '../model/document';
import { findPart, isWingElement, wingStations } from '../model/document';
import {
  readDip, readHeight, readParam, readShape, setCentreDip, setElementParam, setHeight, setShape, setTipRise,
  type EditOptions, type ScopeLike,
} from '../model/commands';
import { editHardware } from '../model/construct';
import { setMotion } from '../model/mechanism';
import { evaluatedOf } from '../store/store';
import { ElementLoft, Spine } from '../geometry/loft';
import { camberPoint, placeLocal, sectionPoint, trailingEdge } from '../geometry/section';
import { rotatePlanar } from '../geometry/motion';
import type { Vec3 } from '../core/frames';
import { signed } from './format';

/**
 * A handle maps one or two parameters to a point on the evaluated geometry. Dragging inverts that
 * map through the live projection, so the handle stays under the pointer in any view.
 */
export interface HandleSpec {
  id: string;
  /** Shape of the grip. */
  look: 'dip' | 'tip' | 'chord' | 'incidence' | 'camber' | 'move' | 'corner' | 'hinge';
  label: string;
  read(doc: DesignDocument): number[];
  apply(doc: DesignDocument, v: number[]): DesignDocument;
  point(doc: DesignDocument, angle: number): Vec3;
  /** Finite-difference step and keyboard step for each parameter. */
  eps: number[];
  step: number;
  format(v: number[], from: number[]): string;
  /** Emphasised, for example the station being edited. */
  on?: boolean;
  /** Called when the grip is pressed. */
  press?: () => void;
}

const mm = (v: number[], f: number[]) => `${v[0].toFixed(1)} mm  ${signed(v[0] - f[0], 1)}`;
const xz = (v: number[], f: number[]) => `X ${signed(v[0] - f[0], 1)}  Z ${signed(v[1] - f[1], 1)} mm`;

const paramsOf = (d: DesignDocument, id: string, at: number) => new ElementLoft(findPart(d, id) as WingElementPart, new Spine(d.assembly)).paramsAt(at);

export function handlesFor(doc: DesignDocument, elementId: string, y: number, opt: EditOptions, spine: boolean): HandleSpec[] {
  const part = findPart(doc, elementId);
  if (!part || !isWingElement(part)) return [];
  const scope: ScopeLike = opt;
  const params = (d: DesignDocument, at: number) => paramsOf(d, elementId, at);
  const moving = part.movableInboard && Math.abs(y) <= doc.assembly.motion.movableToAbsY;
  const pose = (d: DesignDocument, p: [number, number], angle: number, at = y): Vec3 => {
    const [x, z] = moving ? rotatePlanar(d.assembly.motion, angle, p[0], p[1]) : p;
    return [x, at, z];
  };
  const single = (key: 'chord' | 'incidence') => ({
    read: (d: DesignDocument) => [readParam(d, elementId, key, scope)],
    apply: (d: DesignDocument, v: number[]) => setElementParam(d, elementId, key, v[0], opt),
  });
  const out: HandleSpec[] = [];
  if (spine && part.role === 'mainplane') {
    out.push({
      id: 'dip', look: 'dip', label: 'Centre dip', read: (d) => [readDip(d)], apply: (d, v) => setCentreDip(d, v[0]),
      point: (d) => { const [x, z] = sectionPoint(params(d, 0), 0.24, 1); return [x, 0, z]; },
      eps: [0.5], step: 1, format: mm,
    });
    const yt = doc.assembly.halfSpan - 26;
    out.push({
      id: 'tip', look: 'tip', label: 'Tip rise', read: (d) => [d.assembly.spine.tipRise], apply: (d, v) => setTipRise(d, v[0]),
      point: (d) => { const [x, z] = sectionPoint(params(d, yt), 0.24, 1); return [x, yt, z]; },
      eps: [0.5], step: 1, format: mm,
    });
  }
  out.push(
    {
      id: 'camber', look: 'camber', label: 'Camber',
      read: (d) => [readShape(d, elementId, scope).camber], apply: (d, v) => setShape(d, elementId, 'camber', v[0], opt),
      point: (d, a) => { const p = params(d, y); return pose(d, camberPoint(p, p.cubic ? readShape(d, elementId, scope).camberAt : 0.5), a); },
      eps: [0.002], step: 0.0025, format: (v, f) => `${(v[0] * 100).toFixed(2)} %  ${signed((v[0] - f[0]) * 100, 2)}`,
    },
    {
      id: 'chord', look: 'chord', label: 'Chord', ...single('chord'),
      point: (d, a) => { const p = params(d, y); return pose(d, placeLocal(p, p.chord, 0), a); },
      eps: [0.5], step: 1, format: mm,
    },
    {
      id: 'incidence', look: 'incidence', label: 'Incidence', ...single('incidence'),
      point: (d, a) => { const p = params(d, y); return pose(d, placeLocal(p, p.chord + 30, 0), a); },
      eps: [0.2], step: 0.5, format: (v, f) => `${v[0].toFixed(2)}°  ${signed(v[0] - f[0], 2)}`,
    },
  );
  if (part.role === 'flap' || doc.assembly.elementOrder.length === 1)
    out.push({
      id: 'move', look: 'move', label: 'Position',
      read: (d) => [readParam(d, elementId, 'dx', scope), readParam(d, elementId, 'dz', scope)],
      apply: (d, v) => setElementParam(setElementParam(d, elementId, 'dx', v[0], opt), elementId, 'dz', v[1], opt),
      point: (d, a) => pose(d, sectionPoint(params(d, y), 0, 1), a),
      eps: [0.5, 0.5], step: 0.5, format: xz,
    });
  return out;
}

/** Grips on every control station. The rear view edits height, the plan view edits both edges. */
export function stationHandles(doc: DesignDocument, target: string | null, plan: boolean, editY: number, pick: (y: number) => void): HandleSpec[] {
  const lead = target ?? doc.assembly.elementOrder[0];
  if (!lead) return [];
  const ev = evaluatedOf(doc);
  const ys = wingStations(doc.assembly);
  const params = (d: DesignDocument, at: number) => paramsOf(d, lead, at);
  return ys.flatMap((y): HandleSpec[] => {
    const at = Math.max(-ev.ctx.trimAbsY(-1) + 1, Math.min(ev.ctx.trimAbsY(1) - 1, y));
    const opt: EditOptions = { scope: 'station', stationY: y, keepSlots: target === null };
    const common = { on: Math.abs(y - editY) < 1e-6, press: () => pick(y) };
    const name = `Y ${y.toFixed(0)}`;
    if (!plan)
      return [{
        ...common, id: `z${y}`, look: 'dip', label: `${name} height`, eps: [0.5], step: 1, format: mm,
        read: (d) => [target === null ? readHeight(d, y) : readParam(d, lead, 'dz', opt)],
        apply: (d, v) => (target === null ? setHeight(d, y, v[0]) : setElementParam(d, lead, 'dz', v[0], { ...opt, keepSlots: false })),
        point: (d) => { const [x, z] = sectionPoint(params(d, at), 0.24, 1); return [x, at, z]; },
      }];
    return [
      {
        ...common, id: `le${y}`, look: 'move', label: `${name} leading edge`, eps: [0.5], step: 1, format: mm,
        read: (d) => [readParam(d, lead, 'dx', opt)],
        // A whole-wing sweep edit moves every element by the same amount at this station.
        apply: (d, v) => { const k = v[0] - readParam(d, lead, 'dx', opt); return (target === null ? d.assembly.elementOrder : [lead]).reduce((q, id) => setElementParam(q, id, 'dx', readParam(q, id, 'dx', opt) + k, { ...opt, keepSlots: false }), d); },
        point: (d) => { const p = params(d, at); return [p.x, at, p.z]; },
      },
      {
        ...common, id: `te${y}`, look: 'chord', label: `${name} chord`, eps: [0.5], step: 1, format: mm,
        read: (d) => [readParam(d, lead, 'chord', opt)], apply: (d, v) => setElementParam(d, lead, 'chord', v[0], opt),
        point: (d) => { const [x, z] = trailingEdge(params(d, at)); return [x, at, z]; },
      },
    ];
  });
}

export function hardwareHandles(doc: DesignDocument, id: string): HandleSpec[] {
  const part = findPart(doc, id);
  if (!part) return [];
  if (part.kind === 'endplate')
    return part.outline.map((c, i): HandleSpec => ({
      id: `c${i}`, look: 'corner', label: `Corner ${i + 1}`, eps: [0.5, 0.5], step: 1, format: xz,
      read: (d) => { const q = findPart(d, id); const k = q?.kind === 'endplate' ? q.outline[i] : c; return [k?.x ?? c.x, k?.z ?? c.z]; },
      apply: (d, v) => editHardware<'endplate'>(d, id, (q) => ({ ...q, outline: q.outline.map((k, j) => (j === i ? { ...k, x: v[0], z: v[1] } : k)) })),
      point: (d) => { const q = findPart(d, id); const k = q?.kind === 'endplate' ? q.outline[i] ?? c : c; return [k.x, part.side * (part.innerY + part.thickness), k.z]; },
    }));
  if (part.kind === 'pylon') {
    const out = part.path.slice(0, -1).map((c, i): HandleSpec => ({
      id: `p${i}`, look: 'corner', label: i === 0 ? 'Base' : `Neck point ${i + 1}`, eps: [0.5, 0.5], step: 1, format: xz,
      read: (d) => { const q = findPart(d, id); const k = q?.kind === 'pylon' ? q.path[i] : c; return [k.x, k.z]; },
      apply: (d, v) => editHardware<'pylon'>(d, id, (q) => ({ ...q, path: q.path.map((k, j) => (j === i ? { ...k, x: v[0], z: v[1] } : k)) })),
      point: (d) => { const q = findPart(d, id); const k = q?.kind === 'pylon' ? q.path[i] : c; return [k.x, part.y, k.z]; },
    }));
    out.push({
      id: 'seat', look: 'camber', label: 'Seat along the chord', eps: [0.005], step: 0.01, format: (v) => `${(v[0] * 100).toFixed(1)}% chord`,
      read: (d) => { const q = findPart(d, id); return [q?.kind === 'pylon' ? q.mount.chordFraction : part.mount.chordFraction]; },
      apply: (d, v) => editHardware<'pylon'>(d, id, (q) => ({ ...q, mount: { ...q.mount, chordFraction: Math.min(0.8, Math.max(0.1, v[0])) } })),
      point: (d) => { const q = findPart(d, id); const u = q?.kind === 'pylon' ? q.mount.chordFraction : 0.36; const [x, z] = sectionPoint(paramsOf(d, part.mount.elementId, part.y), u, 1); return [x, part.y, z]; },
    });
    return out;
  }
  if (part.kind === 'pivot') return [hingeHandle(part.side * (doc.assembly.halfSpan - 20))];
  return [];
}

export const hingeHandle = (y: number): HandleSpec => ({
  id: 'hinge', look: 'hinge', label: 'Hinge axis', eps: [0.5, 0.5], step: 1, format: xz,
  read: (d) => [d.assembly.motion.axisX, d.assembly.motion.axisZ],
  apply: (d, v) => setMotion(d, { axisX: v[0], axisZ: v[1] }),
  point: (d) => [d.assembly.motion.axisX, y, d.assembly.motion.axisZ],
});

export type Project = (p: Readonly<Vec3>) => [number, number];

/** Parameters that bring the handle closest to a screen target. Damped Gauss–Newton. */
export function solveHandle(h: HandleSpec, base: DesignDocument, start: number[], target: [number, number], angle: number, project: Project): number[] {
  let v = [...start];
  const at = (q: number[]) => project(h.point(h.apply(base, q), angle));
  for (let it = 0; it < 6; it++) {
    const s = at(v);
    const r = [target[0] - s[0], target[1] - s[1]];
    const J = v.map((_, k) => {
      const q = [...v];
      q[k] += h.eps[k];
      const p = at(q);
      return [(p[0] - s[0]) / h.eps[k], (p[1] - s[1]) / h.eps[k]];
    });
    let dv: number[];
    if (J.length === 1) {
      const n = J[0][0] ** 2 + J[0][1] ** 2;
      if (n * h.eps[0] ** 2 < 1e-6) return v;
      dv = [(r[0] * J[0][0] + r[1] * J[0][1]) / n];
    } else {
      const det = J[0][0] * J[1][1] - J[1][0] * J[0][1];
      if (Math.abs(det) < 1e-3) return v;
      dv = [(r[0] * J[1][1] - J[1][0] * r[1]) / det, (J[0][0] * r[1] - r[0] * J[0][1]) / det];
    }
    v = v.map((q, k) => q + dv[k]);
    if (Math.max(...dv.map((d, k) => Math.abs(d / h.eps[k]))) < 1e-3) break;
  }
  return v;
}

/** Screen direction the handle travels in for a positive change of its first parameter. */
export function handleDirection(h: HandleSpec, doc: DesignDocument, angle: number, project: Project): [number, number, number] {
  const v = h.read(doc);
  const a = project(h.point(doc, angle));
  const b = project(h.point(h.apply(doc, [v[0] + h.eps[0], ...v.slice(1)]), angle));
  const d = [b[0] - a[0], b[1] - a[1]];
  const l = Math.hypot(d[0], d[1]);
  return l > 1e-6 ? [d[0] / l, d[1] / l, l / h.eps[0]] : [0, 1, 0];
}
