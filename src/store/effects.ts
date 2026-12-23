import { SectionClient, SolveFailure, StaleResponse } from '../solver/client';
import { composeResult, planSection, type SectionResult } from '../solver/section';
import type { FieldWindow } from '../solver/field';
import { db } from '../persistence/db';
import { openLast, listProjects } from '../persistence/projects';
import { profileBox } from '../model/construct';
import { planLevels, type PlaneWindow } from '../field/levels';
import { findPart, type DesignDocument } from '../model/document';
import { installedSeedDocument } from '../model/seed';
import { SOLVER } from '../solver/protocol';
import { EMPTY_SECTION, evaluatedOf, get, set, useStore, type Pin, type State } from './store';
import { notify } from './actions';
import { adopt, queueSave, refreshProjects } from './projects';

/** Display window for the field and the tracers. The flow itself is unbounded. */
export const FIELD_WINDOW: FieldWindow = { x0: -90, x1: 930, z0: 470, z1: 1110 };

const windows = new WeakMap<object, FieldWindow>();
/** The standard window, moved only when a design does not sit inside it. */
export function windowOf(doc: DesignDocument): FieldWindow {
  let w = windows.get(doc.assembly);
  if (!w) {
    const b = profileBox(doc, 0);
    const F = FIELD_WINDOW;
    w = !b || (b.x0 > F.x0 + 150 && b.x1 < F.x1 - 150 && b.z0 > F.z0 + 120 && b.z1 < F.z1 - 120) ? F
      : { x0: Math.min(F.x0, b.x0 - 240), x1: Math.max(F.x1, b.x1 + 280), z0: Math.min(F.z0, b.z0 - 260), z1: Math.max(F.z1, b.z1 + 260) };
    windows.set(doc.assembly, w);
  }
  return w;
}

const planes = new WeakMap<object, PlaneWindow>();
/** The tunnel plane: 16 by 9, with the wing near its upstream third. The same for both positions and every station. */
export function tunnelWindow(doc: DesignDocument): PlaneWindow {
  let w = planes.get(doc.assembly);
  if (!w) {
    const boxes = [0, doc.assembly.halfSpan * 0.9].map((y) => profileBox(doc, y)).filter((b) => b !== null);
    const [x0, x1] = [Math.min(...boxes.map((b) => b.x0), 185), Math.max(...boxes.map((b) => b.x1), 200)];
    const [z0, z1] = [Math.min(...boxes.map((b) => b.z0), 742), Math.max(...boxes.map((b) => b.z1), 780)];
    const width = Math.max(1600, 3.7 * (x1 - x0), 4 * (z1 - z0));
    const height = (width * 9) / 16;
    const left = (x0 + x1) / 2 - width / 3 + 20;
    const low = (z0 + z1) / 2 - height * 0.47;
    w = { x0: left, x1: left + width, z0: low, z1: low + height };
    planes.set(doc.assembly, w);
  }
  return w;
}

export const client = new SectionClient(new Worker(new URL('../solver/worker.ts', import.meta.url), { type: 'module' }) as never);

/** Loads are live in both workspaces. Streamlines and the field are drawn only in Section. */
const wantsSolve = (s: State) => s.mode !== 'compare';
const wantsField = (s: State) => s.mode === 'section';
const wantsPlane = (s: State) => s.mode === 'tunnel' && s.tunnel.source === 'steady' && s.speedKmh > 0;
/** Quiet time after a design edit before the solver starts, ms. */
const SETTLE = 220;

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

/** Every load solved in this session, by exact design and conditions. Used to show the other position's value. */
const known = new WeakMap<object, Map<string, SectionResult>>();
const tag = (y: number, pose: string, panels: number) => `${y}|${pose}|${panels}`;
export const knownResult = (doc: DesignDocument, y: number, pose: string, panels: number): SectionResult | null => known.get(doc.assembly)?.get(tag(y, pose, panels)) ?? null;
export function remember(doc: DesignDocument, r: SectionResult): void {
  let m = known.get(doc.assembly);
  if (!m) { m = new Map(); known.set(doc.assembly, m); }
  if (m.size > 40) m.clear();
  m.set(tag(r.manifest.stationY, r.manifest.pose, r.manifest.panelsPerContour), r);
}

/** Solver reasons name parts by id. The person sees the names they gave them, and what to do. */
export function explain(e: unknown, doc: DesignDocument): string {
  let text = e instanceof Error ? e.message : String(e);
  if (!(e instanceof SolveFailure)) return text;
  for (const id of [...doc.assembly.elementOrder].sort((a, b) => b.length - a.length)) text = text.replace(new RegExp(`(^|[^\\w-])${id}(?![\\w-])`, 'g'), (_m, before: string) => before + (findPart(doc, id)?.name ?? id));
  if (e.code === 'intersection') text = `${text} at this cut, so there is no flow between them to solve. Move one away or undo.`;
  if (e.code === 'self-intersection') text = `${text}. Increase its thickness or undo.`;
  return text;
}

export const rakeSeeds = (rake: State['rake']): [number, number][] =>
  Array.from({ length: rake.count }, (_, i) => [rake.x, rake.z + rake.height * (i / Math.max(1, rake.count - 1) - 0.5)]);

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
    let result: SectionResult | null = s.section.status === 'ready' && s.section.result?.key === request.key && s.section.result.manifest.designHash === ev.designHash && s.section.result.manifest.pose === pose ? s.section.result : null;
    if (!result) {
      // Whatever was on screen belongs to another shape or position, so it goes before the solve starts.
      set({ section: { ...EMPTY_SECTION, status: 'solving' }, probe: null });
      const solved = await client.solve(request);
      if (!current()) return;
      result = composeResult(solved, request, doc, ev);
      remember(doc, result);
      set({ section: { status: 'ready', result, field: client.cachedField(request.key) ?? null, lines: null, plane: null, planeDone: false, message: '', nearestCleanY: null } });
    }
    if (wantsPlane(get())) {
      if (get().section.planeDone) return;
      // The worker keeps a limited number of solutions. This is immediate when it still has this one.
      await client.solve(request);
      if (!current()) return;
      const box = tunnelWindow(doc);
      const specs = planLevels(result.solution.contours, box, Math.min(Infinity, ...result.gaps.map((g) => g.gap)));
      await client.plane(request.key, `${request.key}|${JSON.stringify(specs)}`, specs, (plane, planeDone) => {
        if (current()) set((q) => ({ section: { ...q.section, plane, planeDone } }));
      });
      return;
    }
    if (!wantsField(get())) return;
    const box = windowOf(doc);
    if (!get().section.lines) {
      const lines = await client.lines(request.key, box, rakeSeeds(get().rake));
      if (!current()) return;
      set((q) => ({ section: { ...q.section, lines } }));
    }
    if (!get().section.field) {
      const field = await client.field(request.key, box);
      if (!current()) return;
      set((q) => ({ section: { ...q.section, field } }));
    }
  } catch (e) {
    if (e instanceof StaleResponse) return;
    if (!current()) return;
    const message = explain(e, doc);
    set({ section: { ...EMPTY_SECTION, status: e instanceof SolveFailure && e.code !== 'internal' ? 'rejected' : 'error', message } });
  }
});

let settle: ReturnType<typeof setTimeout> | undefined;
const solveSoon = (wait: number): void => { clearTimeout(settle); if (wait <= 0) solveNow(); else settle = setTimeout(solveNow, wait); };
/** Try again after a solver error. */
export const resolve = (): void => solveSoon(0);

const retrace = pump(async () => {
  const { section, doc } = get();
  if (section.status !== 'ready' || !section.result || !wantsField(get())) return;
  const key = section.result.key;
  try {
    const lines = await client.lines(key, windowOf(doc), rakeSeeds(get().rake));
    if (get().section.result?.key === key && get().section.status === 'ready') set((q) => ({ section: { ...q.section, lines } }));
  } catch (e) { if (!(e instanceof StaleResponse)) throw e; }
});

/* ----------------------------------------------------------------- wiring */

let started = false;
export async function startEffects(): Promise<void> {
  if (started) return;
  started = true;
  try {
    const opened = await openLast(installedSeedDocument);
    adopt(opened.project, opened.legacyOwner);
    const learned = await db.get<string[]>('kv', 'learned');
    // A result from another solver version is not comparable, so it is not restored.
    const pins = (await db.all<Pin>('pins')).filter((p) => p.result?.manifest?.solverVersion === SOLVER.version && p.doc?.schema === get().doc.schema);
    set({
      saveStatus: 'saved', learned: Array.isArray(learned) ? learned : [], projects: await listProjects(),
      pins: { A: pins.find((p) => p.slot === 'A') ?? null, B: pins.find((p) => p.slot === 'B') ?? null },
    });
    await refreshProjects();
    if (opened.note) notify(opened.note);
  } catch (e) { set({ saveStatus: 'error', saveProblem: e instanceof Error && e.message ? e.message : 'This browser does not allow local storage here.' }); }

  useStore.subscribe((s, p) => {
    if (s.draft !== p.draft && s.draft && s.draft !== s.doc && s.section.status !== 'stale' && (s.section.result || s.section.status === 'solving')) {
      // The shape on screen no longer matches the solution: drop the field at once.
      client.invalidate();
      set({ section: { ...s.section, status: 'stale', field: null, lines: null, plane: null, planeDone: false }, probe: null });
      return;
    }
    const moved = s.doc !== p.doc || (p.draft !== null && s.draft === null);
    const inputs = moved || s.stationY !== p.stationY || s.pose !== p.pose || s.panels !== p.panels || (s.mode !== p.mode && wantsSolve(s)) || (wantsPlane(s) && !wantsPlane(p));
    // A plane nobody looks at any more is not worth finishing.
    if (wantsPlane(p) && !wantsPlane(s)) client.cancelPlane();
    if (inputs) {
      const same = !moved && s.stationY === p.stationY && s.pose === p.pose && s.panels === p.panels;
      if (!same && s.section.status !== 'stale' && s.section.status !== 'idle') {
        client.invalidate();
        set({ section: { ...s.section, status: 'stale', field: null, lines: null, plane: null, planeDone: false }, probe: null });
      }
      if (wantsSolve(s)) solveSoon(moved && s.mode === 'design' ? SETTLE : 0);
    }
    if (s.rake !== p.rake) retrace();
    if (s.project?.id === p.project?.id && (s.doc !== p.doc || s.stationY !== p.stationY || s.pose !== p.pose || s.speedKmh !== p.speedKmh || s.panels !== p.panels || s.keepSlots !== p.keepSlots)) queueSave();
    if (s.doc !== p.doc && s.compare.cases && !s.compare.outdated) set({ compare: { ...s.compare, outdated: true } });
    if (s.learned !== p.learned) void db.put('kv', 'learned', s.learned).catch(() => undefined);
    for (const slot of ['A', 'B'] as const)
      if (s.pins[slot] !== p.pins[slot]) void (s.pins[slot] ? db.put('pins', slot, s.pins[slot]) : db.remove('pins', slot)).catch(() => notify('Pins could not be stored in this browser.', 'warning'));
  });
  solveNow();
}
