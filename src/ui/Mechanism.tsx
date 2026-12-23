import { useEffect, useMemo, useRef, useState } from 'react';
import { get, set, shownDoc, useStore } from '../store/store';
import { build, commit, edit, notify, setPose, setScrub, setStation, setView } from '../store/actions';
import { cutOf, sweepOf } from '../store/derived';
import { compareModes, angleText } from '../store/compare';
import { evaluatedOf } from '../store/store';
import { findPart, hasMotion, isWingElement, movingElements, wingElements, type DesignDocument } from '../model/document';
import { addHinge, removeHinge } from '../model/construct';
import { clamp } from '../model/commands';
import { highRotation, largerOpening, seedTravel, setMotion, setMoving, type PresetResult } from '../model/mechanism';
import { cutBodies } from '../geometry/evaluate';
import { rotateContour, rotatePlanar } from '../geometry/motion';
import { clearTravel, findHinge, sweepable } from '../geometry/sweep';
import { polylineGap } from '../geometry/planar';
import { sectionContour } from '../geometry/section';
import { kuttaProblem } from '../solver/section';
import { Icon, NumberField, Row, Segmented, Switch } from './controls';
import { contourPath, fmt, minus } from './format';
import { useCamera } from './view';

export const DOCK_HEIGHT = 212;

/** Angle of the group that is on screen: an endpoint, or a place between them while scrubbing. */
export const shownAngle = (doc: DesignDocument, pose: 'corner' | 'straight', scrub: number | null): number => {
  const m = doc.assembly.motion;
  return scrub !== null ? m.cornerAngle + (m.straightAngle - m.cornerAngle) * scrub : pose === 'corner' ? m.cornerAngle : m.straightAngle;
};

/** Work that takes longer than a frame runs after the busy state has been painted. */
function useBusy(): [string | null, (label: string, run: () => void) => void] {
  const [busy, setBusy] = useState<string | null>(null);
  return [busy, (label, run) => {
    if (busy) return;
    setBusy(label);
    requestAnimationFrame(() => setTimeout(() => { try { run(); } finally { setBusy(null); } }, 0));
  }];
}

export function MechanismPanel() {
  const doc = useStore(shownDoc);
  const committed = useStore((s) => s.doc);
  const [busy, work] = useBusy();
  const m = doc.assembly.motion;
  const pivot = doc.assembly.parts.some((p) => p.kind === 'pivot');
  const moves = hasMotion(doc.assembly);
  const report = useMemo(() => (sweepable(committed) ? sweepOf(committed) : null), [committed]);
  const kutta = useMemo(() => (moves ? kuttaProblem(cutOf(doc, 0, 'straight').cut.elements) : null), [doc, moves]);
  if (!pivot) {
    return (
      <>
        <header className="panel-head"><h2>Mechanism</h2></header>
        <p className="note">{doc.assembly.elementOrder.length < 2 ? 'A hinge needs a flap. Add one from the parts menu.' : 'These flaps are fixed. A hinge lets them turn together between a Corner and a Straight position.'}</p>
        <button type="button" className="button wide" disabled={doc.assembly.elementOrder.length < 2} onClick={() => build(addHinge(get().doc), 'Hinge added') && set({ selectedId: null })}>Add a hinge</button>
      </>
    );
  }
  const apply = (r: PresetResult | null, failed: string) => { if (!r) { notify(failed, 'warning'); return; } commit(r.doc); notify(r.note); setPose('corner'); };
  const put = (q: Parameters<typeof setMotion>[1]) => edit((d) => setMotion(d, q));
  const c = report?.collision;
  const t = report?.tightest;
  const order = wingElements(doc.assembly);
  return (
    <>
      <header className="panel-head"><h2>Mechanism</h2></header>
      <div className="group first">
        <h3>Moving group</h3>
        {order.map((e, i) => i === 0
          ? <div key={e.id} className="switch fixed"><span>{e.name}</span><em>fixed</em></div>
          : <Switch key={e.id} label={e.name} checked={e.movableInboard} onChange={(v) => edit((d) => setMoving(d, e.id, v))} />)}
        <p className="note">The group turns as one rigid body. Its hinge ribs and any Gurney go with it. The outboard ends beyond Y {fmt(m.fixedFromAbsY, 0)} mm stay fixed.</p>
      </div>
      <div className="group">
        <h3>Hinge and endpoints</h3>
        <div className="fields">
          <NumberField label="Hinge X" unit="mm" value={m.axisX} onCommit={(axisX) => put({ axisX: clamp(axisX, 0, 1000) })} />
          <NumberField label="Hinge Z" unit="mm" value={m.axisZ} onCommit={(axisZ) => put({ axisZ: clamp(axisZ, 400, 1200) })} />
          <NumberField label="Corner angle" unit="°" digits={1} step={0.5} value={m.cornerAngle} onCommit={(v) => put({ cornerAngle: clamp(v, -30, 30) })} hint="Turn from the drawn position. 0 is as drawn." />
          <NumberField label="Straight angle" unit="°" digits={1} step={0.5} value={m.straightAngle} onCommit={(v) => put({ straightAngle: clamp(v, -270, 90) })} hint="Negative lowers the incidence" />
          <NumberField label="Travel time" unit="ms" digits={0} step={50} value={m.durationMs} onCommit={(v) => put({ durationMs: clamp(v, 80, 4000) })} hint="Animation only. Nothing is solved between the endpoints." />
          <NumberField label="Moves within |Y|" unit="mm" digits={0} step={5} value={m.movableToAbsY} onCommit={(v) => { const to = clamp(v, 60, doc.assembly.halfSpan - 6); put({ movableToAbsY: to, fixedFromAbsY: Math.max(to + 5, Math.min(m.fixedFromAbsY, doc.assembly.halfSpan)) }); }} />
        </div>
      </div>
      <div className="group">
        <h3>Presets</h3>
        <div className="presets">
          <button type="button" aria-pressed={m.preset === 'seed'} disabled={!!busy} onClick={() => apply(seedTravel(get().doc), '')}><b>Seed travel, 10°</b><span>The RW-01 choice</span></button>
          <button type="button" aria-pressed={m.preset === 'larger-opening'} disabled={!!busy} onClick={() => work('larger', () => apply(largerOpening(get().doc), ''))}><b>{busy === 'larger' ? 'Checking travel' : 'Larger opening'}</b><span>Turns until the slot is 60 mm</span></button>
          <button type="button" aria-pressed={m.preset === 'high-rotation'} disabled={!!busy} onClick={() => work('high', () => apply(highRotation(get().doc), 'No hinge position clears half a turn for this wing. Your mechanism is unchanged.'))}><b>{busy === 'high' ? 'Searching for a hinge' : 'High rotation'}</b><span>Sandbox. Half a turn, flaps end inverted</span></button>
        </div>
      </div>
      <div className="group" data-testid="travel" data-clear={report ? String(!c) : ''}>
        <h3>Travel check</h3>
        {!moves ? <p className="note">{movingElements(doc.assembly).length ? 'Corner and Straight have the same angle, so nothing moves.' : 'No element is in the moving group.'}</p>
          : c ? (
            <>
              <p className="note warn" role="alert">{c.moving.label} touches {c.fixed.label.toLowerCase()} after {fmt(Math.abs(c.angle - m.cornerAngle), 1)}° of {fmt(Math.abs(m.straightAngle - m.cornerAngle), 1)}°, at Y {fmt(c.y, 0)} mm.</p>
              <button type="button" className="button wide" onClick={() => { setStation(c.y); setView('side'); setScrub(c.fraction); }}>Show the contact</button>
              <button type="button" className="button wide" disabled={!!busy} onClick={() => work('stop', () => { const a = clearTravel(evaluatedOf(get().doc)); if (a === null) { notify('The group is blocked almost at once. Move the hinge instead.', 'warning'); return; } put({ straightAngle: a }); notify(`Travel now stops at ${angleText(a)}, before the contact.`); })}>{busy === 'stop' ? 'Checking travel' : 'Stop before the contact'}</button>
              <button type="button" className="button wide" disabled={!!busy} onClick={() => work('hinge', () => { const h = findHinge(get().doc); if (!h) { notify('No hinge within 120 mm clears this travel. Shorten the travel instead.', 'warning'); return; } put({ axisX: h.axisX, axisZ: h.axisZ }); notify(`Hinge moved to X ${fmt(h.axisX, 0)}, Z ${fmt(h.axisZ, 0)}. The travel is clear by ${fmt(h.tightest, 1)} mm.`); })}>{busy === 'hinge' ? 'Searching' : 'Move the hinge to clear it'}</button>
              <p className="note">Your draft is kept either way.</p>
            </>
          ) : t && report ? (
            <div className="rows">
              <Row label="Contact">None</Row>
              <Row label="Least clearance">{fmt(t.gap, 2)} mm</Row>
              <Row label="Where">{fmt(t.angle, 1)}°, Y {fmt(t.y, 0)}</Row>
              <Row label="Between"><span className="between">{t.moving}, {t.fixed.toLowerCase()}</span></Row>
              <Row label="Planes, steps" title="Each step is no larger than the clearance allows, so contact between steps cannot be missed in a tested plane">{report.planes}, {report.steps}</Row>
            </div>
          ) : null}
      </div>
      {moves && (
        <div className="group">
          <h3>2D load in Straight</h3>
          {kutta ? <p className="note warn" data-testid="kutta-status">{kutta}</p> : <p className="note" data-testid="kutta-status">Every trailing edge still points into the outflow, so both endpoints can be solved.</p>}
          <button type="button" className="quiet-button wide" onClick={compareModes}>Compare both endpoints</button>
        </div>
      )}
      <div className="group"><div className="action-row"><button type="button" className="quiet-button" onClick={() => { edit(removeHinge); setPose('corner'); notify('Hinge removed. The flaps are fixed in their Corner position.'); }}>Remove the hinge</button></div></div>
    </>
  );
}

interface LensShape { id: string; d: Float64Array; moving: boolean }

/** Magnified side view around one clearance, at a stated scale. */
function Lens(props: { title: string; shapes: LensShape[]; a: readonly number[]; b: readonly number[]; label: string; note?: string; width: number; height: number; overlap?: { from: number; to: number; z: number; text: string } }) {
  const { shapes, a, b, width: w, height: h, overlap } = props;
  const gap = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const want = Math.min(9, Math.max(0.3, (h * 0.42) / Math.max(4, gap)));
  const k = overlap ? Math.min(want, (w * 0.5) / Math.max(8, Math.abs(overlap.to - overlap.from))) : want;
  const cx = (a[0] + b[0]) / 2;
  const cz = (a[1] + b[1]) / 2;
  const at = (x: number, z: number): [number, number] => [w * 0.44 + (x - cx) * k, h * 0.5 - (z - cz) * k];
  const p = at(a[0], a[1]);
  const q = at(b[0], b[1]);
  const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
  const [ux, uy] = l > 0.01 ? [(q[0] - p[0]) / l, (q[1] - p[1]) / l] : [0, 1];
  const s = Math.min(6, l * 0.4);
  const tip = (t: [number, number], f: number) => `M${t[0] + f * ux * s - uy * s * 0.5} ${t[1] + f * uy * s + ux * s * 0.5}L${t[0]} ${t[1]}L${t[0] + f * ux * s + uy * s * 0.5} ${t[1] + f * uy * s - ux * s * 0.5}`;
  const bar = k < 2 ? 50 : 10;
  return (
    <figure className="lens" style={{ width: w }}>
      <svg width={w} height={h} role="img" aria-label={`${props.title}: ${props.label}`}>
        {shapes.map((q2) => <path key={q2.id} className={q2.moving ? 'moving' : 'still'} d={contourPath(q2.d, at)} />)}
        <path className="gap-arrow" d={`M${p[0]} ${p[1]}L${q[0]} ${q[1]}${tip(p, 1)}${tip(q, -1)}`} />
        <text x={Math.min(w - 8, Math.max(p[0], q[0]) + 9)} y={(p[1] + q[1]) / 2 + 4}>{props.label}</text>
        {overlap && (() => { const y = h - 32; const x0 = at(overlap.from, 0)[0]; const x1 = at(overlap.to, 0)[0]; return <g className="overlap"><path d={`M${x0} ${y - 5}v10M${x1} ${y - 5}v10M${x0} ${y}H${x1}`} /><path className="leader" d={`M${x0} ${at(0, overlap.z)[1]}V${y}M${x1} ${at(0, overlap.z)[1]}V${y}`} /><text x={(x0 + x1) / 2} y={y + 17} textAnchor="middle">{overlap.text}</text></g>; })()}
        <g className="lens-bar"><path d={`M${w - 14 - bar * k} ${h - 10}h${bar * k}`} /><text x={w - 14 - (bar * k) / 2} y={h - 14} textAnchor="middle">{bar} mm</text></g>
      </svg>
      <figcaption>{props.title}{props.note && <span>{props.note}</span>}</figcaption>
    </figure>
  );
}

/** Scrub bar with magnified clearances at the angle on screen. */
export function MechanismDock({ left, right }: { left: number; right: number }) {
  const s = useStore((q) => q);
  const doc = shownDoc(s);
  const m = doc.assembly.motion;
  const raf = useRef(0);
  const [playing, setPlaying] = useState(false);
  const moves = hasMotion(doc.assembly);
  const angle = shownAngle(doc, s.pose, s.scrub);
  const y = clamp(s.stationY, -m.movableToAbsY + 1, m.movableToAbsY - 1);
  const [w, setW] = useState(900);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => { const el = root.current; if (!el) return; const o = new ResizeObserver(() => setW(el.clientWidth)); o.observe(el); return () => o.disconnect(); }, []);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const view = useMemo(() => {
    const ev = evaluatedOf(doc);
    const order = doc.assembly.elementOrder;
    const shapes: LensShape[] = order.flatMap((id) => {
      const p = findPart(doc, id);
      if (!p || !isWingElement(p)) return [];
      const c = sectionContour(ev.loft(id).paramsAt(y), 90);
      return [{ id, d: p.movableInboard ? rotateContour(m, angle, c) : c, moving: p.movableInboard }];
    });
    const i = shapes.findIndex((q) => q.moving);
    const ahead = shapes[i - 1];
    const first = shapes[i];
    const te = ahead && [(ahead.d[0] + ahead.d[ahead.d.length - 2]) / 2, ahead.d[1]];
    const slot = ahead && first ? polylineGap(ahead.d, first.d) : null;
    let nose = Infinity;
    if (first) for (let k = 0; k < first.d.length; k += 2) nose = Math.min(nose, first.d[k]);
    // Everything fixed at this station, hardware included.
    const hard = moves ? cutBodies(ev, y).hardware.flatMap((c) => (c.outline ? [{ id: c.bodyId, moving: c.group === 'moving', d: c.group === 'moving' ? rotateContour(m, angle, c.outline()) : c.outline() }] : [])) : [];
    return { shapes: [...hard, ...shapes], slot, overlap: ahead && te && first ? { from: nose, to: te[0], z: te[1], text: `${te[0] >= nose ? 'Overlap' : 'Open by'} ${fmt(Math.abs(te[0] - nose), 1)} mm` } : undefined };
  }, [doc, m, angle, y, moves]);
  const report = useMemo(() => (sweepable(s.doc) ? sweepOf(s.doc) : null), [s.doc]);
  const near = report?.collision ? null : report?.tightest ?? null;
  const tight = useMemo(() => {
    if (!near) return null;
    const ev = evaluatedOf(s.doc);
    const mo = s.doc.assembly.motion;
    const { lifting, hardware } = cutBodies(ev, near.y);
    const all = [...lifting.map((c) => ({ id: c.elementId, g: c.group, d: c.contour(80) })), ...hardware.flatMap((c) => (c.outline ? [{ id: c.bodyId, g: c.group, d: c.outline() }] : []))];
    return all.map((c) => ({ id: c.id, moving: c.g === 'moving', d: c.g === 'moving' ? rotateContour(mo, near.angle, c.d) : c.d }));
  }, [near, s.doc]);

  if (!moves) return null;
  const f = s.scrub ?? (s.pose === 'corner' ? 0 : 1);
  const travel = Math.abs(m.straightAngle - m.cornerAngle);
  const stop = () => { cancelAnimationFrame(raf.current); setPlaying(false); };
  const play = () => {
    if (playing) { stop(); return; }
    const from = f > 0.5 ? 1 : 0;
    const t0 = performance.now();
    const ms = Math.max(1600, m.durationMs * 2);
    setPlaying(true);
    const tick = (now: number) => {
      const t = Math.min(1, (now - t0) / ms);
      const e = t * t * (3 - 2 * t);
      setScrub(from === 0 ? e : 1 - e);
      if (t < 1) raf.current = requestAnimationFrame(tick);
      else { setPlaying(false); setPose(from === 0 ? 'straight' : 'corner'); }
    };
    raf.current = requestAnimationFrame(tick);
  };
  const lensW = Math.min(300, Math.max(150, (w - 300) / 2));
  const lh = DOCK_HEIGHT - 34;
  const hit = report?.collision;
  return (
    <section className="mechanism-dock" ref={root} style={{ left, right, height: DOCK_HEIGHT }} aria-label="Travel preview" data-testid="mechanism-dock">
      <div className="scrub">
        <div className="scrub-head"><h2>Travel</h2><b className="num" data-testid="travel-angle">{fmt(angle, 1)}°</b></div>
        <div className="scrub-track">
          <input className="range" type="range" min={0} max={1000} step={1} value={Math.round(f * 1000)} aria-label="Travel from Corner to Straight" aria-valuetext={`${fmt(angle, 1)} degrees`}
            onChange={(e) => { stop(); setScrub(Number(e.target.value) / 1000); }} onKeyDown={(e) => { if (e.key === ' ') { e.preventDefault(); e.stopPropagation(); play(); } }} />
          {hit && <i className="contact" style={{ left: `calc(4px + (100% - 8px) * ${hit.fraction})` }} title={`First contact at ${fmt(hit.angle, 1)}°`} />}
          {near && travel > 0 && <i className="near" style={{ left: `calc(4px + (100% - 8px) * ${Math.abs(near.angle - m.cornerAngle) / travel})` }} title={`Least clearance ${fmt(near.gap, 2)} mm`} />}
        </div>
        <div className="scrub-ends"><button type="button" onClick={() => { stop(); setPose('corner'); }}>Corner {angleText(m.cornerAngle)}</button><button type="button" onClick={() => { stop(); setPose('straight'); }}>Straight {angleText(m.straightAngle)}</button></div>
        <div className="scrub-actions">
          <button type="button" className="button" onClick={play}><Icon name={playing ? 'pause' : 'play'} />{playing ? 'Stop' : 'Play the travel'}</button>
          <Segmented compact label="Camera" value={s.view === 'side' ? 'side' : 'hero'} onChange={(v) => setView(v)} options={[{ value: 'side', label: 'Side' }, { value: 'hero', label: '3D' }]} />
        </div>
        <p className="note">{s.scrub !== null ? 'Geometry only. The flow is solved at the two endpoints.' : hit ? `Contact at ${fmt(hit.angle, 1)}°. The marker shows where.` : 'Drag to move the flaps through their travel.'}</p>
      </div>
      {view.slot && <Lens title="First slot now" note={`Y ${fmt(y, 0)}`} shapes={view.shapes} a={view.slot.from} b={view.slot.to} label={`${fmt(view.slot.gap, 2)} mm`} overlap={view.overlap} width={lensW} height={lh} />}
      {near && tight && w > 720 && <Lens title="Least clearance in the travel" note={`${fmt(near.angle, 1)}°, Y ${fmt(near.y, 0)}`} shapes={tight} a={near.from} b={near.to} label={`${fmt(near.gap, 2)} mm`} width={lensW} height={lh} />}
    </section>
  );
}

/** Both endpoints of the moving group, drawn over the model while the mechanism is open. */
export function MechanismOverlay() {
  const vp = useCamera();
  const s = useStore((q) => q);
  const doc = shownDoc(s);
  const m = doc.assembly.motion;
  const y = clamp(s.stationY, -m.movableToAbsY + 1, m.movableToAbsY - 1);
  const data = useMemo(() => {
    if (s.tool !== 'mechanism' || !hasMotion(doc.assembly)) return null;
    const ev = evaluatedOf(doc);
    return movingElements(doc.assembly).map((e) => { const c = sectionContour(ev.loft(e.id).paramsAt(y), 48); return { id: e.id, corner: rotateContour(m, m.cornerAngle, c), straight: rotateContour(m, m.straightAngle, c), tail: [c[0], c[1]] as [number, number] }; });
  }, [doc, m, y, s.tool]);
  if (!vp || !data || s.mode !== 'design') return null;
  const at = (x: number, z: number) => vp.project([x, y, z]);
  const last = data[data.length - 1];
  const arc = last ? Array.from({ length: 49 }, (_, i) => at(...rotatePlanar(m, m.cornerAngle + ((m.straightAngle - m.cornerAngle) * i) / 48, last.tail[0], last.tail[1])).map((v) => v.toFixed(1)).join(' ')).join('L') : '';
  const hit = sweepable(s.doc) && !s.draft ? sweepOf(s.doc).collision : null;
  const p = hit && vp.project([hit.at[0], hit.y, hit.at[1]]);
  return (
    <svg className="section-overlay" width={vp.rig.width} height={vp.rig.height} aria-hidden="true">
      {data.map((d) => <g key={d.id}><path className="endpoint corner" d={contourPath(d.corner, at)} /><path className="endpoint straight" d={contourPath(d.straight, at)} /></g>)}
      <path className="endpoint-arc" d={`M${arc}`} />
      {p && <g className="contact-mark"><circle cx={p[0]} cy={p[1]} r="9" /><circle cx={p[0]} cy={p[1]} r="2" /><text x={p[0] + 14} y={p[1] + 4}>First contact, {minus((hit?.angle ?? 0).toFixed(1))}°</text></g>}
    </svg>
  );
}
