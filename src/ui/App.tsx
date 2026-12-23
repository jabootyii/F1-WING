import { useEffect, useRef, useState } from 'react';
import { BRAND } from '../config/brand';
import { Viewport } from '../viewport/Viewport';
import { evaluatedOf, get, set, shownDoc, useStore, type Mode, type ViewName } from '../store/store';
import { cancelGesture, commit, fit, isolate, notify, pin, redo, select, setMode, setPose, setView, undo } from '../store/actions';
import { client, deleteVersion, exportDesign, importDesign, saveVersion } from '../store/effects';
import { rename } from '../model/commands';
import { poseAngle, rotatePlanar } from '../geometry/motion';
import { sectionPoint } from '../geometry/section';
import type { Vec3 } from '../core/frames';
import type { CameraState } from '../viewport/rig';
import { HandlesOverlay } from './HandlesOverlay';
import { PLOT_HEIGHT, SectionStage } from './SectionStage';
import { Inspector } from './Inspector';
import { Icon, Segmented } from './controls';
import { cameraMoved, view } from './view';
import { loadDocument } from '../store/actions';

const VIEWS: Record<ViewName, { yaw: number; pitch: number; fov: number; label: string }> = {
  top: { yaw: 0, pitch: 89.9, fov: 4, label: 'Top' },
  side: { yaw: -90, pitch: 0, fov: 4, label: 'Side' },
  rear: { yaw: 0, pitch: 0, fov: 4, label: 'Rear' },
  hero: { yaw: -34, pitch: 23, fov: 17, label: 'Hero' },
};
const params = new URLSearchParams(location.search);

/** Outline points of the visible parts, for framing. */
function framePoints(id: string | null, mounts = false): Vec3[] {
  const s = get();
  const ev = evaluatedOf(shownDoc(s));
  const pts: Vec3[] = [];
  const angle = poseAngle(ev.assembly.motion, s.pose);
  for (const p of ev.assembly.parts) {
    if (id ? p.id !== id : p.kind === 'pylon' && !mounts) continue;
    if (p.kind === 'wing-element') {
      const t = ev.ctx.trimAbsY(1);
      for (let i = 0; i <= 12; i++) {
        const y = -t + (2 * t * i) / 12;
        const q = ev.loft(p.id).paramsAt(y);
        for (const [u, side] of [[0, 1], [0.35, 1], [0.35, -1], [1, 1]] as const) {
          const [x, z] = sectionPoint(q, u, side);
          const [px, pz] = p.movableInboard ? rotatePlanar(ev.assembly.motion, angle, x, z) : [x, z];
          pts.push([px, y, pz]);
        }
      }
    } else if (p.kind === 'endplate') for (const c of p.outline) pts.push([c.x, p.side * p.innerY, c.z], [c.x, p.side * (p.innerY + p.thickness), c.z]);
    else {
      const b = ev.bodies.find((q) => q.partId === p.id);
      const m = b?.tessellate('drag').positions;
      if (m) for (let i = 0; i < m.length; i += 90) pts.push([m[i], m[i + 1], m[i + 2]]);
    }
  }
  return pts;
}

function sectionFrame(vp: Viewport, y: number): CameraState {
  const [w, h] = vp.rig.clear;
  const scale = Math.min(w / 700, h / 300);
  return { x: 392, y, z: 792, yaw: -90, pitch: 0, scale, fov: 6 };
}

export function App() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const mode = useStore((s) => s.mode);
  const inspectorOpen = useStore((s) => s.inspectorOpen);

  useEffect(() => {
    let vp: Viewport;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    try {
      vp = new Viewport(canvas.current as HTMLCanvasElement, { samples: Number(params.get('samples')) || undefined, reducedMotion });
    } catch (e) { setFailure(e instanceof Error ? e.message : String(e)); return; }
    view.vp = vp;
    vp.onFrame = cameraMoved;
    vp.onPick = (id, double) => {
      if (double) isolate(id && get().isolatedId !== id && get().mode === 'design' ? id : null);
      else select(id);
    };
    const insets = () => {
      const s = get();
      const narrow = innerWidth < 1100;
      return { left: s.toolsOpen ? 44 : 0, right: s.inspectorOpen ? (narrow ? 264 : 296) : 0, top: 0, bottom: s.mode === 'design' ? 0 : PLOT_HEIGHT };
    };
    const heroFraction: [number, number] = [0.79, 0.74];
    const goView = (name: ViewName, ms: number) => {
      const v = VIEWS[name];
      vp.moveTo(vp.rig.frame(framePoints(get().isolatedId, name === 'side'), v, name === 'hero' ? heroFraction : [0.8, 0.7]), ms);
    };
    const s0 = get();
    vp.rig.insets = insets();
    vp.setGeometry(evaluatedOf(s0.doc), 'render');
    vp.setPose(poseAngle(s0.doc.assembly.motion, s0.pose), 0);
    vp.quiet = s0.quiet;
    goView('hero', 0);
    cameraMoved();
    setReady(true);

    // Geometry follows the store at most once per display frame.
    let queued: 'drag' | 'render' | null = null;
    let geometryFrame = 0;
    const flush = () => {
      geometryFrame = 0;
      if (!queued) return;
      vp.setGeometry(evaluatedOf(shownDoc(get())), queued);
      queued = null;
    };
    const off = useStore.subscribe((s, p) => {
      if (shownDoc(s).assembly !== shownDoc(p).assembly || (s.draft === null && p.draft !== null)) {
        queued = s.draft && s.draft !== s.doc ? 'drag' : 'render';
        if (!geometryFrame) geometryFrame = requestAnimationFrame(flush);
      }
      if (s.pose !== p.pose) vp.setPose(poseAngle(s.doc.assembly.motion, s.pose), s.doc.assembly.motion.durationMs);
      if (s.selectedId !== p.selectedId) vp.setSelection(s.selectedId);
      if (s.isolatedId !== p.isolatedId) vp.setIsolated(s.isolatedId);
      if (s.guide !== p.guide) vp.setGuide(s.guide);
      if (s.quiet !== p.quiet) { vp.quiet = s.quiet; vp.touch(); }
      if (s.playing !== p.playing) { vp.playing = s.playing; vp.invalidate(); }
      if (s.mode !== p.mode || s.inspectorOpen !== p.inspectorOpen || s.toolsOpen !== p.toolsOpen) {
        const planar = s.mode !== 'design';
        if (s.mode !== p.mode) {
          vp.planar = planar;
          vp.rig.insets = insets();
          vp.setCut(planar ? (s.mode === 'compare' ? 700 : s.stationY) : null, 720);
          if (planar) vp.moveTo(sectionFrame(vp, s.mode === 'compare' ? (s.pins.A ?? s.pins.B)?.result.manifest.stationY ?? 0 : s.stationY), p.mode === 'design' ? 820 : 0);
          else if (s.viewNonce === p.viewNonce) goView('hero', 820);
        } else {
          vp.setInsets(insets());
          if (planar) vp.moveTo(sectionFrame(vp, vp.rig.state.y), 260);
        }
      }
      if (s.mode === 'section' && s.stationY !== p.stationY) { vp.setCut(s.stationY, 0); vp.rig.state.y = s.stationY; }
      if (s.viewNonce !== p.viewNonce && s.view !== 'free') goView(s.view, 720);
      if (s.fitNonce !== p.fitNonce) {
        if (s.mode === 'design') {
          const { yaw, pitch, fov } = vp.rig.state;
          vp.moveTo(vp.rig.frame(framePoints(s.isolatedId ?? s.selectedId), { yaw, pitch, fov }, s.isolatedId ?? s.selectedId ? [0.74, 0.6] : heroFraction), 420);
        } else vp.moveTo(sectionFrame(vp, vp.rig.state.y), 300);
      }
      if (s.section !== p.section || s.mode !== p.mode) vp.setHold(s.mode === 'section' && (s.section.status === 'solving' || (s.section.status === 'ready' && !(s.section.field && s.section.lines))));
      const visible = s.mode === 'section' && s.speedKmh > 0 && s.section.status === 'ready';
      const was = p.mode === 'section' && p.speedKmh > 0 && p.section.status === 'ready';
      if (visible !== was || s.section.field !== p.section.field || s.section.lines !== p.section.lines)
        vp.setFlow(visible ? s.section.field : null, visible ? s.section.lines : null, s.stationY);
    });
    if (params.has('instrument')) (window as unknown as { __strata: unknown }).__strata = { vp, get, set, client, evaluatedOf, commit, setMode, loadDocument };
    return () => { off(); cancelAnimationFrame(geometryFrame); vp.dispose(); view.vp = null; };
  }, []);

  useEffect(() => {
    let byPointer = false;
    const onPointer = () => { byPointer = true; };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab' || e.key.startsWith('Arrow')) byPointer = false;
      const t = e.target as HTMLElement;
      const typing = t instanceof HTMLInputElement && t.type !== 'range' || t instanceof HTMLTextAreaElement || t.isContentEditable;
      const cmd = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (cmd && k === 's') { e.preventDefault(); void saveVersion(); return; }
      if (typing) return;
      if (cmd && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (cmd && k === 'y') { e.preventDefault(); redo(); return; }
      if (cmd || e.altKey) return;
      if (k === 'f') { e.preventDefault(); fit(); }
      else if (k >= '1' && k <= '4') { e.preventDefault(); setView((['top', 'side', 'rear', 'hero'] as const)[Number(k) - 1]); }
      else if (e.key === ' ' && get().mode === 'section') {
        // A button reached with the keyboard keeps Space for itself. One left focused by a click does not.
        if (t instanceof HTMLButtonElement) { if (!byPointer) return; t.blur(); }
        e.preventDefault();
        set({ playing: !get().playing });
      }
      else if (e.key === 'Escape') { const s = get(); if (s.draft) cancelGesture(); else if (s.isolatedId) isolate(null); else select(null); }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer, true);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('pointerdown', onPointer, true); };
  }, []);

  return (
    <div className={`app mode-${mode}`}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) void importDesign(f); }}>
      <TitleRail />
      <main className="stage">
        <canvas ref={canvas} aria-label="Rear wing model" />
        {failure && <div className="stage-message full"><div><p>This browser could not start WebGL 2. {failure}</p></div></div>}
        {ready && mode !== 'design' && <SectionStage />}
        {ready && <HandlesOverlay />}
        <ToolStrip />
        {inspectorOpen && <Inspector />}
        <Hint />
      </main>
      <BottomStrip />
    </div>
  );
}

function Hint() {
  const show = useStore((s) => s.mode === 'design' && !s.selectedId && s.past.length === 0 && !s.inspectorOpen);
  return show ? <p className="hint">Click a surface to shape it</p> : null;
}

function TitleRail() {
  const { doc, saveStatus, mode, pose, pins, section, speedKmh } = useStore((s) => s);
  const primary = mode === 'design'
    ? { label: 'Solve section', run: () => setMode('section'), off: false }
    : mode === 'section'
      ? !pins.A ? { label: 'Pin as A', run: () => pin('A'), off: section.status !== 'ready' || speedKmh === 0 }
        : !pins.B ? { label: 'Pin as B', run: () => pin('B'), off: section.status !== 'ready' || speedKmh === 0 }
          : { label: 'Compare A and B', run: () => setMode('compare'), off: false }
      : { label: 'Back to section', run: () => setMode('section'), off: false };
  const save = { loading: 'Opening', saved: 'Saved', saving: 'Saving', error: 'Not saved' }[saveStatus];
  return (
    <header className="rail">
      <div className="rail-left">
        <span className="wordmark">{BRAND.name}</span>
        <ProjectMenu name={doc.name} />
        <span className={saveStatus === 'error' ? 'save error' : 'save'} role="status">{save}</span>
      </div>
      <Segmented<Mode> label="Mode" value={mode} onChange={setMode}
        options={[{ value: 'design', label: 'Design' }, { value: 'section', label: 'Section' }, { value: 'compare', label: 'Compare' }]} />
      <div className="rail-right">
        {mode !== 'compare' && <Segmented compact label="Wing position" value={pose} onChange={setPose} options={[{ value: 'corner', label: 'Corner' }, { value: 'straight', label: 'Straight' }]} />}
        <button type="button" className="primary" disabled={primary.off} onClick={primary.run}>{primary.label}</button>
      </div>
    </header>
  );
}

function ProjectMenu({ name }: { name: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(name);
  const versions = useStore((s) => s.versions);
  const root = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => setText(name), [name, open]);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);
  const apply = () => commit(rename(get().doc, text));
  return (
    <div className="project" ref={root} onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); } }}>
      <button type="button" className="project-name" aria-expanded={open} onClick={() => setOpen(!open)}>{name}</button>
      {open && (
        <div className="menu">
          <label className="field"><span>Name</span><input value={text} maxLength={80} onChange={(e) => setText(e.target.value)} onBlur={apply} onKeyDown={(e) => { if (e.key === 'Enter') apply(); }} /></label>
          <div className="button-pair">
            <button type="button" className="button" onClick={() => void saveVersion()}>Save version</button>
            <button type="button" className="button" onClick={exportDesign}>Export JSON</button>
          </div>
          <button type="button" className="quiet-button wide" onClick={() => file.current?.click()}>Open a design file</button>
          <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void importDesign(f); e.target.value = ''; setOpen(false); }} />
          {versions.length > 0 && <h3>Versions</h3>}
          <ul>
            {versions.map((v) => (
              <li key={v.id}>
                <button type="button" onClick={() => { loadDocument(v.doc); notify(`${v.name} opened. Undo returns to your design.`); setOpen(false); }}><span>{v.name}</span><code>{v.designHash.slice(0, 8)}</code></button>
                <button type="button" className="icon-button" aria-label={`Delete ${v.name}`} onClick={() => void deleteVersion(v.id)}><Icon name="close" /></button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ToolStrip() {
  const { toolsOpen, view: current, isolatedId, selectedId, guide, keepSlots, mode, playing, inspectorOpen } = useStore((s) => s);
  if (!toolsOpen) return <button type="button" className="strip-tab" aria-label="Show tools" onClick={() => set({ toolsOpen: true })}><Icon name="unfold" /></button>;
  const Tool = (p: { icon: string; label: string; on?: boolean; off?: boolean; run: () => void }) => (
    <button type="button" className="tool" aria-label={p.label} aria-pressed={p.on} disabled={p.off} onClick={p.run}><Icon name={p.icon} /><span className="tool-tip">{p.label}</span></button>
  );
  return (
    <nav className="tools" aria-label="Tools">
      {(['hero', 'rear', 'side', 'top'] as const).map((v) => <Tool key={v} icon={v} label={`${VIEWS[v].label} view, ${{ top: 1, side: 2, rear: 3, hero: 4 }[v]}`} on={mode === 'design' && current === v} run={() => setView(v)} />)}
      <Tool icon="fit" label="Fit, F" run={fit} />
      <hr />
      {mode === 'design' && <Tool icon="isolate" label={isolatedId ? 'Show all parts' : 'Isolate selection'} on={!!isolatedId} off={!selectedId && !isolatedId} run={() => isolate(isolatedId ? null : selectedId)} />}
      {mode !== 'compare' && <Tool icon="slots" label="Keep downstream slots" on={keepSlots} run={() => set({ keepSlots: !keepSlots })} />}
      {mode === 'design' && <Tool icon="guide" label="2026 Guide" on={guide} run={() => set({ guide: !guide, ...(guide ? {} : { inspectorOpen: true }) })} />}
      {mode === 'section' && <Tool icon={playing ? 'pause' : 'play'} label={playing ? 'Pause tracers, Space' : 'Play tracers, Space'} run={() => set({ playing: !playing })} />}
      <span className="spacer" />
      <Tool icon="inspector" label={inspectorOpen ? 'Fold inspector' : 'Open inspector'} on={inspectorOpen} run={() => set({ inspectorOpen: !inspectorOpen })} />
      <Tool icon="fold" label="Hide tools" run={() => set({ toolsOpen: false })} />
    </nav>
  );
}

function BottomStrip() {
  const { mode, stationY, pose, view: v, section, notice, quiet, scope, panels } = useStore((s) => s);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!notice) return;
    setVisible(true);
    const t = setTimeout(() => setVisible(false), 4500);
    return () => clearTimeout(t);
  }, [notice]);
  const solve = mode === 'design' ? 'No flow solved in Design'
    : section.status === 'ready' && section.result ? `Solved in ${section.result.ms.toFixed(0)} ms, ${section.result.solution.n} panels`
      : { idle: 'Not solved', solving: `Solving, ${panels} panels per contour`, stale: 'Out of date', rejected: 'No solution at this cut', error: 'Solver error', ready: '' }[section.status];
  return (
    <footer className="strip">
      <span>mm, deg</span>
      <span className="num">Y {mode === 'section' ? stationY : scope === 'tip' ? 'tips' : 0}</span>
      <span>{mode === 'design' ? (v === 'free' ? 'Free view' : VIEWS[v].label) : 'Section plane'}</span>
      <span>{pose === 'corner' ? 'Corner' : 'Straight'}</span>
      <span className={visible && notice ? `notice ${notice.tone}` : 'notice'} role="status" aria-live="polite">{visible && notice ? notice.text : ''}</span>
      {mode !== 'compare' && <span data-testid="solve-state" data-status={section.status}>{solve}</span>}
      <button type="button" className="strip-button" aria-pressed={quiet} title="30 fps while moving, shorter refinement" onClick={() => set({ quiet: !quiet })}>Quiet</button>
    </footer>
  );
}
