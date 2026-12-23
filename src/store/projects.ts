import type { DesignDocument } from '../model/document';
import { parseDesignText } from '../model/schema';
import { rename } from '../model/commands';
import { profileBox } from '../model/construct';
import { startFrom, templateOf } from '../model/templates';
import {
  addVersion, createProject, listProjects, listVersions, loadProject, removeProject, removeVersion, restoreProject, saveProject, setCurrent,
  type Project, type Session,
} from '../persistence/projects';
import { hashJson } from '../core/hash';
import { DEFAULT_RAKE, EMPTY_SECTION, get, set } from './store';
import { commit, notify } from './actions';
import { clamp } from '../model/commands';

/** Undo history of each project opened in this session, so switching back keeps it. */
const histories = new Map<string, { past: DesignDocument[]; future: DesignDocument[] }>();

const session = (): Session => { const s = get(); return { stationY: s.stationY, pose: s.pose, speedKmh: s.speedKmh, panels: s.panels, keepSlots: s.keepSlots }; };
const reason = (e: unknown): string => {
  if (e instanceof DOMException && e.name === 'QuotaExceededError') return 'This browser has no space left for designs.';
  return e instanceof Error && e.message ? e.message : 'This browser refused to store the design.';
};

/** Put a stored project on screen. */
export function adopt(p: Project, legacyOwner = false): void {
  if (!p.doc) return;
  const s = get();
  if (s.project && s.project.id !== p.id) histories.set(s.project.id, { past: s.past, future: s.future });
  const h = histories.get(p.id);
  const q = p.session;
  const reach = Math.floor(p.doc.assembly.halfSpan) - 10;
  const box = profileBox(p.doc, 0);
  const mid = box ? (box.z0 + box.z1) / 2 : DEFAULT_RAKE.z;
  set({
    project: { id: p.id, template: p.template, createdAt: p.createdAt, updatedAt: p.updatedAt, rev: p.rev }, legacyOwner,
    doc: p.doc, draft: null, gestureLabel: '', past: h?.past ?? [], future: h?.future ?? [],
    selectedId: null, isolatedId: null, scope: 'span', editY: 0, region: null, sketch: false, scrub: null, probe: null, section: EMPTY_SECTION,
    stationY: typeof q.stationY === 'number' ? clamp(q.stationY, -reach, reach) : 0,
    pose: q.pose === 'straight' ? 'straight' : 'corner',
    speedKmh: typeof q.speedKmh === 'number' ? clamp(q.speedKmh, 0, 380) : 180,
    panels: q.panels === 128 || q.panels === 256 ? q.panels : 192,
    keepSlots: q.keepSlots !== false,
    rake: { ...DEFAULT_RAKE, z: Math.abs(mid - DEFAULT_RAKE.z) > 60 ? Math.round(mid) : DEFAULT_RAKE.z },
    versions: [],
  });
}

export async function refreshProjects(): Promise<void> {
  const s = get();
  const [projects, versions] = await Promise.all([listProjects(), s.project ? listVersions(s.project.id, s.legacyOwner) : Promise.resolve([])]);
  if (get().project?.id === s.project?.id) set({ projects, versions });
}

/* --------------------------------------------------------------- autosave */

const AUTO_EVERY = 4 * 60_000;
const lastAuto = new Map<string, { at: number; hash: string }>();
let timer: ReturnType<typeof setTimeout> | undefined;
let writing: Promise<boolean> = Promise.resolve(true);

async function write(): Promise<boolean> {
  const { project, doc } = get();
  if (!project) return false;
  try {
    const r = await saveProject(project.id, project.rev, doc, session());
    if (r.state === 'saved') {
      if (get().project?.id !== project.id) return true;
      set((s) => ({ project: s.project && { ...s.project, rev: r.rev, updatedAt: r.updatedAt }, ...(s.doc === doc ? { saveStatus: 'saved' as const, saveProblem: '' } : {}) }));
      await recoveryPoint(project.id, doc);
      return true;
    }
    // Another tab owns the stored copy, or deleted it. This tab carries on in its own project, so nothing is overwritten.
    const copy = await createProject(r.state === 'conflict' ? rename(doc, `${doc.name.slice(0, 66)} (this tab)`) : doc, project.template, session());
    await setCurrent(copy.id);
    const h = { past: get().past, future: get().future };
    if (get().project?.id !== project.id) return true;
    set({ project: { id: copy.id, template: copy.template, createdAt: copy.createdAt, updatedAt: copy.updatedAt, rev: copy.rev }, legacyOwner: false, doc: copy.doc as DesignDocument, ...h, saveStatus: 'saved', saveProblem: '' });
    notify(r.state === 'conflict' ? 'This design was changed in another tab. Your version is now a separate project, and both are kept.' : 'The stored project was deleted elsewhere. Your version was saved again.', 'warning');
    await refreshProjects();
    return true;
  } catch (e) {
    set({ saveStatus: 'error', saveProblem: reason(e) });
    return false;
  }
}
const saveNow = (): Promise<boolean> => (writing = writing.then(write));

export function queueSave(): void {
  if (!get().project) return;
  if (get().saveStatus === 'saved') set({ saveStatus: 'saving' });
  clearTimeout(timer);
  timer = setTimeout(() => void saveNow(), 350);
}
/** Finish any pending write. False means the current design is not stored. */
export async function flush(): Promise<boolean> {
  clearTimeout(timer);
  if (get().saveStatus === 'saved') return writing;
  return saveNow();
}
export const retrySave = async (): Promise<void> => { if (await flush()) notify('Saved in this browser'); else notify(`Still not saved. ${get().saveProblem} Export a file to keep this design.`, 'warning'); };

async function recoveryPoint(projectId: string, doc: DesignDocument, force = false): Promise<void> {
  const hash = hashJson(doc.assembly);
  const last = lastAuto.get(projectId);
  if (last?.hash === hash || (!force && last && Date.now() - last.at < AUTO_EVERY)) return;
  lastAuto.set(projectId, { at: Date.now(), hash });
  try { await addVersion(projectId, 'auto', 'Recovery point', doc); if (get().project?.id === projectId) await refreshProjects(); } catch { /* The working copy is stored. A missing recovery point is not worth an alarm. */ }
}

export async function saveVersion(name?: string): Promise<void> {
  const { doc, project } = get();
  if (!project) { notify('The version could not be saved in this browser.', 'warning'); return; }
  const label = (name ?? '').trim() || `${doc.name}, ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  try {
    await addVersion(project.id, 'manual', label, doc);
    await refreshProjects();
    notify('Version saved');
  } catch (e) { notify(`The version was not saved. ${reason(e)}`, 'warning'); }
}
export async function deleteVersion(id: string): Promise<void> { await removeVersion(id); await refreshProjects(); }
export async function openVersion(id: string): Promise<void> {
  const v = get().versions.find((q) => q.id === id);
  const { project, doc } = get();
  if (!v || !project) return;
  await recoveryPoint(project.id, doc, true);
  commit({ ...v.doc, name: doc.name });
  set({ selectedId: null, isolatedId: null });
  notify(`${v.kind === 'auto' ? 'Recovery point' : v.name} opened. Undo returns to your design.`);
}

/* --------------------------------------------------------------- projects */

/** Leave the current project only once it is stored. */
async function leave(): Promise<boolean> {
  if (get().draft) set({ draft: null, gestureLabel: '' });
  if (!get().project && get().saveStatus !== 'error') return true;
  if (await flush()) return true;
  notify(`${get().doc.name} is not saved. ${get().saveProblem} Export it or try again before opening another design.`, 'warning');
  return false;
}

async function enter(p: Project, message?: string): Promise<void> {
  await setCurrent(p.id);
  adopt(p);
  set({ overlay: null, mode: 'design', tool: 'shape', view: 'hero', viewNonce: get().viewNonce + 1, saveStatus: 'saved', saveProblem: '', inspectorOpen: false, compare: { ...get().compare, cases: null, refs: ['current', 'current'] } });
  await refreshProjects();
  if (message) notify(message);
}

export async function startProject(templateId: string, name?: string): Promise<boolean> {
  if (!(await leave())) return false;
  const before = get().doc.name;
  try {
    let doc = startFrom(templateId);
    const taken = new Set(get().projects.map((p) => p.name));
    const base = (name ?? '').trim() || doc.name;
    let label = base;
    for (let i = 2; taken.has(label); i++) label = `${base} ${i}`;
    doc = rename(doc, label);
    await enter(await createProject(doc, templateId), `${doc.name} started. ${before} is in My designs.`);
    if (templateId === 'blank') set({ inspectorOpen: true, view: 'side', viewNonce: get().viewNonce + 1 });
    return true;
  } catch (e) { notify(`The new design was not created. ${reason(e)}`, 'warning'); return false; }
}

export async function openProject(id: string): Promise<boolean> {
  if (id === get().project?.id) { set({ overlay: null }); return true; }
  if (!(await leave())) return false;
  const p = await loadProject(id);
  if (!p?.doc) { notify(p ? `${p.name} could not be read. ${p.problem ?? ''} Its record is kept.` : 'That design is no longer in this browser.', 'warning'); await refreshProjects(); return false; }
  await enter(p);
  return true;
}

export async function duplicateProject(id: string): Promise<void> {
  await flush();
  const p = await loadProject(id);
  if (!p?.doc) { notify('That design could not be read, so it was not duplicated.', 'warning'); return; }
  try {
    const taken = new Set((await listProjects()).map((q) => q.name));
    let label = `${p.name} copy`;
    for (let i = 2; taken.has(label); i++) label = `${p.name} copy ${i}`;
    await createProject({ ...p.doc, id: `wing-${crypto.randomUUID().slice(0, 8)}`, name: label.slice(0, 80) }, p.template, p.session);
    await refreshProjects();
    notify(`${label} added to My designs`);
  } catch (e) { notify(`Not duplicated. ${reason(e)}`, 'warning'); }
}

export async function renameProject(id: string, name: string): Promise<void> {
  if (id === get().project?.id) { commit(rename(get().doc, name)); await flush(); await refreshProjects(); return; }
  const p = await loadProject(id);
  if (!p?.doc) return;
  await saveProject(id, p.rev, rename(p.doc, name), p.session);
  await refreshProjects();
}

/** Delete from this browser. The record is held in memory so the deletion can be undone in this session. */
export async function deleteProject(id: string): Promise<void> {
  const active = id === get().project?.id;
  if (active) await flush();
  if (active) {
    const next = (await listProjects()).find((p) => p.id !== id && p.doc);
    const target = next ?? (await createProject(startFrom('rw-01'), 'rw-01'));
    await setCurrent(target.id);
    adopt(target);
  }
  const gone = await removeProject(id);
  await refreshProjects();
  if (gone) notify(`${gone.name} deleted from this browser`, 'info', { label: 'Undo delete', run: () => void restoreProject(gone).then(refreshProjects).then(() => notify(`${gone.name} is back`)) });
}

export async function importDesign(file: File): Promise<void> {
  try {
    const doc = parseDesignText(await file.text());
    if (!(await leave())) return;
    await enter(await createProject(doc, null), `Opened ${file.name} as a new design. Your previous one is in My designs.`);
  } catch (e) { notify(e instanceof Error ? `Not opened. ${e.message}` : 'Not opened.', 'warning'); }
}

export { templateOf };
