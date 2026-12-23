import type { DesignDocument, PoseName } from '../model/document';
import { parseDesign } from '../model/schema';
import { hashJson } from '../core/hash';
import { db } from './db';

/**
 * Named projects in this browser. A project record holds the working design and the view conditions.
 * Versions are separate records: `manual` ones are kept until deleted, `auto` ones are recovery points
 * and the oldest are dropped. A record that no longer parses is listed as unreadable and never removed.
 */
export interface Session { stationY?: number; pose?: PoseName; speedKmh?: number; panels?: number; keepSlots?: boolean }
export interface ProjectRecord {
  id: string; name: string; template: string | null; createdAt: number; updatedAt: number;
  /** Increases with every write. A tab that holds an older number has been overtaken. */
  rev: number;
  doc: unknown; session: Session;
}
export interface Project { id: string; name: string; template: string | null; createdAt: number; updatedAt: number; rev: number; doc: DesignDocument | null; problem: string | null; session: Session }
export interface Version { id: string; projectId?: string; kind?: 'manual' | 'auto'; name: string; savedAt: number; designHash: string; doc: DesignDocument }

export const AUTO_KEEP = 20;
const CURRENT = 'currentProject';

const read = (r: ProjectRecord): Project => {
  try { return { ...r, session: r.session ?? {}, doc: parseDesign(r.doc), problem: null }; }
  catch (e) { return { ...r, session: r.session ?? {}, doc: null, problem: e instanceof Error ? e.message : 'unreadable' }; }
};

export const listProjects = async (): Promise<Project[]> =>
  (await db.all<ProjectRecord>('projects')).map(read).sort((a, b) => b.updatedAt - a.updatedAt);
export const loadProject = async (id: string): Promise<Project | null> => { const r = await db.get<ProjectRecord>('projects', id); return r ? read(r) : null; };

export async function createProject(doc: DesignDocument, template: string | null, session: Session = {}, now = Date.now()): Promise<Project> {
  const r: ProjectRecord = { id: crypto.randomUUID(), name: doc.name, template, createdAt: now, updatedAt: now, rev: 1, doc, session };
  await db.put('projects', r.id, r);
  return read(r);
}

/** `conflict` means another tab has written this project since `rev`. Nothing is written then. */
export type SaveOutcome = { state: 'saved'; rev: number; updatedAt: number } | { state: 'conflict' } | { state: 'missing' };
export const saveProject = (id: string, rev: number, doc: DesignDocument, session: Session, now = Date.now()): Promise<SaveOutcome> =>
  db.update<ProjectRecord, SaveOutcome>('projects', id, (old) => {
    if (!old) return { result: { state: 'missing' } };
    if (old.rev !== rev) return { result: { state: 'conflict' } };
    return { value: { ...old, name: doc.name, doc, session, rev: rev + 1, updatedAt: now }, result: { state: 'saved', rev: rev + 1, updatedAt: now } };
  });

/** Put a removed project back exactly as it was. */
export const restoreProject = (r: ProjectRecord): Promise<unknown> => db.put('projects', r.id, r);
export async function removeProject(id: string): Promise<ProjectRecord | null> {
  const r = await db.get<ProjectRecord>('projects', id);
  await db.remove('projects', id);
  return r ?? null;
}

export const setCurrent = (id: string): Promise<unknown> => db.put('kv', CURRENT, id);

/* ---------------------------------------------------------------- versions */

const readable = (v: Version): boolean => { try { parseDesign(v.doc); return true; } catch { return false; } };
export const listVersions = async (projectId: string, legacyOwner: boolean): Promise<Version[]> =>
  (await db.all<Version>('versions')).filter((v) => (v.projectId === undefined ? legacyOwner : v.projectId === projectId) && readable(v))
    .map((v) => ({ ...v, doc: parseDesign(v.doc) })).sort((a, b) => b.savedAt - a.savedAt);

export async function addVersion(projectId: string, kind: 'manual' | 'auto', name: string, doc: DesignDocument, now = Date.now()): Promise<Version> {
  const v: Version = { id: crypto.randomUUID(), projectId, kind, name, savedAt: now, designHash: hashJson(doc.assembly), doc };
  await db.put('versions', v.id, v);
  if (kind === 'auto') {
    const old = (await db.all<Version>('versions')).filter((q) => q.projectId === projectId && q.kind === 'auto').sort((a, b) => b.savedAt - a.savedAt).slice(AUTO_KEEP);
    for (const q of old) await db.remove('versions', q.id);
  }
  return v;
}
export const removeVersion = (id: string): Promise<unknown> => db.remove('versions', id);

/* ------------------------------------------------------------------- start */

export interface Opened { project: Project; legacyOwner: boolean; note: string | null }

/**
 * Find the project to open. A Stage 01 working copy becomes the first project; its original record stays
 * where it was. A project that cannot be read is left alone and its newest recovery point is opened as a copy.
 */
export async function openLast(fallback: () => DesignDocument): Promise<Opened> {
  const legacyId = await db.get<string>('kv', 'legacyProject');
  const id = await db.get<string>('kv', CURRENT);
  const owner = (p: Project) => p.id === legacyId;
  if (id) {
    const p = await loadProject(id);
    if (p?.doc) return { project: p, legacyOwner: owner(p), note: null };
    if (p) {
      const v = (await listVersions(id, id === legacyId))[0];
      if (v) {
        const copy = await createProject({ ...v.doc, name: `${p.name} (recovered)`.slice(0, 80) }, p.template, p.session);
        await setCurrent(copy.id);
        return { project: copy, legacyOwner: false, note: `${p.name} could not be read. Its newest recovery point is open as a copy, and the original record is kept.` };
      }
    }
  }
  const others = (await listProjects()).filter((p) => p.doc);
  if (others.length) { await setCurrent(others[0].id); return { project: others[0], legacyOwner: owner(others[0]), note: id ? 'The last design could not be opened. This is the most recent one that can be read.' : null }; }
  const old = await db.get<{ doc: unknown; session?: Session & { savedAt?: number } }>('kv', 'current');
  if (old && !legacyId) {
    let doc: DesignDocument | null = null;
    try { doc = parseDesign(old.doc); } catch { /* The record stays in place and is reported below. */ }
    if (doc) {
      const p = await createProject(doc, null, old.session ?? {}, old.session?.savedAt ?? Date.now());
      await db.put('kv', 'legacyProject', p.id);
      await setCurrent(p.id);
      return { project: p, legacyOwner: true, note: 'Your earlier design is now a named project in My designs.' };
    }
  }
  const p = await createProject(fallback(), 'rw-01');
  await setCurrent(p.id);
  return { project: p, legacyOwner: false, note: old && !legacyId ? 'The earlier design in this browser could not be read. Its record is kept, and a fresh RW-01 is open.' : null };
}
