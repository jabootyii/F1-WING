import { useEffect, useMemo, useRef, useState } from 'react';
import { get, set, useStore } from '../store/store';
import { TEMPLATES } from '../model/templates';
import type { DesignDocument } from '../model/document';
import { evaluateAssembly, cutStation } from '../geometry/evaluate';
import { sectionPoint } from '../geometry/section';
import {
  deleteProject, deleteVersion, duplicateProject, importDesign, openProject, openVersion, renameProject, saveVersion, startProject,
} from '../store/projects';
import { exportDesign } from '../store/files';
import { compareRevisions } from '../store/compare';
import type { Project } from '../persistence/projects';
import { Icon } from './controls';
import { contourPath } from './format';

const pictures = new WeakMap<object, { side: string; rear: string }>();
/** Section at the centre and the wing from behind, both from the evaluated geometry. */
function picture(doc: DesignDocument): { side: string; rear: string } {
  let p = pictures.get(doc.assembly);
  if (!p) {
    const ev = evaluateAssembly(doc.assembly);
    const cut = cutStation(ev, 0, 'corner', 28);
    let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const e of cut.elements) for (let i = 0; i < e.contour.length; i += 2) { x0 = Math.min(x0, e.contour[i]); x1 = Math.max(x1, e.contour[i]); z0 = Math.min(z0, e.contour[i + 1]); z1 = Math.max(z1, e.contour[i + 1]); }
    const k = Math.min(196 / Math.max(1, x1 - x0), 58 / Math.max(1, z1 - z0));
    const side = cut.elements.map((e) => contourPath(e.contour, (x, z) => [110 + (x - (x0 + x1) / 2) * k, 42 - (z - (z0 + z1) / 2) * k])).join('');
    const h = doc.assembly.halfSpan;
    const line = (id: string, u: number, s: 1 | -1) => Array.from({ length: 41 }, (_, i) => { const y = -h + (2 * h * i) / 40; return [y, sectionPoint(ev.loft(id).paramsAt(y), u, s)[1]] as const; });
    const all = doc.assembly.elementOrder.map((id) => [line(id, 1, 1), line(id, 0, 1)]).flat();
    const zs = all.flat().map((q) => q[1]);
    const mid = (Math.min(...zs) + Math.max(...zs)) / 2;
    const rear = all.map((q) => q.map(([y, z], i) => `${i ? 'L' : 'M'}${(110 + (y / h) * 98).toFixed(1)} ${(102 - (z - mid) * (98 / h)).toFixed(1)}`).join('')).join('');
    p = { side, rear };
    pictures.set(doc.assembly, p);
  }
  return p;
}

function Picture({ doc }: { doc: DesignDocument | null }) {
  const p = useMemo(() => { try { return doc?.assembly.elementOrder.length ? picture(doc) : null; } catch { return null; } }, [doc]);
  return (
    <svg className="wing-picture" viewBox="0 0 220 128" aria-hidden="true">
      {p ? <><path className="fill" d={p.side} /><path className="line" d={p.rear} /></> : <><path className="line dashed" d="M42 52 178 42" /><circle cx="42" cy="52" r="3" /><circle cx="178" cy="42" r="3" /></>}
    </svg>
  );
}

const close = () => set({ overlay: null });

export function NewWing() {
  const name = useStore((s) => s.doc.name);
  const saved = useStore((s) => s.saveStatus);
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLButtonElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const designs = useMemo(() => TEMPLATES.map((t) => ({ t, doc: t.build() })), []);
  useEffect(() => first.current?.focus({ preventScroll: true }), []);
  const start = (id: string) => { if (busy) return; setBusy(true); void startProject(id).finally(() => setBusy(false)); };
  return (
    <div className="overlay" role="dialog" aria-label="New wing">
      <div className="overlay-head">
        <h2>New wing</h2>
        <p className="note">{saved === 'error' ? `${name} is not saved yet. Export it before you start another.` : `${name} stays in My designs. You can go back to it at any time.`}</p>
        <button type="button" className="icon-button" aria-label="Close" onClick={close}><Icon name="close" /></button>
      </div>
      <div className="template-grid">
        {designs.map(({ t, doc }, i) => (
          <button key={t.id} ref={i === 0 ? first : undefined} type="button" className="template" data-template={t.id} disabled={busy} onClick={() => start(t.id)}>
            <Picture doc={doc} />
            <b>{t.name}</b>
            <span>{t.tagline}</span>
            {t.intent && <em>{t.intent}</em>}
          </button>
        ))}
      </div>
      <p className="overlay-foot"><button type="button" className="quiet-button" onClick={() => file.current?.click()}>Open a design file instead</button></p>
      <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void importDesign(f); e.target.value = ''; }} />
    </div>
  );
}

const when = (t: number) => {
  const d = new Date(t);
  const today = new Date().toDateString() === d.toDateString();
  return today ? `Today, ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
};

function ProjectRow({ p, current }: { p: Project; current: boolean }) {
  const [renaming, setRenaming] = useState(false);
  const [text, setText] = useState(p.name);
  const count = p.doc?.assembly.elementOrder.length ?? 0;
  const apply = () => { setRenaming(false); if (text.trim() && text !== p.name) void renameProject(p.id, text); };
  return (
    <li className={current ? 'project-row current' : 'project-row'} data-project={p.id}>
      <button type="button" className="project-open" disabled={!p.doc} aria-label={`Open ${p.name}`} onClick={() => void openProject(p.id)}><Picture doc={p.doc} /></button>
      <div className="project-about">
        {renaming
          ? <input autoFocus aria-label="Design name" value={text} maxLength={80} onChange={(e) => setText(e.target.value)} onBlur={apply} onKeyDown={(e) => { if (e.key === 'Enter') apply(); if (e.key === 'Escape') { e.stopPropagation(); setText(p.name); setRenaming(false); } }} />
          : <b>{p.name}</b>}
        <span>{p.doc ? `${count === 0 ? 'No elements yet' : `${count} element${count === 1 ? '' : 's'}`}. ${when(p.updatedAt)}` : `Cannot be read. ${p.problem ?? ''}`}</span>
        <div className="project-actions">
          {current ? <span className="open-now">Open now</span> : <button type="button" disabled={!p.doc} onClick={() => void openProject(p.id)}>Open</button>}
          <button type="button" disabled={!p.doc} onClick={() => { setText(p.name); setRenaming(true); }}>Rename</button>
          <button type="button" disabled={!p.doc} onClick={() => void duplicateProject(p.id)}>Duplicate</button>
          <button type="button" disabled={!p.doc} onClick={() => p.doc && exportDesign(current ? get().doc : p.doc)}>Export</button>
          <button type="button" onClick={() => void deleteProject(p.id)}>Delete</button>
        </div>
      </div>
    </li>
  );
}

export function MyDesigns() {
  const { projects, project, versions, doc, saveStatus } = useStore((s) => s);
  const file = useRef<HTMLInputElement>(null);
  const [label, setLabel] = useState('');
  const manual = versions.filter((v) => v.kind !== 'auto');
  const auto = versions.filter((v) => v.kind === 'auto');
  const here = projects.map((p) => (p.id === project?.id ? { ...p, doc, name: doc.name } : p));
  const row = (v: (typeof versions)[number]) => (
    <li key={v.id}>
      <button type="button" className="version-open" onClick={() => void openVersion(v.id)}><span>{v.kind === 'auto' ? new Date(v.savedAt).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : v.name}</span><code>{v.designHash.slice(0, 8)}</code></button>
      <button type="button" className="quiet-button" onClick={() => { set({ overlay: null }); compareRevisions({ refs: [`version:${v.id}`, 'current'] }); }}>Compare</button>
      <button type="button" className="icon-button" aria-label={`Delete ${v.name}`} onClick={() => void deleteVersion(v.id)}><Icon name="close" /></button>
    </li>
  );
  return (
    <div className="overlay designs" role="dialog" aria-label="My designs">
      <div className="overlay-head">
        <h2>My designs</h2>
        <button type="button" className="button" onClick={() => set({ overlay: 'new' })}>New wing</button>
        <button type="button" className="icon-button" aria-label="Close" onClick={close}><Icon name="close" /></button>
      </div>
      <div className="designs-body">
        <ul className="project-list">{here.map((p) => <ProjectRow key={p.id} p={p} current={p.id === project?.id} />)}</ul>
        <aside>
          <section>
            <h3>Versions of {doc.name}</h3>
            <form className="version-form" onSubmit={(e) => { e.preventDefault(); void saveVersion(label); setLabel(''); }}>
              <input aria-label="Version name" placeholder="Version name" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} />
              <button type="submit" className="button">Save version</button>
            </form>
            {manual.length ? <ul className="versions">{manual.map(row)}</ul> : <p className="note">A version is a named copy you can return to or compare with.</p>}
            {auto.length > 0 && <details><summary>{auto.length} recovery point{auto.length === 1 ? '' : 's'}</summary><ul className="versions">{auto.map(row)}</ul></details>}
          </section>
          <section>
            <h3>Where designs are kept</h3>
            <p className="note">{saveStatus === 'error' ? 'This browser is not storing designs right now. Export a file to keep your work.' : `Designs are saved in this browser, for ${location.host}. Another browser, computer or address does not see them, and clearing site data deletes them.`}</p>
            <p className="note">Export a file for a backup or to move a design. Importing adds it as a new design.</p>
            <button type="button" className="button" onClick={() => file.current?.click()}>Import a file</button>
            <input ref={file} type="file" accept=".json,application/json" hidden data-testid="import-file" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importDesign(f); e.target.value = ''; }} />
          </section>
        </aside>
      </div>
    </div>
  );
}
