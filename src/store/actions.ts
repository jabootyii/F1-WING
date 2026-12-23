import type { DesignDocument, PoseName } from '../model/document';
import { get, set, type Mode, type PinSlot, type ViewName } from './store';
import { installedSeedDocument } from '../model/seed';
import { clamp } from '../model/commands';

const HISTORY = 200;
let noticeId = 0;

export const notify = (text: string, tone: 'info' | 'warning' = 'info'): void => set({ notice: { text, tone, id: ++noticeId } });

/** One undo step. Identical documents are ignored so empty gestures leave no trace. */
export function commit(doc: DesignDocument): void {
  const s = get();
  if (doc === s.doc) { if (s.draft) set({ draft: null, gestureLabel: '' }); return; }
  set({ doc, draft: null, gestureLabel: '', past: [...s.past, s.doc].slice(-HISTORY), future: [] });
}
export const edit = (fn: (d: DesignDocument) => DesignDocument): void => commit(fn(get().doc));

export const beginGesture = (label: string): void => set({ draft: get().doc, gestureLabel: label });
export function updateGesture(fn: (base: DesignDocument) => DesignDocument): void {
  if (get().draft) set({ draft: fn(get().doc) });
}
export function commitGesture(): void { const d = get().draft; if (d) commit(d); }
export function cancelGesture(): void { if (get().draft) set({ draft: null, gestureLabel: '' }); }

export function undo(): void {
  const s = get();
  if (s.draft) { cancelGesture(); return; }
  const doc = s.past[s.past.length - 1];
  if (doc) set({ doc, past: s.past.slice(0, -1), future: [s.doc, ...s.future] });
}
export function redo(): void {
  const s = get();
  if (s.draft) return;
  const doc = s.future[0];
  if (doc) set({ doc, past: [...s.past, s.doc], future: s.future.slice(1) });
}

export function select(id: string | null): void {
  const s = get();
  if (id === s.selectedId) return;
  set({ selectedId: id, ...(id && s.mode === 'design' ? { inspectorOpen: true } : {}) });
}
export const isolate = (id: string | null): void => set({ isolatedId: id, ...(id ? { selectedId: id, inspectorOpen: true } : {}), fitNonce: get().fitNonce + 1 });

export function setMode(mode: Mode): void {
  const s = get();
  if (mode === s.mode) return;
  cancelGesture();
  set({ mode, isolatedId: null, probe: null, inspectorOpen: mode === 'design' ? s.selectedId !== null : true });
}
export const setView = (view: ViewName): void => {
  if (get().mode !== 'design') setMode('design');
  set({ view, viewNonce: get().viewNonce + 1 });
};
export const fit = (): void => set({ fitNonce: get().fitNonce + 1 });
export const setPose = (pose: PoseName): void => { cancelGesture(); set({ pose, probe: null }); };
export const setStation = (y: number): void => {
  if (Number.isFinite(y)) set({ stationY: Math.round(clamp(y, -565, 565)), probe: null });
};
export const setSpeed = (kmh: number): void => { if (Number.isFinite(kmh)) set({ speedKmh: clamp(kmh, 0, 380) }); };

export function pin(slot: PinSlot): void {
  const s = get();
  const { result, status } = s.section;
  if (!result || status !== 'ready' || s.speedKmh === 0) { notify('Solve the section before pinning it.', 'warning'); return; }
  set({ pins: { ...s.pins, [slot]: { slot, doc: s.doc, result, speedKmh: s.speedKmh, rho: s.rho, pinnedAt: Date.now() } } });
  notify(`Pinned as ${slot}`);
}
export const unpin = (slot: PinSlot): void => set({ pins: { ...get().pins, [slot]: null } });

/** Bring a pinned design back as the working revision. This is one undo step. */
export function restorePin(slot: PinSlot): void {
  const p = get().pins[slot];
  if (!p) return;
  commit(p.doc);
  set({ stationY: p.result.manifest.stationY, pose: p.result.manifest.pose, speedKmh: p.speedKmh });
  setMode('section');
  notify(`${slot} is now the working design`);
}

export function loadDocument(doc: DesignDocument): void { commit(doc); set({ selectedId: null, isolatedId: null }); }
export const newFromSeed = (): void => loadDocument(installedSeedDocument());
