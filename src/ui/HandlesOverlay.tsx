import { useEffect, useMemo, useRef, useState } from 'react';
import { editOptions, evaluatedOf, get, set, shownDoc, useStore } from '../store/store';
import { beginGesture, cancelGesture, commit, commitGesture, learn, updateGesture } from '../store/actions';
import { findPart, isWingElement, type DesignDocument } from '../model/document';
import { activeY } from '../model/commands';
import { sectionContour } from '../geometry/section';
import { rotateContour } from '../geometry/motion';
import { useCamera } from './view';
import { handleDirection, handlesFor, hardwareHandles, hingeHandle, solveHandle, stationHandles, type HandleSpec } from './handles';
import type { Vec3 } from '../core/frames';

interface Active { id: HandleSpec['id']; base: DesignDocument; from: number[]; text: string; origin: Vec3 }

const pathOf = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');

export function HandlesOverlay() {
  const vp = useCamera();
  const doc = useStore(shownDoc);
  const s = useStore((q) => q);
  const { selectedId, isolatedId, scope, mode, stationY, tool, scrub } = s;
  const opt = useMemo(() => editOptions({ scope, keepSlots: s.keepSlots, editY: s.editY, side: s.side }), [scope, s.keepSlots, s.editY, s.side]);
  const [active, setActive] = useState<Active | null>(null);
  const session = useRef<{ spec: HandleSpec; v: number[]; target: [number, number]; last: [number, number]; pointer: number } | null>(null);

  const trim = useMemo(() => Math.min(evaluatedOf(doc).ctx.trimAbsY(-1), evaluatedOf(doc).ctx.trimAbsY(1)), [doc]);
  const part = selectedId ? findPart(doc, selectedId) : undefined;
  const element = part && isWingElement(part) ? part : null;
  const inner = Math.min(trim - 40, doc.assembly.halfSpan * 0.92);
  const y = mode === 'section' ? stationY : element ? Math.min(inner, Math.max(-inner, activeY(doc, element.id, opt))) : 0;

  useEffect(() => {
    if (!active) return;
    const cancel = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      session.current = null;
      cancelGesture();
      setActive(null);
    };
    window.addEventListener('keydown', cancel, true);
    return () => window.removeEventListener('keydown', cancel, true);
  }, [active]);

  if (!vp || mode === 'compare' || s.overlay || !doc.assembly.elementOrder.length) return null;
  const angle = vp.poseAngle;
  const project = (p: Readonly<Vec3>) => vp.project(p);
  const design = mode === 'design';
  const all: HandleSpec[] = scrub !== null ? [] : design && tool === 'section' ? []
    : design && tool === 'span' ? stationHandles(doc, element?.id ?? null, s.view === 'top', s.editY, (q) => set({ editY: q, scope: 'station' }))
      : design && tool === 'mechanism' ? [hingeHandle(stationY)]
        : element ? handlesFor(doc, element.id, y, opt, design && scope !== 'tip' && scope !== 'station')
          : design && part ? hardwareHandles(doc, part.id) : [];
  const specs = all.filter((h) => h.eps.length > 1 || h.look === 'dip' || h.look === 'tip' || handleDirection(h, doc, angle, project)[2] > 1e-4);
  if (!specs.length && !element) return null;

  const outline = (d: DesignDocument, id: string): string => {
    const ev = evaluatedOf(d);
    const el = findPart(d, id);
    if (!el || !isWingElement(el)) return '';
    let c = sectionContour(ev.loft(id).paramsAt(y), 44);
    if (el.movableInboard && Math.abs(y) <= d.assembly.motion.movableToAbsY) c = rotateContour(d.assembly.motion, angle, c);
    const pts: [number, number][] = [];
    for (let i = 0; i < c.length; i += 2) pts.push(project([c[i], y, c[i + 1]]));
    return pathOf(pts);
  };

  const down = (h: HandleSpec) => (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus({ preventScroll: true });
    h.press?.();
    const base = get().doc;
    const origin = h.point(base, angle);
    session.current = { spec: h, v: h.read(base), target: project(origin), last: [e.clientX, e.clientY], pointer: e.pointerId };
    beginGesture(h.label);
    setActive({ id: h.id, base, from: h.read(base), text: h.format(h.read(base), h.read(base)), origin });
  };
  const move = (e: React.PointerEvent<HTMLElement>) => {
    const q = session.current;
    if (!q || !active || e.pointerId !== q.pointer) return;
    const k = e.shiftKey ? 0.1 : 1;
    q.target = [q.target[0] + (e.clientX - q.last[0]) * k, q.target[1] + (e.clientY - q.last[1]) * k];
    q.last = [e.clientX, e.clientY];
    q.v = solveHandle(q.spec, active.base, q.v, q.target, angle, project);
    updateGesture((d) => q.spec.apply(d, q.v));
    setActive({ ...active, text: q.spec.format(q.spec.read(get().draft ?? active.base), active.from) });
  };
  const up = (e: React.PointerEvent<HTMLElement>) => {
    if (!session.current || e.pointerId !== session.current.pointer) return;
    session.current = null;
    if (e.type === 'pointerup') commitGesture(); else cancelGesture();
    setActive(null);
  };
  const key = (h: HandleSpec) => (e: React.KeyboardEvent) => {
    const k = h.step * (e.shiftKey ? 0.1 : 1);
    const map: Record<string, [number, number]> = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowRight: [1, 0], ArrowLeft: [-1, 0] };
    const d = map[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    h.press?.();
    const v = h.read(get().doc);
    learn('drag');
    commit(h.apply(get().doc, v.length === 2 ? [v[0] + d[0] * k, v[1] + d[1] * k] : [v[0] + (d[0] + d[1]) * k]));
  };

  const activeSpec = active && specs.find((h) => h.id === active.id);
  const now = activeSpec ? project(activeSpec.point(doc, angle)) : null;
  const was = active ? project(active.origin) : null;
  const order = doc.assembly.elementOrder.filter((id) => !isolatedId || id === isolatedId);
  const lines = design && element && tool !== 'span' && tool !== 'mechanism';

  return (
    <div className="handles">
      <svg aria-hidden="true">
        {lines && order.map((id) => <path key={id} d={outline(doc, id)} className={id === selectedId ? 'station-line on' : 'station-line'} />)}
        {active && element && order.map((id) => <path key={`g${id}`} d={outline(active.base, id)} className="ghost-line" />)}
        {now && was && Math.hypot(now[0] - was[0], now[1] - was[1]) > 1 && (
          <g className="dimension">
            <line x1={was[0]} y1={was[1]} x2={now[0]} y2={now[1]} />
            <circle cx={was[0]} cy={was[1]} r="2.5" />
          </g>
        )}
        {specs.filter((h) => h.look === 'incidence').map((h) => {
          const te = specs.find((q) => q.id === 'chord');
          if (!te) return null;
          const a = project(te.point(doc, angle));
          const b = project(h.point(doc, angle));
          return <line key="arm" className="arm" x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} />;
        })}
      </svg>
      {specs.map((h) => {
        const [x, yy] = project(h.point(doc, angle));
        const [dx, dy] = handleDirection(h, doc, angle, project);
        const v = h.read(doc);
        const turn = (Math.atan2(dy, dx) * 180) / Math.PI;
        const plain = h.look === 'move' || h.look === 'corner' || h.look === 'hinge';
        return (
          <div
            key={h.id} role="slider" tabIndex={0} data-handle={h.id}
            className={`handle ${h.look}${h.on ? ' chosen' : ''}${active?.id === h.id ? ' active' : ''}${active && active.id !== h.id ? ' muted' : ''}`}
            style={{ transform: `translate(${x.toFixed(1)}px, ${yy.toFixed(1)}px)` }}
            aria-label={`${element && tool !== 'span' ? `${element.name} ${h.label.toLowerCase()}` : h.label}`} aria-valuenow={Number(v[0].toFixed(4))} aria-valuetext={h.format(v, v)}
            onPointerDown={down(h)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key(h)}
          >
            <span className="grip" style={plain ? undefined : { rotate: `${turn.toFixed(1)}deg` }} />
            <span className="tag">{active?.id === h.id ? active.text : h.label}</span>
          </div>
        );
      })}
    </div>
  );
}
