import { useEffect, useRef, useState } from 'react';
import { get, useStore } from '../store/store';
import { build, learn } from '../store/actions';
import { addEndplates, addFlap, addGurney, addHinge, addMainplane, addPylons, MAINPLANE_ID, MAX_ELEMENTS, type AddResult } from '../model/construct';
import { findPart, isWingElement, type DesignDocument } from '../model/document';
import { Icon } from './controls';

/** Place and size of a first element when none is drawn. */
export const STARTER = { x: 210, z: 805, chord: 240, incidence: 2 };

interface Item { id: string; label: string; note: string; off: string | null; run: (d: DesignDocument) => AddResult }

function items(doc: DesignDocument, selected: string | null): Item[] {
  const { parts, elementOrder } = doc.assembly;
  const has = (kind: string) => parts.some((p) => p.kind === kind);
  const none = elementOrder.length ? null : 'Needs a mainplane';
  const pick = selected ? findPart(doc, selected) : undefined;
  const after = pick && isWingElement(pick) ? pick.id : undefined;
  return [
    { id: 'mainplane', label: 'Mainplane', note: `${STARTER.chord} mm starter section`, off: elementOrder.length ? 'Already there' : null, run: (d) => ({ doc: addMainplane(d, STARTER), id: MAINPLANE_ID }) },
    { id: 'flap', label: 'Flap', note: after ? `Behind ${findPart(doc, after)?.name.toLowerCase()}` : 'Behind the last element, 10 mm slot', off: none ?? (elementOrder.length >= MAX_ELEMENTS ? 'Eight elements is the limit' : null), run: (d) => addFlap(d, after) },
    { id: 'endplates', label: 'Endplates', note: 'A pair, fitted around the tips', off: none ?? (has('endplate') ? 'Already there' : null), run: addEndplates },
    { id: 'mounts', label: 'Mounts', note: 'Two swan-neck pylons', off: none ?? (has('pylon') ? 'Already there' : null), run: addPylons },
    { id: 'hinge', label: 'Hinge', note: 'Lets the flaps turn together', off: none ?? (elementOrder.length < 2 ? 'Needs a flap' : has('pivot') ? 'Already there' : null), run: addHinge },
    { id: 'gurney', label: 'Gurney', note: 'Tab on a trailing edge', off: none ?? (findPart(doc, `gurney-${after ?? elementOrder.at(-1)}`) ? 'Already there' : null), run: (d) => addGurney(d, after) },
  ];
}

export function PartsMenu() {
  const doc = useStore((s) => s.doc);
  const selected = useStore((s) => s.selectedId);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);
  return (
    <div className="parts" ref={root} onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); } }}>
      <button type="button" className="tool" aria-label="Add a part" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="add" />{!open && <span className="tool-tip">Add a part</span>}</button>
      {open && (
        <div className="parts-menu" role="menu" aria-label="Add a part">
          <h3>Add a part</h3>
          {items(doc, selected).map((i) => (
            <button key={i.id} type="button" role="menuitem" disabled={i.off !== null} onClick={() => { if (build(i.run(get().doc), `${i.label} added`)) learn(i.id); setOpen(false); }}>
              <span>{i.label}</span><em>{i.off ?? i.note}</em>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
