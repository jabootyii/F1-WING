import { useEffect, useMemo, useRef, useState } from 'react';
import { evaluatedOf, get, shownDoc, useStore } from '../store/store';
import { beginGesture, cancelGesture, commit, commitGesture, updateGesture } from '../store/actions';
import { findPart, isWingElement, type DesignDocument } from '../model/document';
import { sectionContour } from '../geometry/section';
import { rotateContour } from '../geometry/motion';
import { useCamera } from './view';
import { handleDirection, handlesFor, solveHandle, type HandleSpec } from './handles';
import type { Vec3 } from '../core/frames';

interface Active { id: HandleSpec['id']; base: DesignDocument; from: number[]; text: string; origin: Vec3 }

const pathOf = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');

export function HandlesOverlay() {
  const vp = useCamera();
  const doc = useStore(shownDoc);
  const { selectedId, isolatedId, scope, keepSlots, mode, stationY } = useStore((s) => s);
  const [active, setActive] = useState<Active | null>(null);
  const session = useRef<{ spec: HandleSpec; v: number[]; target: [number, number]; last: [number, number]; pointer: number } | null>(null);

  const trim = useMemo(() => Math.min(evaluatedOf(doc).ctx.trimAbsY(-1), evaluatedOf(doc).ctx.trimAbsY(1)), [doc]);
  const y = mode === 'section' ? stationY : scope === 'tip' ? Math.min(trim - 40, 520) : 0;
  const part = selectedId ? findPart(doc, selectedId) : undefined;
  const editable = part && isWingElement(part) && mode !== 'compare';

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

  if (!vp || !editable || !part) return null;
  const angle = vp.poseAngle;
  const project = (p: Readonly<Vec3>) => vp.project(p);
  const specs = handlesFor(doc, part.id, y, scope, keepSlots, mode === 'design' && scope !== 'tip')
    .filter((h) => h.id === 'dip' || h.id === 'tip' || h.id === 'move' || handleDirection(h, doc, angle, project)[2] > 1e-4);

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
    const base = get().doc;
    const origin = h.point(base, angle);
    session.current = { spec: h, v: h.read(base), target: project(origin), last: [e.clientX, e.clientY], pointer: e.pointerId };
    beginGesture(h.label);
    setActive({ id: h.id, base, from: h.read(base), text: h.format(h.read(base), h.read(base)), origin });
  };
  const move = (e: React.PointerEvent<HTMLElement>) => {
    const s = session.current;
    if (!s || !active || e.pointerId !== s.pointer) return;
    const k = e.shiftKey ? 0.1 : 1;
    s.target = [s.target[0] + (e.clientX - s.last[0]) * k, s.target[1] + (e.clientY - s.last[1]) * k];
    s.last = [e.clientX, e.clientY];
    s.v = solveHandle(s.spec, active.base, s.v, s.target, angle, project);
    updateGesture((d) => s.spec.apply(d, s.v));
    setActive({ ...active, text: s.spec.format(s.spec.read(get().draft ?? active.base), active.from) });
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
    const v = h.read(get().doc);
    commit(h.apply(get().doc, v.length === 2 ? [v[0] + d[0] * k, v[1] + d[1] * k] : [v[0] + (d[0] + d[1]) * k]));
  };

  const activeSpec = active && specs.find((h) => h.id === active.id);
  const now = activeSpec ? project(activeSpec.point(doc, angle)) : null;
  const was = active ? project(active.origin) : null;
  const order = doc.assembly.elementOrder.filter((id) => !isolatedId || id === isolatedId);

  return (
    <div className="handles">
      <svg aria-hidden="true">
        {mode === 'design' && order.map((id) => <path key={id} d={outline(doc, id)} className={id === part.id ? 'station-line on' : 'station-line'} />)}
        {active && order.map((id) => <path key={`g${id}`} d={outline(active.base, id)} className="ghost-line" />)}
        {now && was && Math.hypot(now[0] - was[0], now[1] - was[1]) > 1 && (
          <g className="dimension">
            <line x1={was[0]} y1={was[1]} x2={now[0]} y2={now[1]} />
            <circle cx={was[0]} cy={was[1]} r="2.5" />
          </g>
        )}
        {specs.filter((h) => h.id === 'incidence').map((h) => {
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
        return (
          <div
            key={h.id} role="slider" tabIndex={0} data-handle={h.id}
            className={`handle ${h.id}${active?.id === h.id ? ' active' : ''}${active && active.id !== h.id ? ' muted' : ''}`}
            style={{ transform: `translate(${x.toFixed(1)}px, ${yy.toFixed(1)}px)` }}
            aria-label={`${part.name} ${h.label.toLowerCase()}`} aria-valuenow={Number(v[0].toFixed(4))} aria-valuetext={h.format(v, v)}
            onPointerDown={down(h)} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onKeyDown={key(h)}
          >
            <span className="grip" style={h.id === 'move' ? undefined : { rotate: `${turn.toFixed(1)}deg` }} />
            <span className="tag">{active?.id === h.id ? active.text : h.label}</span>
          </div>
        );
      })}
    </div>
  );
}
