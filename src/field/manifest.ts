import { hashCoordinates } from '../core/hash';
import { poseAngle } from '../geometry/motion';
import { cutStation, type EvaluatedAssembly, type SectionElement } from '../geometry/evaluate';
import type { DesignDocument, PoseName } from '../model/document';
import type { LevelSpec } from './levels';

/** Points on each surface when a cut is hashed for a stored run. Independent of the panel count on screen. */
export const RUN_CUT_POINTS = 96;
export const RUN_SCHEMA = 'strata-field/1';

export interface RunSensitivity { name: string; change: string; cells: number; timeStep: number; domain: string; downforce: number; drag: number; swing: number; frequency: number | null }

/** Everything needed to decide whether stored velocity data may be drawn on a wing, and how to read it. */
export interface RunManifest {
  schema: typeof RUN_SCHEMA;
  id: string;
  title: string;
  scope: 'section-2d-unsteady';
  created: string;
  geometry: {
    designName: string;
    /** Hash of every evaluated surface of the design. */
    shapeHash: string;
    /** Hash of the cut in this pose at `RUN_CUT_POINTS`. This is what the field belongs to. */
    cutHash: string;
    pose: PoseName; poseAngleDeg: number; stationY: number; gapsMm: number[];
    /** The frozen design, so the run can be shown on its own geometry after the working design has moved on. */
    design: DesignDocument;
  };
  plane: { origin: 'design frame'; axes: 'XR aft, Z up'; units: 'mm'; y: number; levels: LevelSpec[] };
  velocity: { components: ['vx', 'vz']; dividedBy: 'inlet speed'; encoding: 'gzip int16, difference to the left'; quantum: number; invalid: number };
  inlet: { speed: 1; direction: '+X'; reynolds: number; referenceLengthMm: number; viscosity: number };
  time: { unit: 'chord lengths of free-stream travel'; values: number[]; steps: number[]; excludedBefore: number; timeStep: number; computedTo: number };
  solver: { name: string; version: string; algorithm: string; schemes: string; tolerances: string };
  mesh: { cells: number; wallCellMm: number; wakeCellMm: number; cellsAcrossSlots: number[]; maxNonOrthogonality: number; maxSkewness: number };
  boundaries: { upstream: number; downstream: number; side: number; inlet: string; outlet: string; sides: string; walls: string };
  diagnostics: {
    /** Sum of the local continuity errors, and net volume flow over the inlet flow, against time. */
    time: number[]; continuity: number[]; netFlow: number[]; courantMax: number;
    /** Force coefficients on the reference chord. Positive downforce. Not a load at any road speed. */
    forceTime: number[]; downforce: number[]; drag: number[];
    frequency: number | null; meanDownforce: number; meanDrag: number;
    sensitivity: RunSensitivity[];
    /** Largest and mean difference between the stored grid and the raw cell values, checked when the run was packed. */
    rawCheck: { frames: number; points: number; maxError: number; meanError: number };
  };
  limits: string[];
  files: { frames: string; bytes: number; chunks: [number, number][]; sha256: string };
}

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const fail = (why: string): never => { throw new Error(`This run cannot be used: ${why}`); };

/** Accepts only a manifest this version can read completely. Paths stay inside the folder of the run. */
export function readManifest(value: unknown): RunManifest {
  const m = value as RunManifest;
  if (!m || typeof m !== 'object') return fail('the manifest is not an object.');
  if (m.schema !== RUN_SCHEMA) return fail(`schema ${String((m as { schema?: unknown }).schema)} is not supported.`);
  if (m.scope !== 'section-2d-unsteady') return fail('it is not a 2D time history.');
  if (typeof m.geometry?.cutHash !== 'string' || !m.geometry.design?.assembly || (m.geometry.pose !== 'corner' && m.geometry.pose !== 'straight')) return fail('its geometry is missing.');
  if (!isNumber(m.geometry.stationY) || m.plane?.units !== 'mm' || m.plane.y !== m.geometry.stationY) return fail('its plane does not match its station.');
  const levels = m.plane.levels;
  if (!Array.isArray(levels) || !levels.length || levels.length > 3 || levels.some((l) => ![l.x0, l.z0, l.step, l.nx, l.nz].every(isNumber) || l.step <= 0 || !Number.isInteger(l.nx) || !Number.isInteger(l.nz) || l.nx < 2 || l.nz < 2 || l.nx * l.nz > 1e6)) return fail('its grids are invalid.');
  const { values, steps } = m.time ?? {};
  if (!Array.isArray(values) || !values.length || !values.every(isNumber) || values.some((t, i) => i > 0 && t <= values[i - 1])) return fail('its times are not increasing.');
  if (!Array.isArray(steps) || steps.length !== values.length || m.files?.chunks?.length !== values.length) return fail('its frames and times do not match.');
  if (!/^[\w-]+\.bin$/.test(m.files.frames)) return fail('its file name is not allowed.');
  if (!isNumber(m.velocity?.quantum) || !isNumber(m.velocity.invalid) || m.velocity.encoding !== 'gzip int16, difference to the left') return fail('its encoding is not supported.');
  if (!isNumber(m.inlet?.reynolds)) return fail('it has no Reynolds number.');
  // A field nobody can judge is not shown: how it was solved, between which boundaries, and how well.
  const said = (o: unknown, keys: string[]): boolean => !!o && keys.every((k) => { const v = (o as Record<string, unknown>)[k]; return typeof v === 'string' ? v.length > 0 : isNumber(v); });
  if (!said(m.solver, ['name', 'version', 'algorithm', 'schemes', 'tolerances']) || !said(m.mesh, ['cells', 'wallCellMm', 'wakeCellMm']) || !isNumber(m.time.timeStep)) return fail('its solver settings are missing.');
  if (!said(m.boundaries, ['upstream', 'downstream', 'side', 'inlet', 'outlet', 'sides', 'walls'])) return fail('its boundary conditions are missing.');
  const d = m.diagnostics;
  const series = (...a: unknown[]) => a.every((q) => Array.isArray(q) && q.length > 0 && q.length === (a[0] as unknown[]).length && q.every(isNumber));
  if (!d || !series(d.time, d.continuity, d.netFlow) || !series(d.forceTime, d.downforce, d.drag) || !isNumber(d.courantMax) || !Array.isArray(d.sensitivity) || !Array.isArray(m.limits) || !m.limits.length) return fail('its diagnostics are missing.');
  return m;
}

export const cutHash = (elements: SectionElement[]): string => hashCoordinates(elements.map((e) => e.contour));

/** The cut a run is about, taken from its frozen design. Throws if the design no longer evaluates to the solved shape. */
export function frozenCut(m: RunManifest, ev: EvaluatedAssembly): SectionElement[] {
  const cut = cutStation(ev, m.geometry.stationY, m.geometry.pose, RUN_CUT_POINTS);
  if (!cut.ok) return fail(cut.reason);
  if (Math.abs(poseAngle(ev.assembly.motion, m.geometry.pose) - m.geometry.poseAngleDeg) > 1e-9 || cutHash(cut.elements) !== m.geometry.cutHash) return fail('its frozen design does not evaluate to the shape that was solved.');
  return cut.elements;
}

/** True only when a design has exactly the solved cut in the solved position. */
export function sameGeometry(m: RunManifest, ev: EvaluatedAssembly): boolean {
  const cut = cutStation(ev, m.geometry.stationY, m.geometry.pose, RUN_CUT_POINTS);
  return cut.ok && cutHash(cut.elements) === m.geometry.cutHash;
}
