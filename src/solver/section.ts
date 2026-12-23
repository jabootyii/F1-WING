import type { DesignDocument, PoseName } from '../model/document';
import { hashCoordinates } from '../core/hash';
import { cutStation, type EvaluatedAssembly, type SectionElement } from '../geometry/evaluate';
import { slotGaps, type SlotGap } from '../geometry/checks';
import type { PanelSolution } from './panel';
import { REFERENCE_CHORD_MM, unitLoads, type UnitLoad } from './loads';
import { SOLVER } from './protocol';

/** Physics of one exact set of contours. Cached by content, independent of any design revision. */
export interface SolvedSection {
  key: string;
  solution: PanelSolution;
  unit: UnitLoad[];
  coarse: { downforce: number; perElement: number[] };
  ms: number;
}

export interface SectionRequest {
  key: string;
  y: number;
  pose: PoseName;
  panels: number;
  elements: SectionElement[];
  coarse: SectionElement[];
}

export type SectionPlan =
  | { ok: true; request: SectionRequest }
  | { ok: false; reason: string; nearestCleanY: number | null };

/**
 * The panel method needs smooth flow leaving each sharp trailing edge downstream. This is the largest
 * angle between the free stream and the trailing-edge bisector for which that is assumed. Beyond it
 * the edge faces up, down or upstream, real flow separates, and a Kutta condition would invent a load.
 */
export const KUTTA_LIMIT_DEG = 80;

/** Direction in which the trailing edge points, degrees from the free stream. */
export function trailingDirection(e: SectionElement): number {
  const c = e.contour;
  const n = c.length;
  const a = [c[0] - c[2], c[1] - c[3]];
  const b = [c[n - 2] - c[n - 4], c[n - 1] - c[n - 3]];
  const [la, lb] = [Math.hypot(a[0], a[1]), Math.hypot(b[0], b[1])];
  return (Math.atan2(a[1] / la + b[1] / lb, a[0] / la + b[0] / lb) * 180) / Math.PI;
}

export function kuttaProblem(elements: SectionElement[]): string | null {
  for (const e of elements) {
    const d = trailingDirection(e);
    if (Math.abs(d) > KUTTA_LIMIT_DEG)
      return `${e.label}'s trailing edge points ${Math.abs(d).toFixed(0)}° away from the outflow, so the smooth-departure (Kutta) condition no longer describes it. No 2D load is calculated for this pose. The mechanism preview stays available.`;
  }
  return null;
}

/** Cut the evaluated geometry and build a content-addressed solver request. */
export function planSection(ev: EvaluatedAssembly, y: number, pose: PoseName, panels: number): SectionPlan {
  const cut = cutStation(ev, y, pose, panels / 2);
  if (!cut.ok) return { ok: false, reason: cut.reason, nearestCleanY: cut.nearestCleanY };
  const kutta = kuttaProblem(cut.elements);
  if (kutta) return { ok: false, reason: kutta, nearestCleanY: null };
  const coarse = cutStation(ev, y, pose, panels / 4);
  const key = `${SOLVER.version}:${panels}:${hashCoordinates(cut.elements.map((e) => e.contour))}`;
  return { ok: true, request: { key, y, pose, panels, elements: cut.elements, coarse: coarse.elements } };
}

export interface RunManifest {
  scope: 'section-2d';
  model: string;
  solverVersion: string;
  designId: string;
  designName: string;
  designHash: string;
  shapeHash: string;
  sectionKey: string;
  installedParts: string[];
  pose: PoseName;
  stationY: number;
  units: { geometry: 'mm'; angles: 'deg'; loads: 'N/m' };
  frame: string;
  onset: { yawDeg: 0; direction: '+X' };
  domain: 'unbounded plane';
  panelsPerContour: number;
  referenceChordMm: number;
  momentOrigin: null;
}

export interface SectionResult extends SolvedSection {
  manifest: RunManifest;
  elements: SectionElement[];
  gaps: SlotGap[];
  /** |C(N) − C(N/2)| / |C(N)|: the numerical spread shown beside every load. */
  spread: number;
}

export function composeResult(solved: SolvedSection, req: SectionRequest, doc: DesignDocument, ev: EvaluatedAssembly): SectionResult {
  const total = solved.unit.reduce((a, u) => a + u.downforce, 0);
  return {
    ...solved,
    elements: req.elements,
    gaps: slotGaps(ev, req.y, req.pose),
    spread: total !== 0 ? Math.abs(total - solved.coarse.downforce) / Math.abs(total) : 0,
    manifest: {
      scope: 'section-2d', model: SOLVER.method, solverVersion: SOLVER.version,
      designId: doc.id, designName: doc.name, designHash: ev.designHash, shapeHash: ev.shapeHash(), sectionKey: solved.key,
      installedParts: doc.assembly.parts.map((p) => p.id), pose: req.pose, stationY: req.y,
      units: { geometry: 'mm', angles: 'deg', loads: 'N/m' }, frame: 'XR aft, Y right, Z up', onset: { yawDeg: 0, direction: '+X' },
      domain: 'unbounded plane', panelsPerContour: req.panels, referenceChordMm: REFERENCE_CHORD_MM, momentOrigin: null,
    },
  };
}

/**
 * Screening value, chosen here. A nose suction peak stronger than this is unlikely to stay attached
 * at this size and speed, and the inviscid method cannot notice. It does not predict stall.
 */
export const DOUBTFUL_CP = -7;

/** Why a solved load should not be trusted, or null. */
export function doubt(r: SectionResult): string | null {
  const { cp, offsets } = r.solution;
  let worst = 0;
  let at = 0;
  let panel = 0;
  r.elements.forEach((_, e) => { for (let i = offsets[e]; i < offsets[e + 1]; i++) if (cp[i] < worst) { worst = cp[i]; at = e; panel = i; } });
  if (worst >= DOUBTFUL_CP) return null;
  // Contours run from the trailing edge over the upper surface first.
  const under = panel - offsets[at] >= (offsets[at + 1] - offsets[at]) / 2;
  return `Suction peak Cp ${worst.toFixed(1)} on ${r.elements[at].label}. Real flow would probably separate there, so treat this load as unreliable. ${under ? 'Less' : 'More'} incidence on that element usually weakens the peak.`;
}

export const solvedFrom = (key: string, solution: PanelSolution, coarse: SolvedSection['coarse'], ms: number): SolvedSection =>
  ({ key, solution, unit: unitLoads(solution), coarse, ms });
