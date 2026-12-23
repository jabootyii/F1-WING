import { create } from 'zustand';
import type { DesignDocument, PoseName } from '../model/document';
import { installedSeedDocument } from '../model/seed';
import type { EditScope } from '../model/commands';
import { evaluateAssembly, type EvaluatedAssembly } from '../geometry/evaluate';
import type { FieldSample, Streamline } from '../solver/field';
import type { SectionResult } from '../solver/section';
import type { VelocityField } from '../field/levels';
import type { RunManifest } from '../field/manifest';
import type { LoadedRun } from '../field/run';
import { DEFAULT_SCALE, DEFAULT_STEADY, type SpeedMap, type SpeedScale } from '../field/scale';
import { RHO_ISA } from '../core/units';
import type { Project, Version } from '../persistence/projects';

export type { Version };
export type Mode = 'design' | 'section' | 'tunnel' | 'compare';
/** What direct manipulation does in the design workspace. */
export type Tool = 'shape' | 'section' | 'span' | 'mechanism';
export type ViewName = 'top' | 'side' | 'rear' | 'hero';
export type PanelCount = 128 | 192 | 256;
export type PinSlot = 'A' | 'B';

export interface Pin {
  slot: PinSlot;
  doc: DesignDocument;
  result: SectionResult;
  speedKmh: number;
  rho: number;
  pinnedAt: number;
}

export interface SectionState {
  status: 'idle' | 'solving' | 'ready' | 'stale' | 'rejected' | 'error';
  result: SectionResult | null;
  field: FieldSample | null;
  lines: Streamline[] | null;
  /** Velocity on the grids of the tunnel plane. Refined once more until `planeDone`. */
  plane: VelocityField | null;
  planeDone: boolean;
  message: string;
  nearestCleanY: number | null;
}

/** Where the tunnel plane gets its numbers: the live 2D solution, or a stored time history. */
export type TunnelSource = 'steady' | 'run';
export interface RunState {
  status: 'unknown' | 'searching' | 'absent' | 'found' | 'loading' | 'ready' | 'error';
  manifest: RunManifest | null;
  loaded: LoadedRun | null;
  /** The snapshot on screen, on the grids of the run. */
  field: VelocityField | null;
  progress: number;
  message: string;
}
export interface TunnelState {
  source: TunnelSource;
  view: 'oblique' | 'side' | 'free';
  viewNonce: number;
  map: SpeedMap;
  /** One scale for each source. Only the person changes them. */
  scale: Record<TunnelSource, SpeedScale>;
  probe: [number, number] | null;
  run: RunState;
  frame: number;
  playing: boolean;
  rate: number;
  /** Draw the mounts in front of the plane. */
  mounts: boolean;
}

export interface Rake { x: number; z: number; height: number; count: number }

/** One side of a side-by-side comparison, frozen when the comparison starts. */
export interface CompareCase {
  key: 'left' | 'right';
  label: string;
  /** Short condition line under the label. */
  detail: string;
  doc: DesignDocument;
  pose: PoseName;
  stationY: number; speedKmh: number; rho: number; panels: number;
  result: SectionResult | null;
  field: FieldSample | null;
  lines: Streamline[] | null;
  /** Why there is no solution, when there is none. The geometry is still shown. */
  problem: string | null;
}
export type CompareTab = 'modes' | 'revisions' | 'pins';
export interface CompareState {
  tab: CompareTab;
  quantity: 'speed' | 'cp';
  status: 'idle' | 'solving' | 'ready';
  /** One seed rake for both sides. */
  rake: Rake;
  cases: [CompareCase, CompareCase] | null;
  /** The working design has moved on since the comparison was made. */
  outdated: boolean;
  /** Design references of the revision tab: `current`, `version:<id>` or `project:<id>`. */
  refs: [string, string];
  refPose: PoseName;
}

/** Local bend or twist being prepared on the span, with its visible region. */
export interface Region { y: number; half: number; amount: number; kind: 'bend' | 'twist' }

export interface Notice { text: string; tone: 'info' | 'warning'; id: number; action?: { label: string; run: () => void } }

export interface State {
  doc: DesignDocument;
  /** Uncommitted geometry while a gesture is in progress. */
  draft: DesignDocument | null;
  gestureLabel: string;
  past: DesignDocument[];
  future: DesignDocument[];

  project: Omit<Project, 'doc' | 'problem' | 'session' | 'name'> | null;
  projects: Project[];
  legacyOwner: boolean;
  overlay: null | 'new' | 'designs';

  mode: Mode;
  tool: Tool;
  view: ViewName | 'free';
  viewNonce: number;
  fitNonce: number;
  selectedId: string | null;
  isolatedId: string | null;
  scope: EditScope;
  /** Control station edited when the scope is `station`. */
  editY: number;
  /** Tip edited when the two sides are independent. */
  side: -1 | 1;
  region: Region | null;
  sketch: boolean;
  keepSlots: boolean;
  stationY: number;
  pose: PoseName;
  /** Position along the travel while scrubbing, 0 Corner to 1 Straight. Preview only. */
  scrub: number | null;
  guide: boolean;
  inspectorOpen: boolean;
  toolsOpen: boolean;
  readoutOpen: boolean;
  quiet: boolean;
  /** Contextual hints the person has already acted on. */
  learned: string[];

  speedKmh: number;
  rho: number;
  panels: PanelCount;
  section: SectionState;
  rake: Rake;
  playing: boolean;
  /** Panel index under the pressure probe. */
  probe: number | null;
  pins: { A: Pin | null; B: Pin | null };
  compare: CompareState;
  tunnel: TunnelState;

  saveStatus: 'loading' | 'saved' | 'saving' | 'error';
  saveProblem: string;
  versions: Version[];
  notice: Notice | null;
}

export const EMPTY_SECTION: SectionState = { status: 'idle', result: null, field: null, lines: null, plane: null, planeDone: false, message: '', nearestCleanY: null };
export const DEFAULT_RAKE: Rake = { x: 72, z: 786, height: 190, count: 27 };

export const useStore = create<State>(() => ({
  doc: installedSeedDocument(),
  draft: null,
  gestureLabel: '',
  past: [],
  future: [],
  project: null,
  projects: [],
  legacyOwner: false,
  overlay: null,
  mode: 'design',
  tool: 'shape',
  view: 'hero',
  viewNonce: 0,
  fitNonce: 0,
  selectedId: null,
  isolatedId: null,
  scope: 'span',
  editY: 0,
  side: 1,
  region: null,
  sketch: false,
  keepSlots: true,
  stationY: 0,
  pose: 'corner',
  scrub: null,
  guide: false,
  inspectorOpen: false,
  toolsOpen: true,
  readoutOpen: false,
  quiet: false,
  learned: [],
  speedKmh: 180,
  rho: RHO_ISA,
  panels: 192,
  section: EMPTY_SECTION,
  rake: DEFAULT_RAKE,
  playing: true,
  probe: null,
  pins: { A: null, B: null },
  compare: {
    tab: 'modes', quantity: 'speed', status: 'idle', rake: DEFAULT_RAKE,
    cases: null, outdated: false, refs: ['current', 'current'], refPose: 'corner',
  },
  tunnel: {
    source: 'steady', view: 'oblique', viewNonce: 0, map: 'speed', scale: { steady: DEFAULT_STEADY, run: DEFAULT_SCALE }, probe: null,
    run: { status: 'unknown', manifest: null, loaded: null, field: null, progress: 0, message: '' }, frame: 0, playing: false, rate: 1, mounts: false,
  },
  saveStatus: 'loading',
  saveProblem: '',
  versions: [],
  notice: null,
}));

export const get = useStore.getState;
export const set = useStore.setState;

/** The geometry on screen: the draft during a gesture, otherwise the committed document. */
export const shownDoc = (s: State): DesignDocument => s.draft ?? s.doc;
/** The stored run on screen, or null when the stage shows the working design. */
export const shownRun = (s: State): LoadedRun | null => (s.mode === 'tunnel' && s.tunnel.source === 'run' && s.tunnel.run.status === 'ready' ? s.tunnel.run.loaded : null);
export const editOptions = (s: Pick<State, 'scope' | 'keepSlots' | 'editY' | 'side'>) => ({ scope: s.scope, keepSlots: s.keepSlots, stationY: s.editY, side: s.side });

const evaluated = new WeakMap<object, EvaluatedAssembly>();
export function evaluatedOf(doc: DesignDocument): EvaluatedAssembly {
  let ev = evaluated.get(doc.assembly);
  if (!ev) { ev = evaluateAssembly(doc.assembly); evaluated.set(doc.assembly, ev); }
  return ev;
}
