import { isWingElement, findPart, wingStations, type DesignDocument, type PoseName } from '../model/document';
import { get, set, type Mode, type Notice, type PinSlot, type Tool, type ViewName } from './store';
import { installedSeedDocument } from '../model/seed';
import { clamp, sameY } from '../model/commands';
import type { AddResult } from '../model/construct';
import { cutOf } from './derived';

const HISTORY = 200;
let noticeId = 0;

export const notify = (text: string, tone: 'info' | 'warning' = 'info', action?: Notice['action']): void => set({ notice: { text, tone, id: ++noticeId, action } });
export const learn = (id: string): void => { if (!get().learned.includes(id)) set({ learned: [...get().learned, id] }); };

/** Selection, station and region that no longer exist in a document are dropped. */
function valid(doc: DesignDocument): Partial<ReturnType<typeof get>> {
  const s = get();
  const ys = wingStations(doc.assembly);
  const reach = Math.floor(doc.assembly.halfSpan) - 10;
  return {
    ...(s.selectedId && !findPart(doc, s.selectedId) ? { selectedId: null } : {}),
    ...(s.isolatedId && !findPart(doc, s.isolatedId) ? { isolatedId: null } : {}),
    ...(!ys.some((y) => sameY(y, s.editY)) ? { editY: ys.reduce((a, b) => (Math.abs(b - s.editY) < Math.abs(a - s.editY) ? b : a), ys[0] ?? 0) } : {}),
    ...(Math.abs(s.stationY) > reach ? { stationY: clamp(s.stationY, -reach, reach) } : {}),
  };
}

/** One undo step. Identical documents are ignored so empty gestures leave no trace. */
export function commit(doc: DesignDocument): void {
  const s = get();
  if (doc === s.doc) { if (s.draft) set({ draft: null, gestureLabel: '' }); return; }
  set({ doc, draft: null, gestureLabel: '', past: [...s.past, s.doc].slice(-HISTORY), future: [], scrub: null, ...valid(doc) });
}
export const edit = (fn: (d: DesignDocument) => DesignDocument): void => commit(fn(get().doc));

export const beginGesture = (label: string): void => set({ draft: get().doc, gestureLabel: label });
export function updateGesture(fn: (base: DesignDocument) => DesignDocument): void {
  if (get().draft) set({ draft: fn(get().doc) });
}
export function commitGesture(): void { const d = get().draft; if (d) { if (d !== get().doc) learn('drag'); commit(d); } }
export function cancelGesture(): void { if (get().draft) set({ draft: null, gestureLabel: '' }); }

export function undo(): void {
  const s = get();
  if (s.draft) { cancelGesture(); return; }
  const doc = s.past[s.past.length - 1];
  if (doc) set({ doc, past: s.past.slice(0, -1), future: [s.doc, ...s.future], scrub: null, ...valid(doc) });
}
export function redo(): void {
  const s = get();
  if (s.draft) return;
  const doc = s.future[0];
  if (doc) set({ doc, past: [...s.past, s.doc], future: s.future.slice(1), scrub: null, ...valid(doc) });
}

export function select(id: string | null): void {
  const s = get();
  if (id) learn('select');
  if (id === s.selectedId) return;
  set({ selectedId: id, ...(id && s.mode === 'design' ? { inspectorOpen: true } : {}) });
}
export const isolate = (id: string | null): void => set({ isolatedId: id, ...(id ? { selectedId: id, inspectorOpen: true } : {}), fitNonce: get().fitNonce + 1 });

export function setMode(mode: Mode): void {
  const s = get();
  if (mode === s.mode) return;
  cancelGesture();
  set({ mode, isolatedId: null, probe: null, scrub: null, overlay: null, inspectorOpen: mode === 'design' ? s.selectedId !== null || s.tool !== 'shape' : mode !== 'tunnel' });
  if (mode === 'tunnel') openPlane();
}
/** The plane opens at the station in use. If a mount stands there, it moves to the nearest clean cut and says so. */
function openPlane(): void {
  const { doc, stationY, pose } = get();
  if (!doc.assembly.elementOrder.length) return;
  const { cut } = cutOf(doc, stationY, pose);
  if (cut.ok || cut.nearestCleanY === null) return;
  setStation(cut.nearestCleanY);
  notify(`Y ${stationY} mm runs through hardware. The plane is at the nearest clean cut.`);
}
export const setView = (view: ViewName): void => {
  if (get().mode !== 'design') setMode('design');
  set({ view, viewNonce: get().viewNonce + 1 });
};
export const fit = (): void => set({ fitNonce: get().fitNonce + 1 });

/** Open a workspace tool with a sensible selection and view. Nothing about the design changes. */
export function setTool(tool: Tool): void {
  const s = get();
  cancelGesture();
  if (s.mode !== 'design') setMode('design');
  const order = s.doc.assembly.elementOrder;
  const chosen = s.selectedId ? findPart(s.doc, s.selectedId) : undefined;
  const element = chosen && isWingElement(chosen) ? chosen.id : order[0] ?? null;
  set({
    tool, scrub: null, sketch: false, region: null, overlay: null,
    ...(tool === 'section' && element ? { selectedId: element } : {}),
    ...(tool === 'span' && element ? { selectedId: element } : {}),
    ...(tool === 'mechanism' ? { selectedId: null } : {}),
    ...(tool === 'shape' && s.scope === 'station' ? { scope: 'span' as const } : {}),
    inspectorOpen: tool === 'shape' ? s.inspectorOpen : true,
  });
  if (tool === 'span') setView(s.view === 'top' ? 'top' : 'rear');
  else if (tool === 'mechanism') setView('side');
  else if (tool !== s.tool && (s.tool === 'span' || s.tool === 'mechanism') && s.view !== 'hero') setView('hero');
}

export const setPose = (pose: PoseName): void => {
  cancelGesture();
  if (pose !== get().pose) learn('pose');
  set({ pose, probe: null, scrub: null });
};
/** Preview a place in the travel. The two ends are the solved positions themselves. */
export const setScrub = (scrub: number | null): void => {
  if (scrub === null) set({ scrub: null });
  else if (scrub <= 0 || scrub >= 1) { if (get().pose !== (scrub <= 0 ? 'corner' : 'straight')) learn('pose'); set({ scrub: null, pose: scrub <= 0 ? 'corner' : 'straight', probe: null }); }
  else set({ scrub });
};
export const setStation = (y: number): void => {
  const reach = Math.floor(get().doc.assembly.halfSpan) - 10;
  if (Number.isFinite(y)) set({ stationY: Math.round(clamp(y, -reach, reach)), probe: null });
};
export const setSpeed = (kmh: number): void => { if (Number.isFinite(kmh)) set({ speedKmh: clamp(kmh, 0, 380) }); };

/** Commit a construction step, select what it made and pass on any message. */
export function build(r: AddResult, label?: string): boolean {
  if (r.doc === get().doc) { if (r.message) notify(r.message, 'warning'); return false; }
  commit(r.doc);
  set({ selectedId: r.id, isolatedId: null, ...(r.id ? { inspectorOpen: true } : {}) });
  if (r.message ?? label) notify((r.message ?? label) as string);
  return true;
}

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
