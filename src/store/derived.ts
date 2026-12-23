import type { DesignDocument, PoseName } from '../model/document';
import { findDefects, guideChecks, slotGaps, type CheckResult, type Defect, type SlotGap } from '../geometry/checks';
import { cutStation, type StationCut } from '../geometry/evaluate';
import { sweep, type SweepReport } from '../geometry/sweep';
import { evaluatedOf } from './store';

/** Geometry reports that several panels show. Each is computed once for each assembly. */
const memo = <T>(f: (doc: DesignDocument) => T) => {
  const seen = new WeakMap<object, T>();
  return (doc: DesignDocument): T => { let v = seen.get(doc.assembly); if (v === undefined) { v = f(doc); seen.set(doc.assembly, v); } return v; };
};
export const defectsOf = memo<Defect[]>((d) => findDefects(evaluatedOf(d)));
export const guideOf = memo<CheckResult[]>((d) => guideChecks(evaluatedOf(d)));
export const sweepOf = memo<SweepReport>((d) => sweep(evaluatedOf(d)));

export interface CutView { cut: StationCut; gaps: SlotGap[] }
const cuts = new WeakMap<object, Map<string, CutView>>();
export function cutOf(doc: DesignDocument, y: number, pose: PoseName): CutView {
  let m = cuts.get(doc.assembly);
  if (!m) { m = new Map(); cuts.set(doc.assembly, m); }
  const key = `${y}|${pose}`;
  let v = m.get(key);
  if (!v) {
    const ev = evaluatedOf(doc);
    v = { cut: cutStation(ev, y, pose, 48), gaps: slotGaps(ev, y, pose) };
    if (m.size > 24) m.clear();
    m.set(key, v);
  }
  return v;
}
