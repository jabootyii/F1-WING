import type { DesignDocument, PoseName } from '../model/document';
import { poseAngle } from '../geometry/motion';
import { StaleResponse } from '../solver/client';
import { composeResult, planSection } from '../solver/section';
import type { FieldWindow } from '../solver/field';
import { client, rakeSeeds, remember, windowOf } from './effects';
import { evaluatedOf, get, set, type CompareCase, type CompareState, type CompareTab } from './store';
import { learn, setMode } from './actions';

/**
 * Side-by-side comparison. Both sides are frozen before anything is solved, and both are seeded and
 * drawn with the same settings. Modes and revisions share one set of conditions. Pinned results bring
 * their own, and the panel lists any that differ.
 */
type Conditions = Pick<CompareCase, 'stationY' | 'speedKmh' | 'rho' | 'panels'>;
const side = (key: 'left' | 'right', label: string, detail: string, doc: DesignDocument, pose: PoseName, c: Conditions): CompareCase =>
  ({ key, label, detail, doc, pose, stationY: c.stationY, speedKmh: c.speedKmh, rho: c.rho, panels: c.panels, result: null, field: null, lines: null, problem: null });

export const caseWindow = (cases: readonly CompareCase[]): FieldWindow => {
  const [a, b] = cases.map((c) => windowOf(c.doc));
  return { x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), z0: Math.min(a.z0, b.z0), z1: Math.max(a.z1, b.z1) };
};

let run = 0;
async function solve(cases: [CompareCase, CompareCase]): Promise<void> {
  const mine = ++run;
  client.invalidate('compare');
  const { rake } = get();
  set((s) => ({ compare: { ...s.compare, rake, cases, status: 'solving', outdated: false }, probe: null }));
  const live = () => mine === run && get().compare.cases !== null;
  const patch = (key: CompareCase['key'], p: Partial<CompareCase>) =>
    set((q) => ({ compare: { ...q.compare, cases: q.compare.cases && (q.compare.cases.map((c) => (c.key === key ? { ...c, ...p } : c)) as [CompareCase, CompareCase]) } }));
  const box = caseWindow(cases);
  const keys: Partial<Record<CompareCase['key'], string>> = {};
  try {
    for (const c of cases) {
      const ev = evaluatedOf(c.doc);
      const plan = planSection(ev, c.stationY, c.pose, c.panels);
      if (!plan.ok) { patch(c.key, { problem: plan.reason }); continue; }
      try {
        const solved = await client.solve(plan.request, 'compare');
        if (!live()) return;
        keys[c.key] = plan.request.key;
        const result = composeResult(solved, plan.request, c.doc, ev);
        remember(c.doc, result);
        patch(c.key, { result });
      } catch (e) { if (e instanceof StaleResponse) return; if (!live()) return; patch(c.key, { problem: e instanceof Error ? e.message : String(e) }); }
    }
    const seeds = rakeSeeds(rake);
    for (const c of cases) { const key = keys[c.key]; if (!key || c.speedKmh === 0) continue; const lines = await client.lines(key, box, seeds, 'compare'); if (!live()) return; patch(c.key, { lines }); }
    for (const c of cases) { const key = keys[c.key]; if (!key || c.speedKmh === 0) continue; const field = await client.field(key, box, 'compare'); if (!live()) return; patch(c.key, { field }); }
    if (live()) set((q) => ({ compare: { ...q.compare, status: 'ready' } }));
  } catch (e) { if (!(e instanceof StaleResponse)) throw e; }
}

export const angleText = (v: number): string => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(1).replace(/\.0$/, '')}°`;

function modeCases(): [CompareCase, CompareCase] {
  const s = get();
  const m = s.doc.assembly.motion;
  return [
    side('left', 'Corner', `Moving flaps at ${angleText(poseAngle(m, 'corner'))}`, s.doc, 'corner', s),
    side('right', 'Straight', `Moving flaps at ${angleText(poseAngle(m, 'straight'))}`, s.doc, 'straight', s),
  ];
}

export function revisionOf(ref: string): { name: string; doc: DesignDocument } | null {
  const s = get();
  if (ref === 'current') return { name: `${s.doc.name}, now`, doc: s.doc };
  const cut = ref.indexOf(':');
  const [kind, id] = [ref.slice(0, cut), ref.slice(cut + 1)];
  if (kind === 'version') { const v = s.versions.find((q) => q.id === id); return v ? { name: v.kind === 'auto' ? `Recovery point, ${new Date(v.savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : v.name, doc: v.doc } : null; }
  const p = s.projects.find((q) => q.id === id);
  return p?.doc ? { name: p.name, doc: p.doc } : null;
}

function revisionCases(): [CompareCase, CompareCase] | null {
  const s = get();
  const [a, b] = s.compare.refs.map(revisionOf);
  if (!a || !b || !a.doc.assembly.elementOrder.length || !b.doc.assembly.elementOrder.length) return null;
  const pose = s.compare.refPose;
  const label = pose === 'corner' ? 'Corner' : 'Straight';
  return [side('left', a.name, label, a.doc, pose, s), side('right', b.name, label, b.doc, pose, s)];
}

function pinCases(): [CompareCase, CompareCase] | null {
  const { A, B } = get().pins;
  if (!A || !B) return null;
  const make = (key: 'left' | 'right', p: typeof A) => {
    const m = p.result.manifest;
    return side(key, p.slot, `${m.pose === 'corner' ? 'Corner' : 'Straight'}, Y ${m.stationY} mm, ${p.speedKmh} km/h`, p.doc, m.pose, { stationY: m.stationY, speedKmh: p.speedKmh, rho: p.rho, panels: m.panelsPerContour });
  };
  return [make('left', A), make('right', B)];
}

const open = (tab: CompareTab, cases: [CompareCase, CompareCase] | null, more: Partial<CompareState> = {}): void => {
  run++;
  client.invalidate('compare');
  set((s) => ({ compare: { ...s.compare, ...more, tab, cases: null, status: 'idle' }, probe: null }));
  setMode('compare');
  if (cases) void solve(cases);
};

/** Freeze the design and conditions as they are now and solve both endpoints. */
export function compareModes(): void { learn('compare'); open('modes', modeCases()); }

export function compareRevisions(change: Partial<Pick<CompareState, 'refs' | 'refPose'>> = {}): void {
  const s = get();
  let refs = change.refs ?? s.compare.refs;
  // Start with something worth comparing: the newest saved version, or another design, against the working one.
  if (!change.refs && refs[0] === refs[1]) {
    const v = s.versions.find((q) => q.kind !== 'auto') ?? s.versions[0];
    const p = s.projects.find((q) => q.id !== s.project?.id && q.doc?.assembly.elementOrder.length);
    refs = [v ? `version:${v.id}` : p ? `project:${p.id}` : 'current', 'current'];
  }
  set({ compare: { ...s.compare, refs, refPose: change.refPose ?? s.compare.refPose } });
  open('revisions', revisionCases());
}
export const comparePins = (): void => open('pins', pinCases());
export const showCompare = (tab: CompareTab): void => (tab === 'modes' ? compareModes : tab === 'revisions' ? () => compareRevisions() : comparePins)();
export const refreshCompare = (): void => showCompare(get().compare.tab);
