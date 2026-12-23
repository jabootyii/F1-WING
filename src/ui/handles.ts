import type { DesignDocument, WingElementPart } from '../model/document';
import { findPart, isWingElement } from '../model/document';
import { readDip, readParam, setCentreDip, setElementParam, setTipRise, type EditOptions, type EditScope } from '../model/commands';
import { ElementLoft, Spine } from '../geometry/loft';
import { camberPoint, placeLocal, sectionPoint } from '../geometry/section';
import { rotatePlanar } from '../geometry/motion';
import type { Vec3 } from '../core/frames';

/**
 * A handle maps one or two parameters to a point on the evaluated geometry. Dragging inverts that
 * map through the live projection, so the handle stays under the pointer in any view.
 */
export interface HandleSpec {
  id: 'dip' | 'tip' | 'chord' | 'incidence' | 'camber' | 'move';
  label: string;
  read(doc: DesignDocument): number[];
  apply(doc: DesignDocument, v: number[]): DesignDocument;
  point(doc: DesignDocument, angle: number): Vec3;
  /** Finite-difference step and keyboard step for each parameter. */
  eps: number[];
  step: number;
  format(v: number[], from: number[]): string;
}

const signed = (v: number, d: number) => `${v < 0 ? '−' : '+'}${Math.abs(v).toFixed(d)}`;

export function handlesFor(doc: DesignDocument, elementId: string, y: number, scope: EditScope, keepSlots: boolean, spine: boolean): HandleSpec[] {
  const part = findPart(doc, elementId);
  if (!part || !isWingElement(part)) return [];
  const opt: EditOptions = { scope, keepSlots };
  const params = (d: DesignDocument, at: number) => new ElementLoft(findPart(d, elementId) as WingElementPart, new Spine(d.assembly)).paramsAt(at);
  const moving = part.movableInboard && Math.abs(y) <= doc.assembly.motion.movableToAbsY;
  const pose = (d: DesignDocument, p: [number, number], angle: number, at = y): Vec3 => {
    const [x, z] = moving ? rotatePlanar(d.assembly.motion, angle, p[0], p[1]) : p;
    return [x, at, z];
  };
  const single = (key: 'chord' | 'incidence' | 'camber') => ({
    read: (d: DesignDocument) => [readParam(d, elementId, key, scope)],
    apply: (d: DesignDocument, v: number[]) => setElementParam(d, elementId, key, v[0], opt),
  });
  const out: HandleSpec[] = [];
  if (spine && part.role === 'mainplane') {
    out.push({
      id: 'dip', label: 'Centre dip', read: (d) => [readDip(d)], apply: (d, v) => setCentreDip(d, v[0]),
      point: (d) => { const [x, z] = sectionPoint(params(d, 0), 0.24, 1); return [x, 0, z]; },
      eps: [0.5], step: 1, format: (v, f) => `${v[0].toFixed(1)} mm  ${signed(v[0] - f[0], 1)}`,
    });
    const yt = doc.assembly.halfSpan - 26;
    out.push({
      id: 'tip', label: 'Tip rise', read: (d) => [d.assembly.spine.tipRise], apply: (d, v) => setTipRise(d, v[0]),
      point: (d) => { const [x, z] = sectionPoint(params(d, yt), 0.24, 1); return [x, yt, z]; },
      eps: [0.5], step: 1, format: (v, f) => `${v[0].toFixed(1)} mm  ${signed(v[0] - f[0], 1)}`,
    });
  }
  out.push(
    {
      id: 'camber', label: 'Camber', ...single('camber'),
      point: (d, a) => pose(d, camberPoint(params(d, y), 0.5), a),
      eps: [0.002], step: 0.0025, format: (v, f) => `${(v[0] * 100).toFixed(2)} %  ${signed((v[0] - f[0]) * 100, 2)}`,
    },
    {
      id: 'chord', label: 'Chord', ...single('chord'),
      point: (d, a) => { const p = params(d, y); return pose(d, placeLocal(p, p.chord, 0), a); },
      eps: [0.5], step: 1, format: (v, f) => `${v[0].toFixed(1)} mm  ${signed(v[0] - f[0], 1)}`,
    },
    {
      id: 'incidence', label: 'Incidence', ...single('incidence'),
      point: (d, a) => { const p = params(d, y); return pose(d, placeLocal(p, p.chord + 30, 0), a); },
      eps: [0.2], step: 0.5, format: (v, f) => `${v[0].toFixed(2)}°  ${signed(v[0] - f[0], 2)}`,
    },
  );
  if (part.role === 'flap')
    out.push({
      id: 'move', label: 'Position',
      read: (d) => [readParam(d, elementId, 'dx', scope), readParam(d, elementId, 'dz', scope)],
      apply: (d, v) => setElementParam(setElementParam(d, elementId, 'dx', v[0], opt), elementId, 'dz', v[1], opt),
      point: (d, a) => pose(d, sectionPoint(params(d, y), 0, 1), a),
      eps: [0.5, 0.5], step: 0.5, format: (v, f) => `X ${signed(v[0] - f[0], 1)}  Z ${signed(v[1] - f[1], 1)} mm`,
    });
  return out;
}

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
