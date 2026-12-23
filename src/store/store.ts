import { create } from 'zustand';
import type { DesignDocument, PoseName } from '../model/document';
import { installedSeedDocument } from '../model/seed';
import type { EditScope } from '../model/commands';
import { evaluateAssembly, type EvaluatedAssembly } from '../geometry/evaluate';
import type { FieldSample, Streamline } from '../solver/field';
import type { SectionResult } from '../solver/section';
import { RHO_ISA } from '../core/units';

export type Mode = 'design' | 'section' | 'compare';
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
  message: string;
  nearestCleanY: number | null;
}

export interface Rake { x: number; z: number; height: number; count: number }
export interface Version { id: string; name: string; savedAt: number; designHash: string; doc: DesignDocument }

export interface State {
  doc: DesignDocument;
  /** Uncommitted geometry while a gesture is in progress. */
  draft: DesignDocument | null;
  gestureLabel: string;
  past: DesignDocument[];
  future: DesignDocument[];

  mode: Mode;
  view: ViewName | 'free';
  viewNonce: number;
  fitNonce: number;
  selectedId: string | null;
  isolatedId: string | null;
  scope: EditScope;
  keepSlots: boolean;
  stationY: number;
  pose: PoseName;
  guide: boolean;
  inspectorOpen: boolean;
  toolsOpen: boolean;
  quiet: boolean;

  speedKmh: number;
  rho: number;
  panels: PanelCount;
  section: SectionState;
  rake: Rake;
  playing: boolean;
  /** Panel index under the pressure probe. */
  probe: number | null;
  pins: { A: Pin | null; B: Pin | null };

  saveStatus: 'loading' | 'saved' | 'saving' | 'error';
  versions: Version[];
  notice: { text: string; tone: 'info' | 'warning'; id: number } | null;
}

export const EMPTY_SECTION: SectionState = { status: 'idle', result: null, field: null, lines: null, message: '', nearestCleanY: null };
export const DEFAULT_RAKE: Rake = { x: 72, z: 786, height: 190, count: 27 };

export const useStore = create<State>(() => ({
  doc: installedSeedDocument(),
  draft: null,
  gestureLabel: '',
  past: [],
  future: [],
  mode: 'design',
  view: 'hero',
  viewNonce: 0,
  fitNonce: 0,
  selectedId: null,
  isolatedId: null,
  scope: 'span',
  keepSlots: true,
  stationY: 0,
  pose: 'corner',
  guide: false,
  inspectorOpen: false,
  toolsOpen: true,
  quiet: false,
  speedKmh: 180,
  rho: RHO_ISA,
  panels: 192,
  section: EMPTY_SECTION,
  rake: DEFAULT_RAKE,
  playing: true,
  probe: null,
  pins: { A: null, B: null },
  saveStatus: 'loading',
  versions: [],
  notice: null,
}));

export const get = useStore.getState;
export const set = useStore.setState;

/** The geometry on screen: the draft during a gesture, otherwise the committed document. */
export const shownDoc = (s: State): DesignDocument => s.draft ?? s.doc;

const evaluated = new WeakMap<object, EvaluatedAssembly>();
export function evaluatedOf(doc: DesignDocument): EvaluatedAssembly {
  let ev = evaluated.get(doc.assembly);
  if (!ev) { ev = evaluateAssembly(doc.assembly); evaluated.set(doc.assembly, ev); }
  return ev;
}
