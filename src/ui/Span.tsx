import { useMemo, useRef, useState } from 'react';
import { get, set, shownDoc, useStore, type Region } from '../store/store';
import { beginGesture, cancelGesture, commit, commitGesture, edit, learn, notify, select, setView, updateGesture } from '../store/actions';
import { findPart, isWingElement, wingStations, type DesignDocument, type StationKey } from '../model/document';
import { clamp, readDip, readHeight, readParam, readShape, setCentreDip, setElementParam, setHeight, setShape, setTipRise } from '../model/commands';
import { asymmetry, breakSymmetry, insertStation, mirrorFrom, moveStation, removable, removeStation, smoothSlopes, spanReport } from '../model/stations';
import { bend, falloff, readPlanform, rotate, scale, setHalfSpan, setPlanform, translate, twist } from '../model/transform';
import { profileBox } from '../model/construct';
import { sectionPoint } from '../geometry/section';
import { evaluatedOf } from '../store/store';
import { NumberField, Row, Segmented } from './controls';
import { StationChips } from './Inspector';
import { fmt, signed } from './format';
import { useCamera } from './view';

const targetOf = (doc: DesignDocument, selected: string | null): string | null => { const p = selected ? findPart(doc, selected) : undefined; return p && isWingElement(p) ? p.id : null; };
const shape = (d: DesignDocument, r: Region, target: string | null, amount: number) => (r.kind === 'bend' ? bend(d, target, r, amount) : twist(d, target, r, amount));

type PivotName = 'nose' | 'middle' | 'tail' | 'hinge';
const pivotOf = (doc: DesignDocument, name: PivotName): { x: number; z: number } => {
  const b = profileBox(doc, 0) ?? { x0: 0, x1: 0, z0: 0, z1: 0 };
  const z = (b.z0 + b.z1) / 2;
  return name === 'hinge' ? { x: doc.assembly.motion.axisX, z: doc.assembly.motion.axisZ } : { x: name === 'nose' ? b.x0 : name === 'tail' ? b.x1 : (b.x0 + b.x1) / 2, z };
};

export function SpanPanel() {
  const doc = useStore(shownDoc);
  const s = useStore((q) => q);
  const { selectedId, editY, side, view, region } = s;
  const target = targetOf(doc, selectedId);
  const { linked, halfSpan, elementOrder: order } = doc.assembly;
  const ys = wingStations(doc.assembly);
  const shown = ys.filter((y) => !linked || y >= 0);
  const [size, setSize] = useState({ x: 100, y: 100, z: 100 });
  const [shift, setShift] = useState({ x: 0, z: 0, turn: 0 });
  const [pivot, setPivot] = useState<PivotName>('middle');
  const at = { scope: 'station', stationY: editY, keepSlots: false } as const;
  const report = useMemo(() => order.map((id) => ({ id, r: spanReport(doc, id) })), [doc, order]);
  const end = linked ? 0 : side;
  const lead = target ?? order[0];
  const plan = readPlanform(doc, lead, end);
  const put = (k: StationKey) => (v: number) => edit((d) => setElementParam(d, target as string, k, v, at));
  const i = ys.findIndex((y) => Math.abs(y - editY) < 1e-6);
  const next = ys[i + 1] ?? ys[i - 1];
  const uneven = asymmetry(doc);
  const add = () => {
    const y = Math.round((editY + next) / 2);
    const d = insertStation(get().doc, y);
    if (d === get().doc) { notify('Those stations are too close for another one between them.', 'warning'); return; }
    learn('station');
    commit(d);
    set({ editY: y, scope: 'station' });
    notify(`Station added at Y ${fmt(y, 0)}. The shape has not changed.`);
  };
  const worst = report.flatMap((q) => q.r.overshoots.map((o) => ({ ...o, name: findPart(doc, q.id)?.name ?? q.id })));
  const kink = report.flatMap((q) => q.r.stations.map((k) => ({ ...k, name: findPart(doc, q.id)?.name ?? q.id }))).sort((a, b) => b.heightStep - a.heightStep)[0];
  const r: Region = region ?? { y: 0, half: 180, amount: 0, kind: 'bend' };
  const pivotAt = pivotOf(doc, pivot);

  return (
    <>
      <header className="panel-head"><h2>Span shape</h2></header>
      <Segmented compact label="View" value={view === 'top' ? 'top' : 'rear'} onChange={(v) => setView(v)} options={[{ value: 'rear', label: 'Rear view' }, { value: 'top', label: 'Plan view' }]} />
      <label className="select-field"><span>Shape</span>
        <select value={target ?? ''} onChange={(e) => select(e.target.value || null)}><option value="">Whole wing</option>{order.map((id) => <option key={id} value={id}>{findPart(doc, id)?.name}</option>)}</select>
      </label>
      <div className="group">
        <h3>Stations</h3>
        <StationChips ys={shown} value={editY} />
        <div className="fields">
          <NumberField label="Station Y" unit="mm" digits={0} step={5} disabled={!removable(doc, editY)} value={editY} onCommit={(v) => { const q = moveStation(get().doc, editY, v); commit(q.doc); set({ editY: q.y }); }} />
          {target === null
            ? <NumberField label="Height" unit="mm" value={readHeight(doc, editY)} onCommit={(v) => edit((d) => setHeight(d, editY, v))} />
            : <NumberField label="Offset Z" unit="mm" digits={2} step={0.5} value={readParam(doc, target, 'dz', at)} onCommit={put('dz')} />}
          {target !== null && (
            <>
              <NumberField label="Offset X" unit="mm" digits={2} step={0.5} value={readParam(doc, target, 'dx', at)} onCommit={put('dx')} />
              <NumberField label="Chord" unit="mm" value={readParam(doc, target, 'chord', at)} onCommit={put('chord')} />
              <NumberField label="Local twist" unit="°" digits={2} step={0.5} value={readParam(doc, target, 'incidence', at)} onCommit={put('incidence')} hint="Incidence of this element at this station" />
              <NumberField label="Thickness" unit="%" digits={2} step={0.25} value={readShape(doc, target, at).thickness * 100} onCommit={(v) => edit((d) => setShape(d, target, 'thickness', v / 100, at))} />
            </>
          )}
        </div>
        <div className="action-row">
          <button type="button" className="quiet-button" onClick={add}>Insert station</button>
          <button type="button" className="quiet-button" onClick={() => edit((d) => smoothSlopes(d, editY, target ? [target] : undefined))}>Smooth here</button>
          <button type="button" className="quiet-button" disabled={!removable(doc, editY)} onClick={() => { edit((d) => removeStation(d, editY)); }}>Delete station</button>
        </div>
      </div>
      <div className="group">
        <h3>Planform{target === null ? '' : `, ${findPart(doc, target)?.name.toLowerCase()}`}</h3>
        <div className="fields">
          <NumberField label="Half span" unit="mm" digits={0} step={5} value={halfSpan} onCommit={(v) => edit((d) => setHalfSpan(d, v))} />
          <NumberField label="Tip sweep" unit="mm" value={plan.sweep} onCommit={(v) => edit((d) => setPlanform(d, target, { sweep: v }, end))} />
          <NumberField label="Taper" unit="%" value={plan.taper * 100} onCommit={(v) => edit((d) => setPlanform(d, target, { taper: v / 100 }, end))} hint="Tip chord over centre chord" />
          <NumberField label="Tip twist" unit="°" digits={2} step={0.5} value={plan.twist} onCommit={(v) => edit((d) => setPlanform(d, target, { twist: v }, end))} />
          {target === null && <NumberField label="Centre dip" unit="mm" value={readDip(doc)} onCommit={(v) => edit((d) => setCentreDip(d, v))} />}
          {target === null && <NumberField label="Tip rise" unit="mm" value={doc.assembly.spine.tipRise} onCommit={(v) => edit((d) => setTipRise(d, v))} />}
        </div>
      </div>
      <div className="group">
        <h3>Bend or twist a region</h3>
        <Segmented compact label="Region edit" value={r.kind} onChange={(kind) => set({ region: { ...r, kind, amount: 0 } })} options={[{ value: 'bend', label: 'Bend' }, { value: 'twist', label: 'Twist' }]} />
        <div className="fields">
          <NumberField label="Middle Y" unit="mm" digits={0} step={10} value={r.y} onCommit={(y) => set({ region: { ...r, y: clamp(y, -halfSpan, halfSpan) } })} />
          <NumberField label="Falloff" unit="mm" digits={0} step={10} value={r.half} onCommit={(half) => set({ region: { ...r, half: clamp(half, 30, 2 * halfSpan) } })} hint="Distance from the middle to where nothing changes" />
          <NumberField label={r.kind === 'bend' ? 'Raise by' : 'Turn by'} unit={r.kind === 'bend' ? 'mm' : '°'} digits={1} step={1} value={0} onCommit={(v) => { set({ region: r }); edit((d) => shape(d, r, target, clamp(v, -120, 120))); }} />
        </div>
        {region ? <button type="button" className="quiet-button wide" onClick={() => set({ region: null })}>Hide the region</button> : <button type="button" className="quiet-button wide" onClick={() => set({ region: r })}>Show the region on the wing</button>}
      </div>
      <div className="group">
        <h3>Move, turn and scale</h3>
        <label className="select-field"><span>Pivot</span><select value={pivot} onChange={(e) => setPivot(e.target.value as PivotName)}><option value="nose">Leading edge</option><option value="middle">Middle of the wing</option><option value="tail">Trailing edge</option><option value="hinge">Hinge axis</option></select></label>
        <div className="fields three">
          <NumberField label="Move X" unit="mm" value={shift.x} onCommit={(x) => setShift({ ...shift, x })} />
          <NumberField label="Move Z" unit="mm" value={shift.z} onCommit={(z) => setShift({ ...shift, z })} />
          <NumberField label="Turn" unit="°" value={shift.turn} onCommit={(turn) => setShift({ ...shift, turn: clamp(turn, -45, 45) })} />
          <NumberField label="Length" unit="%" digits={0} value={size.x} onCommit={(x) => setSize({ ...size, x: clamp(x, 25, 300) })} />
          <NumberField label="Span" unit="%" digits={0} disabled={target !== null} value={size.y} onCommit={(y) => setSize({ ...size, y: clamp(y, 25, 300) })} />
          <NumberField label="Height" unit="%" digits={0} value={size.z} onCommit={(z) => setSize({ ...size, z: clamp(z, 25, 300) })} />
        </div>
        <button type="button" className="button wide" onClick={() => {
          edit((d) => scale(rotate(translate(d, target, shift.x, shift.z), target, shift.turn, pivotAt), target, { x: size.x / 100, y: target === null ? size.y / 100 : 1, z: size.z / 100 }, pivotAt));
          setShift({ x: 0, z: 0, turn: 0 });
          setSize({ x: 100, y: 100, z: 100 });
        }}>Apply to {target === null ? 'the whole wing' : (findPart(doc, target)?.name ?? '').toLowerCase()}</button>
      </div>
      <div className="group">
        <h3>Symmetry</h3>
        {linked ? (
          <><p className="note">Left and right change together.</p><button type="button" className="button wide" onClick={() => { edit(breakSymmetry); notify('Left and right are now separate. The shape has not changed.'); }}>Edit sides separately</button></>
        ) : (
          <>
            <p className="note">{uneven < 1e-6 ? 'Sides are separate and still identical.' : `Sides are separate. The largest difference is ${fmt(uneven, 2)}.`}</p>
            <Segmented compact label="Side" value={side} onChange={(v) => set({ side: v })} options={[{ value: -1, label: 'Left' }, { value: 1, label: 'Right' }]} />
            <div className="button-pair"><button type="button" className="button" onClick={() => edit((d) => mirrorFrom(d, -1))}>Mirror left</button><button type="button" className="button" onClick={() => edit((d) => mirrorFrom(d, 1))}>Mirror right</button></div>
          </>
        )}
      </div>
      <div className="group">
        <h3>Surface continuity</h3>
        <div className="rows">
          <Row label="Position, tangent">Continuous</Row>
          {kink && <Row label="Largest curvature step" title="Change in the second derivative of leading-edge height across a station">{fmt(kink.heightStep, 2)} 1/m at Y {fmt(kink.y, 0)}</Row>}
        </div>
        {worst.length > 0
          ? <><p className="note warn">{worst[0].name} overshoots its stations near Y {fmt(worst[0].y, 0)}.</p><button type="button" className="quiet-button wide" onClick={() => edit((d) => smoothSlopes(d))}>Smooth every station</button></>
          : <p className="note">No value overshoots its neighbouring stations.</p>}
      </div>
    </>
  );
}

const RULER = 46;

/** Span ruler with movable stations, and the region being bent or twisted. */
export function SpanOverlay() {
  const vp = useCamera();
  const doc = useStore(shownDoc);
  const s = useStore((q) => q);
  const drag = useRef<{ kind: 'station' | 'bend' | 'edge'; y: number; x: number; from: number; pointer: number } | null>(null);
  const [live, setLive] = useState<string | null>(null);
  if (!vp || s.mode !== 'design' || s.tool !== 'span' || (s.view !== 'rear' && s.view !== 'top')) return null;
  const { halfSpan, linked } = doc.assembly;
  const ys = wingStations(doc.assembly);
  const lead = targetOf(doc, s.selectedId) ?? doc.assembly.elementOrder[0];
  const px = (y: number) => vp.project([400, y, 800])[0];
  const mm = (px(100) - px(0)) / 100;
  const base = vp.rig.height - vp.rig.insets.bottom - RULER;
  const params = (y: number) => evaluatedOf(doc).loft(lead).paramsAt(clamp(y, -halfSpan + 1, halfSpan - 1));
  const top = (y: number) => { const q = params(y); const [x, z] = sectionPoint(q, 0.24, 1); return vp.project([x, y, z]); };
  const r = s.region;
  const target = targetOf(doc, s.selectedId);
  const begin = (kind: 'station' | 'bend' | 'edge', y: number, from: number) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = { kind, y, x: kind === 'bend' ? e.clientY : e.clientX, from, pointer: e.pointerId };
    if (kind === 'station') set({ editY: y, scope: 'station' });
    if (kind !== 'edge') beginGesture(kind === 'station' ? 'Station position' : 'Region');
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    const k = e.shiftKey ? 0.1 : 1;
    if (d.kind === 'station') {
      const to = Math.round(d.from + ((e.clientX - d.x) / mm) * k);
      if (Math.abs(e.clientX - d.x) < 3 || !removable(get().doc, d.y)) return;
      const q = moveStation(get().doc, d.y, to);
      updateGesture(() => q.doc);
      set({ editY: q.y });
      setLive(`Y ${fmt(q.y, 0)} mm`);
    } else if (d.kind === 'bend' && r) {
      const amount = clamp((-(e.clientY - d.x) / Math.abs(mm)) * k * (r.kind === 'bend' ? 1 : 0.12), -120, 120);
      updateGesture((q) => shape(q, r, target, amount));
      setLive(r.kind === 'bend' ? `${signed(amount, 1)} mm` : `${signed(amount, 1)}°`);
    } else if (r) set({ region: { ...r, half: clamp(Math.abs(d.from + (e.clientX - d.x) / mm - r.y), 30, 2 * halfSpan) } });
  };
  const up = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setLive(null);
    if (d.kind === 'edge') return;
    if (e.type === 'pointerup') { if (get().draft === get().doc) cancelGesture(); else commitGesture(); } else cancelGesture();
  };
  const insertAt = (e: React.MouseEvent) => {
    const b = vp.canvas.getBoundingClientRect();
    const y = Math.round((e.clientX - b.left - px(0)) / mm);
    if (Math.abs(y) > halfSpan - 8) return;
    const d = insertStation(get().doc, y);
    if (d === get().doc) { notify('There is already a station here.', 'warning'); return; }
    learn('station');
    commit(d);
    set({ editY: y, scope: 'station' });
    notify(`Station added at Y ${fmt(y, 0)}. The shape has not changed.`);
  };
  const bell = r ? Array.from({ length: 41 }, (_, i) => { const y = r.y - r.half + (2 * r.half * i) / 40; return `${i ? 'L' : 'M'}${px(y).toFixed(1)} ${(base - 10 - 44 * falloff(y, r.y, r.half)).toFixed(1)}`; }).join('') : '';
  return (
    <svg className="span-overlay" width={vp.rig.width} height={vp.rig.height} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <rect className="ruler" x={px(-halfSpan) - 14} y={base} width={px(halfSpan) - px(-halfSpan) + 28} height="30" rx="3" />
      <rect className="ruler-hit" x={px(-halfSpan)} y={base} width={px(halfSpan) - px(-halfSpan)} height="30" onDoubleClick={insertAt}><title>Double-click to insert a station</title></rect>
      {Array.from({ length: Math.floor(halfSpan / 100) * 2 + 1 }, (_, i) => (i - Math.floor(halfSpan / 100)) * 100).map((y) => <line key={y} className="ruler-tick" x1={px(y)} x2={px(y)} y1={base + 24} y2={base + 30} />)}
      {ys.map((y) => {
        const on = Math.abs(y - s.editY) < 1e-6 || (linked && Math.abs(y + s.editY) < 1e-6);
        const t = top(y);
        return (
          <g key={y} className={on ? 'station on' : 'station'}>
            <line className="station-stem" x1={px(y)} x2={px(y)} y1={t[1] + 6} y2={base} />
            <g className={removable(doc, y) ? 'station-grip' : 'station-grip fixed'} onPointerDown={begin('station', y, y)} tabIndex={0} role="slider" aria-label={`Station Y ${fmt(y, 0)}`} aria-valuenow={y} data-station={y}
              onKeyDown={(e) => { const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (e.key === 'Enter') { set({ editY: y, scope: 'station' }); return; } if (!d) return; e.preventDefault(); e.stopPropagation(); const q = moveStation(get().doc, y, y + d * (e.shiftKey ? 1 : 5)); commit(q.doc); set({ editY: q.y, scope: 'station' }); }}>
              <rect x={px(y) - 13} y={base} width="26" height="30" fill="transparent" />
              <rect className="mark" x={px(y) - 3} y={base + 4} width="6" height="14" rx="1.5" />
            </g>
            <text x={px(y)} y={base + 44} textAnchor="middle">{fmt(y, 0)}</text>
          </g>
        );
      })}
      {r && (
        <g className="region">
          <rect x={px(r.y - r.half)} width={px(r.y + r.half) - px(r.y - r.half)} y={base - 54} height="54" />
          <path d={bell} />
          <g className="region-peak" onPointerDown={begin('bend', r.y, 0)} tabIndex={0} role="slider" aria-label={`${r.kind === 'bend' ? 'Bend' : 'Twist'} amount`} aria-valuenow={0}
            onKeyDown={(e) => { const d = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0; if (!d) return; e.preventDefault(); e.stopPropagation(); edit((q) => shape(q, r, target, d * (e.shiftKey ? 0.1 : 1))); }}>
            <circle cx={px(r.y)} cy={base - 54} r="14" fill="transparent" /><circle className="mark" cx={px(r.y)} cy={base - 54} r="5" />
          </g>
          {([-1, 1] as const).map((k) => <g key={k} className="region-edge" onPointerDown={begin('edge', r.y, r.y + k * r.half)}><rect x={px(r.y + k * r.half) - 9} y={base - 54} width="18" height="54" fill="transparent" /></g>)}
        </g>
      )}
      {live && <text className="ruler-live" x={(px(-halfSpan) + px(halfSpan)) / 2} y={base - 66} textAnchor="middle">{live}</text>}
    </svg>
  );
}
