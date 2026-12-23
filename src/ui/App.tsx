import { useEffect, useRef, useState } from 'react';
import { BRAND } from '../config/brand';
import { Viewport } from '../viewport/Viewport';
import { evaluatedOf, get, set, shownDoc, shownRun, useStore, type Mode, type State, type Tool as ToolName, type ViewName } from '../store/store';
import * as actions from '../store/actions';
import { cancelGesture, commit, fit, isolate, redo, select, setMode, setPose, setTool, setView, undo } from '../store/actions';
import { client, tunnelWindow } from '../store/effects';
import * as tunnel from '../store/tunnel';
import { ratioScale } from '../field/scale';
import type { PlaneWindow } from '../field/levels';
import { kmhToMs } from '../core/units';
import { flush as flushSave, importDesign, retrySave, saveVersion } from '../store/projects';
import { compareModes, compareRevisions, showCompare } from '../store/compare';
import { exportAnalysis, exportDesign, exportGlb } from '../store/files';
import { hasMotion } from '../model/document';
import { rename } from '../model/commands';
import { rotatePlanar } from '../geometry/motion';
import { sectionPoint } from '../geometry/section';
import type { Vec3 } from '../core/frames';
import type { CameraState } from '../viewport/rig';
import { HandlesOverlay } from './HandlesOverlay';
import { PLOT_HEIGHT, SectionStage } from './SectionStage';
import { EDITOR_HEIGHT, SectionEditor } from './SectionEditor';
import { DOCK_HEIGHT, MechanismDock, MechanismOverlay, shownAngle } from './Mechanism';
import { SpanOverlay } from './Span';
import { BlankSheet, SHEET } from './Blank';
import { CompareStage } from './Compare';
import { MyDesigns, NewWing } from './Projects';
import { PartsMenu } from './PartsMenu';
import { DefectMarks, Hints } from './Hints';
import { LoadArrow, Readout } from './Readout';
import { Inspector } from './Inspector';
import { TRANSPORT, TunnelStage, TUNNEL_DOCK, TUNNEL_HEAD } from './Tunnel';
import { Icon, Segmented } from './controls';
import { cameraMoved, useCamera, view } from './view';

const VIEWS: Record<ViewName, { yaw: number; pitch: number; fov: number; label: string }> = {
  top: { yaw: 0, pitch: 89.9, fov: 4, label: 'Top' },
  side: { yaw: -90, pitch: 0, fov: 4, label: 'Side' },
  rear: { yaw: 0, pitch: 0, fov: 4, label: 'Rear' },
  hero: { yaw: -34, pitch: 23, fov: 17, label: 'Hero' },
};
const params = new URLSearchParams(location.search);

/** Outline points of the visible parts, for framing. With `travel` they cover the whole movement, so the view is the same in every position. */
function framePoints(id: string | null, mounts = false, travel = false): Vec3[] {
  const s = get();
  const ev = evaluatedOf(shownDoc(s));
  const pts: Vec3[] = [];
  const { cornerAngle, straightAngle } = ev.assembly.motion;
  const angles = travel ? [0, 0.25, 0.5, 0.75, 1].map((k) => cornerAngle + (straightAngle - cornerAngle) * k) : [shownAngle(shownDoc(s), s.pose, s.scrub)];
  if (!ev.assembly.elementOrder.length) return SHEET.map((p) => [...p] as unknown as Vec3);
  for (const p of ev.assembly.parts) {
    if (id ? p.id !== id : p.kind === 'pylon' && !mounts) continue;
    if (p.kind === 'wing-element') {
      const t = ev.ctx.trimAbsY(1);
      for (let i = 0; i <= 12; i++) {
        const y = -t + (2 * t * i) / 12;
        const q = ev.loft(p.id).paramsAt(y);
        for (const [u, side] of [[0, 1], [0.35, 1], [0.35, -1], [1, 1]] as const) {
          const [x, z] = sectionPoint(q, u, side);
          for (const angle of p.movableInboard ? angles : [0]) { const [px, pz] = angle ? rotatePlanar(ev.assembly.motion, angle, x, z) : [x, z]; pts.push([px, y, pz]); }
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

/** The plane on screen: of the working design, or of the frozen design of a stored run. */
function planeWindow(s: State): PlaneWindow {
  const run = shownRun(s);
  if (!run) return tunnelWindow(s.doc);
  const l = run.manifest.plane.levels[0];
  return { x0: l.x0, x1: l.x0 + (l.nx - 1) * l.step, z0: l.z0, z1: l.z0 + (l.nz - 1) * l.step };
}
/** Square on, the plane fills the stage. At an angle it runs from corner to corner, with the wing at the upstream third. */
function tunnelFrame(vp: Viewport, s: State, dir: { yaw: number; pitch: number; fov: number } | 'side' | 'oblique'): CameraState {
  const w = planeWindow(s);
  const y = shownRun(s)?.manifest.geometry.stationY ?? s.stationY;
  const [cw, ch] = vp.rig.clear;
  const [lx, lz] = [w.x1 - w.x0, w.z1 - w.z0];
  if (dir === 'side') return { x: (w.x0 + w.x1) / 2, y, z: (w.z0 + w.z1) / 2, yaw: -90, pitch: 0, scale: Math.max(cw / lx, ch / lz) * 1.002, fov: 6 };
  const d = dir === 'oblique' ? { yaw: -119, pitch: 20, fov: 14 } : dir;
  const across = Math.max(0.35, Math.abs(Math.sin((d.yaw * Math.PI) / 180)));
  // Past the centre line the half towards the camera is longer, and the view steps back to keep it inside.
  const toward = Math.max(0, d.yaw < 0 ? y : -y);
  return { ...d, x: w.x0 + lx * 0.45, y: y - 90 - (d.yaw < 0 ? 0.3 : -0.3) * toward, z: w.z0 + lz * 0.44, scale: Math.max(cw / (lx * across) * 0.94, (ch / lz) * 1.08) / (1 + toward / 1100) };
}

export function App() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const mode = useStore((s) => s.mode);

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
    vp.onPlane = (p) => { const w = planeWindow(get()); tunnel.setProbe(p[0] < w.x0 || p[0] > w.x1 || p[1] < w.z0 || p[1] > w.z1 ? null : p); };
    vp.onOrbit = () => { if (get().mode === 'tunnel' && get().tunnel.view !== 'free') set((s) => ({ tunnel: { ...s.tunnel, view: 'free' } })); };
    const insets = () => insetsOf(get());
    const heroFraction: [number, number] = [0.79, 0.74];
    const goView = (name: ViewName, ms: number) => {
      const v = VIEWS[name];
      const { tool, isolatedId, doc } = get();
      const mechanism = tool === 'mechanism';
      const [size, shift]: [[number, number], [number, number]] = !doc.assembly.elementOrder.length ? [[0.8, 0.56], [0, -0.13]]
        : name === 'hero' ? [heroFraction, [0, 0]] : tool === 'span' ? [[0.8, 0.5], [0, 0]] : mechanism ? [[0.8, 0.6], [0, 0.13]] : [[0.8, 0.7], [0, 0]];
      vp.moveTo(vp.rig.frame(framePoints(isolatedId, name === 'side' && !mechanism, mechanism), v, size, shift), ms);
    };
    /** Geometry and pose on the stage. A stored run is only ever drawn on its own frozen design. */
    const staged = (s: State) => shownRun(s)?.geometry ?? evaluatedOf(shownDoc(s));
    const stagedAngle = (s: State): number => shownRun(s)?.manifest.geometry.poseAngleDeg ?? shownAngle(shownDoc(s), s.pose, s.scrub);
    const openTunnel = (s: State) => vp.setTunnel(s.mode === 'tunnel' && staged(s).assembly.elementOrder.length > 0, shownRun(s)?.manifest.geometry.stationY ?? s.stationY, planeWindow(s));
    const paint = (s: State) => {
      const { source, scale, map } = s.tunnel;
      const r = ratioScale(scale[source], source === 'steady' ? kmhToMs(s.speedKmh) : 1);
      vp.setTunnelScale(r.lo, r.hi, map);
    };
    /** True when part of the travel would run under the readout or out of the side view. */
    const travelHidden = (): boolean => {
      const { left, top } = vp.rig.insets;
      const [w, h] = vp.rig.clear;
      return framePoints(null, false, true).some((q) => { const [x, y] = vp.project(q); return x < left || x > left + w || y < top + 0.14 * h || y > top + h; });
    };
    const s0 = get();
    vp.rig.insets = insets();
    vp.setGeometry(evaluatedOf(s0.doc), 'render');
    vp.setPose(shownAngle(s0.doc, s0.pose, s0.scrub), 0);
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
      const s = get();
      vp.setGeometry(staged(s), queued);
      queued = null;
      // A changed hinge or endpoint takes effect together with the shape it belongs to.
      vp.setPose(stagedAngle(s), 0);
    };
    const off = useStore.subscribe((s, p) => {
      if (staged(s) !== staged(p) || (s.draft === null && p.draft !== null)) {
        queued = s.draft && s.draft !== s.doc ? 'drag' : 'render';
        if (!geometryFrame) geometryFrame = requestAnimationFrame(flush);
      }
      if (!geometryFrame && (s.pose !== p.pose || s.scrub !== p.scrub)) vp.setPose(stagedAngle(s), s.scrub === null && p.scrub === null ? s.doc.assembly.motion.durationMs : 0);
      if (s.tool !== p.tool || s.mode !== p.mode) vp.setSeeThrough(s.mode === 'design' && s.tool === 'mechanism');
      if (s.selectedId !== p.selectedId) vp.setSelection(s.selectedId);
      if (s.isolatedId !== p.isolatedId) vp.setIsolated(s.isolatedId);
      if (s.guide !== p.guide) vp.setGuide(s.guide);
      if (s.quiet !== p.quiet) { vp.quiet = s.quiet; vp.touch(); }
      if (s.playing !== p.playing) { vp.playing = s.playing; vp.invalidate(); }
      if (s.mode !== p.mode || s.inspectorOpen !== p.inspectorOpen || s.toolsOpen !== p.toolsOpen || s.tool !== p.tool) {
        // Compare draws its own two panes, so the model behind them keeps the camera it had.
        const planar = s.mode === 'section';
        if (s.mode !== p.mode && s.mode !== 'compare') {
          vp.planar = planar;
          vp.rig.insets = insets();
          vp.setCut(planar ? s.stationY : null, s.mode === 'tunnel' || p.mode === 'tunnel' ? 0 : 720);
          openTunnel(s);
          if (s.mode === 'tunnel') { paint(s); vp.moveTo(tunnelFrame(vp, s, s.tunnel.view === 'side' ? 'side' : 'oblique'), p.mode === 'design' ? 900 : 0); }
          else if (planar) vp.moveTo(sectionFrame(vp, s.stationY), p.mode === 'design' ? 820 : 0);
          else if (s.viewNonce === p.viewNonce) goView(s.view === 'free' ? 'hero' : s.view, 820);
        } else if (s.mode !== 'compare') {
          vp.setInsets(insets());
          if (s.mode === 'tunnel' && s.tunnel.view === 'side') vp.moveTo(tunnelFrame(vp, s, 'side'), 260);
          if (planar) vp.moveTo(sectionFrame(vp, vp.rig.state.y), 260);
        }
      }
      if (s.mode === 'section' && s.stationY !== p.stationY) { vp.setCut(s.stationY, 0); vp.rig.state.y = s.stationY; }
      if (s.mode === 'tunnel' && p.mode === 'tunnel') {
        const [a, b] = [shownRun(s), shownRun(p)];
        if (a !== b || s.tunnel.source !== p.tunnel.source) vp.setInsets(insets());
        if (a !== b || s.stationY !== p.stationY || s.doc.assembly !== p.doc.assembly) {
          // Square on, the camera travels with the plane. At an angle the plane is seen to move along the span.
          const moved = vp.rig.state.y;
          openTunnel(s);
          if (a !== b && s.tunnel.view !== 'free') vp.moveTo(tunnelFrame(vp, s, s.tunnel.view), 300);
          else if (!a && s.stationY !== p.stationY && s.tunnel.view === 'side') vp.rig.state.y = moved + s.stationY - p.stationY;
        }
        if (s.tunnel.scale !== p.tunnel.scale || s.tunnel.map !== p.tunnel.map || s.speedKmh !== p.speedKmh || s.tunnel.source !== p.tunnel.source) paint(s);
        if (s.tunnel.viewNonce !== p.tunnel.viewNonce && s.tunnel.view !== 'free') vp.moveTo(tunnelFrame(vp, s, s.tunnel.view), 720);
        if (s.tunnel.playing !== p.tunnel.playing) vp.setStreaming(s.tunnel.playing);
        if (s.tunnel.mounts !== p.tunnel.mounts) vp.setMounts(s.tunnel.mounts);
      }
      if (s.mode === 'tunnel') {
        const plane = (q: State) => (q.mode !== 'tunnel' ? null : q.tunnel.source === 'run' ? shownRun(q) && q.tunnel.run.field : q.section.status === 'ready' && q.speedKmh > 0 ? q.section.plane : null);
        if (plane(s) !== plane(p) || s.tunnel.frame !== p.tunnel.frame) vp.setTunnelField(plane(s));
      }
      if (s.viewNonce !== p.viewNonce && s.view !== 'free') goView(s.view, 720);
      else if (s.doc !== p.doc && s.doc.assembly.motion !== p.doc.assembly.motion && s.mode === 'design' && s.tool === 'mechanism' && s.view === 'side' && travelHidden()) goView('side', 420);
      if (s.fitNonce !== p.fitNonce) {
        if (s.mode === 'design') {
          const { yaw, pitch, fov } = vp.rig.state;
          vp.moveTo(vp.rig.frame(framePoints(s.isolatedId ?? s.selectedId), { yaw, pitch, fov }, s.isolatedId ?? s.selectedId ? [0.74, 0.6] : heroFraction), 420);
        } else if (s.mode === 'tunnel') { const { yaw, pitch, fov } = vp.rig.state; vp.moveTo(tunnelFrame(vp, s, s.tunnel.view === 'free' ? { yaw, pitch, fov } : s.tunnel.view), 420); }
        else vp.moveTo(sectionFrame(vp, vp.rig.state.y), 300);
      }
      if (s.section !== p.section || s.mode !== p.mode || s.tunnel.source !== p.tunnel.source) vp.setHold(s.mode === 'tunnel' ? s.tunnel.source === 'steady' && (s.section.status === 'solving' || (s.section.status === 'ready' && !s.section.planeDone && s.speedKmh > 0)) : s.mode === 'section' && (s.section.status === 'solving' || (s.section.status === 'ready' && !(s.section.field && s.section.lines))));
      const visible = s.mode === 'section' && s.speedKmh > 0 && s.section.status === 'ready';
      const was = p.mode === 'section' && p.speedKmh > 0 && p.section.status === 'ready';
      if (visible !== was || s.section.field !== p.section.field || s.section.lines !== p.section.lines)
        vp.setFlow(visible ? s.section.field : null, visible ? s.section.lines : null, s.stationY);
    });
    if (params.has('instrument')) (window as unknown as { __strata: unknown }).__strata = { vp, get, set, client, evaluatedOf, tunnel, ...actions };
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
      if (get().overlay) { if (e.key === 'Escape') set({ overlay: null }); return; }
      if (typing) return;
      if (cmd && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
      if (cmd && k === 'y') { e.preventDefault(); redo(); return; }
      if (cmd || e.altKey) return;
      if (k === 'f') { e.preventDefault(); fit(); }
      else if (get().mode === 'tunnel' && (k === '2' || k === '4')) { e.preventDefault(); tunnel.tunnelView(k === '2' ? 'side' : 'oblique'); }
      else if (get().mode === 'tunnel' && get().tunnel.source === 'run' && t === document.body && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); tunnel.step(e.key === 'ArrowLeft' ? -1 : 1); }
      else if (k >= '1' && k <= '4') { e.preventDefault(); setView((['top', 'side', 'rear', 'hero'] as const)[Number(k) - 1]); }
      else if (e.key === ' ' && get().mode !== 'design') {
        // A button reached with the keyboard keeps Space for itself. One left focused by a click does not.
        if (t instanceof HTMLButtonElement) { if (!byPointer) return; t.blur(); }
        e.preventDefault();
        if (get().mode === 'tunnel') { if (get().tunnel.source === 'run') tunnel.togglePlay(); } else set({ playing: !get().playing });
      }
      else if (e.key === 'Escape') { const s = get(); if (s.draft) cancelGesture(); else if (s.sketch) set({ sketch: false }); else if (s.mode === 'tunnel' && s.tunnel.probe) tunnel.setProbe(null); else if (s.isolatedId) isolate(null); else select(null); }
    };
    // The last second of work is written when the tab is hidden or closed.
    const onHide = () => { if (document.visibilityState === 'hidden') void flushSave(); };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onHide);
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointer, true);
    return () => { document.removeEventListener('visibilitychange', onHide); window.removeEventListener('pagehide', onHide); window.removeEventListener('keydown', onKey); window.removeEventListener('pointerdown', onPointer, true); };
  }, []);

  return (
    <div className={`app mode-${mode}`}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) void importDesign(f); }}>
      <TitleRail />
      <main className="stage">
        <canvas ref={canvas} aria-label="Rear wing model" />
        {failure && <div className="stage-message full"><div><p>This browser could not start WebGL 2. {failure}</p></div></div>}
        {ready && <Workspace />}
      </main>
      <BottomStrip />
    </div>
  );
}

/** Space the docked panels take from the stage. */
function insetsOf(s: State) {
  if (s.mode === 'tunnel') return { left: 0, right: s.inspectorOpen ? (innerWidth < 1100 ? 264 : 296) : 0, top: TUNNEL_HEAD, bottom: TUNNEL_DOCK + (shownRun(s) ? TRANSPORT : 0) };
  const bottom = s.mode === 'section' ? PLOT_HEIGHT : !s.doc.assembly.elementOrder.length ? 0 : s.tool === 'section' ? EDITOR_HEIGHT : s.tool === 'mechanism' && hasMotion(s.doc.assembly) ? DOCK_HEIGHT : 0;
  return { left: s.toolsOpen ? 44 : 0, right: s.inspectorOpen ? (innerWidth < 1100 ? 264 : 296) : 0, top: 0, bottom };
}

/** Everything drawn over the model. */
function Workspace() {
  useCamera();
  const { mode, tool, overlay, inspectorOpen } = useStore((s) => s);
  const blank = useStore((s) => s.doc.assembly.elementOrder.length === 0);
  const inset = useStore((s) => insetsOf(s).right);
  const left = useStore((s) => insetsOf(s).left);
  const design = mode === 'design' && !overlay;
  return (
    <>
      {mode === 'section' && (blank ? <div className="stage-message full"><div><p>There is no wing to cut yet.</p><button type="button" className="button" onClick={() => setMode('design')}>Back to Design</button></div></div> : <SectionStage />)}
      {design && blank && <BlankSheet />}
      {mode === 'tunnel' && !overlay && <TunnelStage />}
      {mode !== 'compare' && mode !== 'tunnel' && <LoadArrow />}
      {design && tool === 'mechanism' && <MechanismOverlay />}
      {mode !== 'tunnel' && <HandlesOverlay />}
      {design && <><SpanOverlay /><DefectMarks /></>}
      {mode !== 'compare' && mode !== 'tunnel' && <Readout />}
      {design && !blank && tool === 'section' && <SectionEditor left={left} right={inset} />}
      {design && !blank && tool === 'mechanism' && <MechanismDock left={left} right={inset} />}
      {mode === 'compare' && <CompareStage right={inset} />}
      {mode !== 'compare' && mode !== 'tunnel' && !overlay && <ToolStrip />}
      {inspectorOpen && !overlay && <Inspector />}
      <Hints />
      {overlay === 'new' && <NewWing />}
      {overlay === 'designs' && <MyDesigns />}
    </>
  );
}

function TitleRail() {
  const { doc, saveStatus, saveProblem, mode, pose, overlay, compare } = useStore((s) => s);
  const frozen = useStore((s) => s.mode === 'tunnel' && s.tunnel.source === 'run');
  const moves = hasMotion(doc.assembly);
  const blank = !doc.assembly.elementOrder.length;
  const primary = mode === 'compare' ? { label: 'Back to design', run: () => setMode('design'), off: false }
    : moves ? { label: 'Compare modes', run: compareModes, off: false }
      : mode === 'design' ? { label: 'Solve section', run: () => setMode('section'), off: blank }
        : { label: 'Compare revisions', run: () => compareRevisions(), off: blank };
  const toMode = (m: Mode) => { set({ overlay: null }); if (m !== 'compare') setMode(m); else if (mode !== 'compare') { if (compare.tab === 'modes' && !moves) compareRevisions(); else showCompare(compare.tab); } };
  const toggle = (o: 'new' | 'designs') => set({ overlay: overlay === o ? null : o });
  return (
    <header className="rail">
      <div className="rail-left">
        <span className="wordmark">{BRAND.name}</span>
        <button type="button" className="rail-button" aria-expanded={overlay === 'new'} onClick={() => toggle('new')}>New wing</button>
        <button type="button" className="rail-button" aria-expanded={overlay === 'designs'} onClick={() => toggle('designs')}>My designs</button>
        <ProjectMenu name={doc.name} />
        {saveStatus === 'error'
          ? <button type="button" className="save error" title={`${saveProblem} Click to try again.`} data-testid="save-state" data-state="error" onClick={() => void retrySave()}>Not saved, retry</button>
          : <span className="save" role="status" data-testid="save-state" data-state={saveStatus}>{{ loading: 'Opening', saved: 'Saved', saving: 'Saving' }[saveStatus]}</span>}
      </div>
      <Segmented<Mode> label="Mode" value={mode} onChange={toMode}
        options={[{ value: 'design', label: 'Design' }, { value: 'section', label: 'Section' }, { value: 'tunnel', label: 'Tunnel' }, { value: 'compare', label: 'Compare' }]} />
      <div className="rail-right">
        {mode !== 'compare' && !frozen && moves && <Segmented compact label="Wing position" value={pose} onChange={setPose} options={[{ value: 'corner', label: 'Corner' }, { value: 'straight', label: 'Straight' }]} />}
        <button type="button" className="primary" disabled={primary.off} onClick={primary.run}>{primary.label}</button>
      </div>
    </header>
  );
}

function ProjectMenu({ name }: { name: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(name);
  const root = useRef<HTMLDivElement>(null);
  const blank = useStore((s) => s.doc.assembly.elementOrder.length === 0);
  useEffect(() => setText(name), [name, open]);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);
  const apply = () => commit(rename(get().doc, text));
  const run = (f: () => void) => () => { setOpen(false); f(); };
  return (
    <div className="project" ref={root} onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); } }}>
      <button type="button" className="project-name" aria-expanded={open} title={name} onClick={() => setOpen(!open)}>{name}</button>
      {open && (
        <div className="menu">
          <label className="field"><span>Name</span><input value={text} maxLength={80} onChange={(e) => setText(e.target.value)} onBlur={apply} onKeyDown={(e) => { if (e.key === 'Enter') apply(); }} /></label>
          <div className="menu-list">
            <button type="button" onClick={run(() => void saveVersion())}>Save version<em>Ctrl S</em></button>
            <button type="button" onClick={run(() => set({ overlay: 'designs' }))}>Versions and recovery</button>
            <button type="button" onClick={run(() => compareRevisions())}>Compare revisions</button>
          </div>
          <h3>Export</h3>
          <div className="menu-list">
            <button type="button" onClick={run(() => exportDesign())}>Export JSON<em>Backup, transfer</em></button>
            <button type="button" disabled={blank} onClick={run(exportGlb)}>Export GLB<em>3D viewers</em></button>
            <button type="button" disabled={blank} onClick={run(exportAnalysis)}>Export surfaces<em>Tagged STL for analysis</em></button>
          </div>
        </div>
      )}
    </div>
  );
}

const TOOLS: { id: ToolName; label: string }[] = [
  { id: 'shape', label: 'Select and shape' }, { id: 'section', label: 'Section curves' }, { id: 'span', label: 'Span stations' }, { id: 'mechanism', label: 'Mechanism' },
];

function ToolStrip() {
  const { toolsOpen, view: current, isolatedId, selectedId, guide, keepSlots, mode, playing, inspectorOpen, tool } = useStore((s) => s);
  const blank = useStore((s) => s.doc.assembly.elementOrder.length === 0);
  const history = useStore((s) => s.past.length > 0);
  const ahead = useStore((s) => s.future.length > 0);
  if (!toolsOpen) return <button type="button" className="strip-tab" aria-label="Show tools" onClick={() => set({ toolsOpen: true })}><Icon name="unfold" /></button>;
  const Tool = (p: { icon: string; label: string; on?: boolean; off?: boolean; run: () => void }) => (
    <button type="button" className="tool" aria-label={p.label} aria-pressed={p.on} disabled={p.off} onClick={p.run}><Icon name={p.icon} /><span className="tool-tip">{p.label}</span></button>
  );
  return (
    <nav className="tools" aria-label="Tools">
      {mode === 'design' && <>
        <PartsMenu />
        {TOOLS.map((t) => <Tool key={t.id} icon={t.id} label={t.label} on={tool === t.id} off={blank && t.id !== 'shape'} run={() => setTool(t.id)} />)}
        <hr />
      </>}
      {(['hero', 'rear', 'side', 'top'] as const).map((v) => <Tool key={v} icon={v} label={`${VIEWS[v].label} view, ${{ top: 1, side: 2, rear: 3, hero: 4 }[v]}`} on={mode === 'design' && current === v} run={() => setView(v)} />)}
      <Tool icon="fit" label="Fit, F" run={fit} />
      <hr />
      <Tool icon="undo" label="Undo, Ctrl Z" off={!history} run={undo} />
      <Tool icon="redo" label="Redo, Ctrl Shift Z" off={!ahead} run={redo} />
      <hr />
      {mode === 'design' && <Tool icon="isolate" label={isolatedId ? 'Show all parts' : 'Isolate selection'} on={!!isolatedId} off={!selectedId && !isolatedId} run={() => isolate(isolatedId ? null : selectedId)} />}
      <Tool icon="slots" label="Keep downstream slots" on={keepSlots} run={() => set({ keepSlots: !keepSlots })} />
      {mode === 'design' && <Tool icon="guide" label="2026 Guide" on={guide} off={blank} run={() => set({ guide: !guide, ...(guide ? {} : { inspectorOpen: true }) })} />}
      {mode === 'section' && <Tool icon={playing ? 'pause' : 'play'} label={playing ? 'Pause tracers, Space' : 'Play tracers, Space'} run={() => set({ playing: !playing })} />}
      <span className="spacer" />
      <Tool icon="inspector" label={inspectorOpen ? 'Fold inspector' : 'Open inspector'} on={inspectorOpen} run={() => set({ inspectorOpen: !inspectorOpen })} />
      <Tool icon="fold" label="Hide tools" run={() => set({ toolsOpen: false })} />
    </nav>
  );
}

function BottomStrip() {
  const { mode, stationY, pose, view: v, section, notice, quiet, panels, scrub, compare, tunnel: t } = useStore((s) => s);
  const run = useStore(shownRun);
  const blank = useStore((s) => s.doc.assembly.elementOrder.length === 0);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!notice) return;
    setVisible(true);
    const t = setTimeout(() => setVisible(false), notice.action ? 9000 : 5200);
    return () => clearTimeout(t);
  }, [notice]);
  const solved = compare.cases?.filter((c) => c.result).length ?? 0;
  const solve = blank ? 'No wing yet' : mode === 'compare' ? { idle: 'Nothing to solve', solving: 'Solving both sides', ready: solved === 2 ? 'Both sides solved' : solved === 1 ? 'One side solved' : 'Neither side solved' }[compare.status]
    : mode === 'tunnel' && t.source === 'run' ? (run ? `Snapshot ${t.frame + 1} of ${run.frames.length}` : 'No run open')
      : section.status === 'ready' && section.result ? `Solved in ${section.result.ms.toFixed(0)} ms, ${section.result.solution.n} panels`
      : { idle: 'Not solved', solving: `Solving, ${panels} panels per contour`, stale: 'Out of date', rejected: 'No solution at this cut', error: 'Solver error', ready: '' }[section.status];
  return (
    <footer className="strip">
      <span>mm, deg</span>
      {mode !== 'compare' && !(mode === 'tunnel' && t.source === 'run') && <span className="num">Y {stationY < 0 ? `−${-stationY}` : stationY}</span>}
      <span>{mode === 'design' ? (v === 'free' ? 'Free view' : VIEWS[v].label) : mode === 'section' ? 'Section plane' : mode === 'tunnel' ? 'Tunnel plane' : 'Side by side'}</span>
      {mode !== 'compare' && !(mode === 'tunnel' && t.source === 'run') && <span>{scrub !== null ? 'Between positions' : pose === 'corner' ? 'Corner' : 'Straight'}</span>}
      <span className={visible && notice ? `notice ${notice.tone}` : 'notice'} role="status" aria-live="polite">{visible && notice ? notice.text : ''}{visible && notice?.action && <button type="button" onClick={() => { setVisible(false); notice.action?.run(); }}>{notice.action.label}</button>}</span>
      <span data-testid="solve-state" data-status={mode === 'compare' ? compare.status : section.status}>{solve}</span>
      <button type="button" className="strip-button" aria-pressed={quiet} title="30 fps while moving, shorter refinement" onClick={() => set({ quiet: !quiet })}>Quiet</button>
    </footer>
  );
}
