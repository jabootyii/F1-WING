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

/** Cut the evaluated geometry and build a content-addressed solver request. */
export function planSection(ev: EvaluatedAssembly, y: number, pose: PoseName, panels: number): SectionPlan {
  const cut = cutStation(ev, y, pose, panels / 2);
  if (!cut.ok) return { ok: false, reason: cut.reason, nearestCleanY: cut.nearestCleanY };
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

export const solvedFrom = (key: string, solution: PanelSolution, coarse: SolvedSection['coarse'], ms: number): SolvedSection =>
  ({ key, solution, unit: unitLoads(solution), coarse, ms });
