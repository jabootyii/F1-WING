import { SectionClient, SolveFailure, StaleResponse } from '../solver/client';
import { composeResult, planSection } from '../solver/section';
import type { FieldWindow } from '../solver/field';
import { db } from '../persistence/db';
import { parseDesign, parseDesignText, serialiseDesign } from '../model/schema';
import { BRAND } from '../config/brand';
import { EMPTY_SECTION, evaluatedOf, get, set, useStore, type Pin, type State, type Version } from './store';
import { loadDocument, notify } from './actions';
import { clamp } from '../model/commands';
import { hashJson } from '../core/hash';
import { pressureCsv } from '../solver/table';
import { SOLVER } from '../solver/protocol';

/** Display window for the field and the tracers. The flow itself is unbounded. */
export const FIELD_WINDOW: FieldWindow = { x0: -90, x1: 930, z0: 470, z1: 1110 };

export const client = new SectionClient(new Worker(new URL('../solver/worker.ts', import.meta.url), { type: 'module' }) as never);

const wantsSolve = (s: State) => s.mode === 'section';

/** Serial pump: at most one job in flight, and only the newest request waits behind it. */
function pump(job: () => Promise<void>): () => void {
  let running = false;
  let queued = false;
  const run = async () => {
    if (running) { queued = true; return; }
    running = true;
    try { await job(); } finally {
      running = false;
      if (queued) { queued = false; void run(); }
    }
  };
  return () => void run();
}

export const rakeSeeds = (s: Pick<State, 'rake'>): [number, number][] =>
  Array.from({ length: s.rake.count }, (_, i) => [s.rake.x, s.rake.z + s.rake.height * (i / Math.max(1, s.rake.count - 1) - 0.5)]);

const solveNow = pump(async () => {
  const s = get();
  if (!wantsSolve(s) || s.draft) return;
  const { doc, stationY, pose, panels } = s;
  const current = () => { const q = get(); return q.doc === doc && !q.draft && q.stationY === stationY && q.pose === pose && q.panels === panels; };
  try {
    const ev = evaluatedOf(doc);
    const plan = planSection(ev, stationY, pose, panels);
    if (!plan.ok) {
      client.invalidate();
      set({ section: { ...EMPTY_SECTION, status: 'rejected', message: plan.reason, nearestCleanY: plan.nearestCleanY }, probe: null });
      return;
    }
    const { request } = plan;
    set((q) => ({ section: { ...q.section, status: 'solving', field: null, lines: null, message: '' } }));
    const solved = await client.solve(request);
    if (!current()) return;
    const result = composeResult(solved, request, doc, ev);
    set({ section: { status: 'ready', result, field: client.cachedField(request.key) ?? null, lines: null, message: '', nearestCleanY: null } });
    const lines = await client.lines(request.key, FIELD_WINDOW, rakeSeeds(get()));
    if (!current()) return;
    set((q) => ({ section: { ...q.section, lines } }));
    const field = await client.field(request.key, FIELD_WINDOW);
    if (!current()) return;
    set((q) => ({ section: { ...q.section, field } }));
  } catch (e) {
    if (e instanceof StaleResponse) return;
    if (!current()) return;
    const message = e instanceof Error ? e.message : String(e);
    set({ section: { ...EMPTY_SECTION, status: e instanceof SolveFailure && e.code !== 'internal' ? 'rejected' : 'error', message } });
  }
});

const retrace = pump(async () => {
  const { section } = get();
  if (section.status !== 'ready' || !section.result) return;
  const key = section.result.key;
  try {
    const lines = await client.lines(key, FIELD_WINDOW, rakeSeeds(get()));
    if (get().section.result?.key === key && get().section.status === 'ready') set((q) => ({ section: { ...q.section, lines } }));
  } catch (e) { if (!(e instanceof StaleResponse)) throw e; }
});

/* --------------------------------------------------------------- autosave */

let saveTimer: ReturnType<typeof setTimeout> | undefined;
async function saveNow(): Promise<void> {
  const s = get();
  try {
    await db.put('kv', 'current', { doc: s.doc, session: { stationY: s.stationY, pose: s.pose, speedKmh: s.speedKmh, panels: s.panels, keepSlots: s.keepSlots, savedAt: Date.now() } });
    if (get().doc === s.doc) set({ saveStatus: 'saved' });
  } catch { set({ saveStatus: 'error' }); }
}

export async function saveVersion(name?: string): Promise<void> {
  const { doc } = get();
  const v: Version = {
    id: crypto.randomUUID(), name: (name ?? '').trim() || `${doc.name}, ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
    savedAt: Date.now(), designHash: hashJson(doc.assembly), doc,
  };
  try {
    await db.put('versions', v.id, v);
    set((s) => ({ versions: [v, ...s.versions] }));
    notify('Version saved');
  } catch { notify('The version could not be saved in this browser.', 'warning'); }
}
export async function deleteVersion(id: string): Promise<void> {
  await db.remove('versions', id);
  set((s) => ({ versions: s.versions.filter((v) => v.id !== id) }));
}

function download(text: string, type: string, name: string, suffix: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name.replace(/[^\w.-]+/g, '-').replace(/^-|-$/g, '') || 'design'}${suffix}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export const exportDesign = (): void => download(serialiseDesign(get().doc), 'application/json', get().doc.name, BRAND.documentFileSuffix);
export function exportPressure(): void {
  const s = get();
  const r = s.section.result;
  if (r && s.section.status === 'ready' && s.speedKmh > 0) download(pressureCsv(r, s), 'text/csv', `${s.doc.name}-Y${s.stationY}-${s.pose}`, '.cp.csv');
}
export async function importDesign(file: File): Promise<void> {
  try {
    loadDocument(parseDesignText(await file.text()));
    notify(`Opened ${file.name}`);
  } catch (e) { notify(e instanceof Error ? `Not opened. ${e.message}` : 'Not opened.', 'warning'); }
}

/* ----------------------------------------------------------------- wiring */

let started = false;
export async function startEffects(): Promise<void> {
  if (started) return;
  started = true;
  try {
    const stored = await db.get<{ doc: unknown; session?: Partial<State> }>('kv', 'current');
    if (stored) {
      const q = stored.session ?? {};
      set({
        doc: parseDesign(stored.doc),
        ...(typeof q.stationY === 'number' ? { stationY: clamp(q.stationY, -565, 565) } : {}),
        ...(q.pose === 'straight' || q.pose === 'corner' ? { pose: q.pose } : {}),
        ...(typeof q.speedKmh === 'number' ? { speedKmh: clamp(q.speedKmh, 0, 380) } : {}),
        ...(q.panels === 128 || q.panels === 192 || q.panels === 256 ? { panels: q.panels } : {}),
        ...(typeof q.keepSlots === 'boolean' ? { keepSlots: q.keepSlots } : {}),
      });
    }
    const versions = (await db.all<Version>('versions')).filter((v) => { try { parseDesign(v.doc); return true; } catch { return false; } });
    // A result from another solver version is not comparable, so it is not restored.
    const pins = (await db.all<Pin>('pins')).filter((p) => p.result?.manifest?.solverVersion === SOLVER.version);
    set({
      saveStatus: 'saved',
      versions: versions.sort((a, b) => b.savedAt - a.savedAt),
      pins: { A: pins.find((p) => p.slot === 'A') ?? null, B: pins.find((p) => p.slot === 'B') ?? null },
    });
  } catch { set({ saveStatus: 'error' }); }

  useStore.subscribe((s, p) => {
    if (s.draft !== p.draft && s.draft && s.draft !== s.doc && s.section.status !== 'stale' && s.section.result) {
      // The shape on screen no longer matches the solution: drop the field at once.
      client.invalidate();
      set({ section: { ...s.section, status: 'stale', field: null, lines: null }, probe: null });
      return;
    }
    const inputs = s.doc !== p.doc || s.stationY !== p.stationY || s.pose !== p.pose || s.panels !== p.panels
      || (p.draft !== null && s.draft === null) || (s.mode !== p.mode && wantsSolve(s));
    if (inputs) {
      if (s.section.result && s.section.status !== 'stale' && s.mode === p.mode) {
        client.invalidate();
        set({ section: { ...s.section, status: 'stale', field: null, lines: null } });
      }
      if (wantsSolve(s)) solveNow();
    }
    if (s.rake !== p.rake) retrace();
    if (s.doc !== p.doc || s.stationY !== p.stationY || s.pose !== p.pose || s.speedKmh !== p.speedKmh || s.panels !== p.panels || s.keepSlots !== p.keepSlots) {
      if (s.saveStatus === 'saved') set({ saveStatus: 'saving' });
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => void saveNow(), 350);
    }
    for (const slot of ['A', 'B'] as const)
      if (s.pins[slot] !== p.pins[slot]) void (s.pins[slot] ? db.put('pins', slot, s.pins[slot]) : db.remove('pins', slot)).catch(() => notify('Pins could not be stored in this browser.', 'warning'));
  });
}
