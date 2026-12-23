import type {
  DesignDocument, EndplatePart, GurneyPart, OutlineCorner, Part, PivotPart, PylonPart, StationValues, WingElementPart,
} from './document';
import { DESIGN_SCHEMA, findPart, isWingElement, wingStations } from './document';
import { CUBIC_KEYS, type CubicValues } from '../geometry/cubic';
import { ElementLoft, Spine } from '../geometry/loft';
import { cosineSample, sectionPoint } from '../geometry/section';
import { elementOf, loftOf, replacePart, withAssembly } from './commands';
import { placeInSlot, setSlot, type SlotTarget } from './slots';
import { PYLON_PATH } from './seed';

/** Building operations: everything the parts menu does, as pure edits. */

/**
 * Original sections of this project. Each stack was shaped against the panel solver at 1–3 elements for
 * a level suction plateau behind the nose, a gradual recovery and a 10 mm slot at 8 mm overlap. That is
 * inviscid 2D evidence only. Incidence belongs to the shape, because the chord line runs nose to tail.
 */
export interface SectionStack { incidence: number[]; sections: CubicValues[] }
const c = (nose: number, up: number[], lo: number[]): CubicValues => ({
  nose, upX: up[0], upZ: up[1], upS: up[2], upA: up[3], upB: up[4], upT: up[5], upC: up[6], loX: lo[0], loZ: lo[1], loS: lo[2], loA: lo[3], loB: lo[4], loT: lo[5], loC: lo[6],
});
export const HEAVY: SectionStack = {
  incidence: [-8.5, 13.9, 29.9],
  sections: [
    c(0.021, [0.43, -0.005, -0.066, 0.24, 0.24, 0.052, 0.22], [0.346, -0.119, 0, 0.192, 0.227, 0.278, 0.298]),
    c(0.018, [0.436, -0.0025, -0.065, 0.22, 0.24, 0.014, 0.24], [0.416, -0.1085, 0, 0.39, 0.219, 0.228, 0.206]),
    c(0.025, [0.341, 0.002, -0.056, 0.22, 0.24, 0.204, 0.24], [0.37, -0.111, 0, 0.35, 0.177, 0.405, 0.131]),
  ],
};
export const MEDIUM: SectionStack = {
  incidence: [-8.2, 7.3, 23.3],
  sections: [
    c(0.018, [0.35, 0.0065, -0.025, 0.24, 0.24, -0.01, 0.22], [0.392, -0.0996, 0, 0.24, 0.259, 0.166, 0.206]),
    c(0.027, [0.371, -0.0043, -0.08, 0.22, 0.24, 0.072, 0.24], [0.422, -0.102, 0, 0.2, 0.229, 0.321, 0.179]),
    c(0.036, [0.32, -0.0088, -0.044, 0.22, 0.24, 0.101, 0.24], [0.326, -0.1075, 0, 0.142, 0.196, 0.284, 0.263]),
  ],
};
export const LIGHT: SectionStack = {
  incidence: [-3.4, 10.3],
  sections: [
    c(0.0147, [0.37, -0.0146, 0.022, 0.24, 0.24, 0.04, 0.22], [0.37, -0.0989, 0, 0.35, 0.173, 0.224, 0.208]),
    c(0.0166, [0.357, 0.0015, -0.055, 0.22, 0.24, 0.107, 0.24], [0.32, -0.0777, 0, 0.2, 0.15, 0.287, 0.134]),
  ],
};
export const [MAIN_SECTION, FLAP_SECTION] = MEDIUM.sections;
export const DEFAULT_SLOT: SlotTarget = { gap: 10, overlap: 8 };

const SPAN = 575;
export function blankDocument(name = 'Untitled wing'): DesignDocument {
  return {
    schema: DESIGN_SCHEMA, id: `wing-${Math.random().toString(36).slice(2, 10)}`, name, derivedFrom: null, notes: '',
    assembly: {
      id: 'rear-wing', kind: 'rear-wing', frame: { x: 0, y: 0, z: 0 }, halfSpan: SPAN, linked: true,
      spine: { tipRise: 0, stations: [-SPAN, 0, SPAN].map((y, i) => ({ id: `spine.${'lcr'[i]}`, y, dz: 0, slope: 0 })) },
      elementOrder: [], parts: [],
      motion: { axisX: 583, axisZ: 834, movableToAbsY: 531, fixedFromAbsY: 534, cornerAngle: 0, straightAngle: -10, durationMs: 350, preset: 'custom' },
    },
  };
}

const zeros = (): StationValues => ({ chord: 0, incidence: 0, dx: 0, dz: 0, ...(Object.fromEntries(CUBIC_KEYS.map((k) => [k, 0])) as CubicValues) });

const newElement = (doc: DesignDocument, id: string, name: string, role: 'mainplane' | 'flap', q: { x: number; z: number; chord: number; incidence: number; section: CubicValues }): WingElementPart => ({
  id, kind: 'wing-element', name, role, section: 'cubic', origin: { x: q.x, z: q.z }, movableInboard: false,
  stations: wingStations(doc.assembly).map((y, i) => ({ id: `${id}.s${i}`, y, v: { chord: q.chord, incidence: q.incidence, dx: 0, dz: 0, ...q.section }, m: zeros() })),
});

const nextId = (doc: DesignDocument, base: string): [string, number] => {
  let n = 1;
  while (findPart(doc, `${base}-${n}`)) n++;
  return [`${base}-${n}`, n];
};

export interface MainplaneInput { x: number; z: number; chord: number; incidence: number; section?: CubicValues }
export const MAINPLANE_ID = 'main';
export function addMainplane(doc: DesignDocument, q: MainplaneInput): DesignDocument {
  if (doc.assembly.elementOrder.length) return doc;
  const part = newElement(doc, MAINPLANE_ID, 'Mainplane', 'mainplane', { ...q, section: q.section ?? MAIN_SECTION });
  return withAssembly(doc, { elementOrder: [MAINPLANE_ID], parts: [part, ...doc.assembly.parts] });
}

export const MAX_ELEMENTS = 8;
export interface AddResult { doc: DesignDocument; id: string | null; message?: string }

/** Add a flap behind the last element, or insert it after a chosen one. Later flaps re-seat behind it. */
export function addFlap(doc: DesignDocument, after = doc.assembly.elementOrder.at(-1), slot: SlotTarget = DEFAULT_SLOT): AddResult {
  const order = doc.assembly.elementOrder;
  if (!after || !order.includes(after)) return { doc, id: null, message: 'Create the mainplane first.' };
  if (order.length >= MAX_ELEMENTS) return { doc, id: null, message: 'Eight elements is the most the section solver takes here.' };
  const front = loftOf(doc, after).paramsAt(0);
  const [id, n] = nextId(doc, 'flap');
  const isFirst = order.indexOf(after) === 0;
  const chord = Math.round(isFirst ? Math.min(150, front.chord * 0.46) : front.chord * 0.8);
  const part: WingElementPart = {
    ...newElement(doc, id, `Flap ${n}`, 'flap', { x: front.x + front.chord, z: front.z + 40, chord, incidence: Math.min(48, front.incidence + 15.5), section: FLAP_SECTION }),
    movableInboard: doc.assembly.parts.some((p) => p.kind === 'pivot') && elementOf(doc, after).movableInboard,
  };
  const i = order.indexOf(after) + 1;
  const parts = [...doc.assembly.parts];
  parts.splice(parts.findIndex((p) => p.id === after) + 1, 0, part);
  let next = withAssembly(doc, { elementOrder: [...order.slice(0, i), id, ...order.slice(i)], parts });
  const placed = setSlot(next, id, slot, { scope: 'span', keepSlots: false });
  if (placed.conflict) return { doc, id: null, message: placed.conflict };
  next = placed.doc;
  for (const later of order.slice(i)) next = setSlot(next, later, slot, { scope: 'span', keepSlots: false }).doc;
  return { doc: next, id };
}

/** Swap an element with its neighbour. Both keep their shapes and take each other's slot. */
export function reorder(doc: DesignDocument, id: string, by: -1 | 1): AddResult {
  const order = [...doc.assembly.elementOrder];
  const i = order.indexOf(id);
  const j = i + by;
  if (i < 1 || j < 1 || j >= order.length) return { doc, id: null, message: 'Only flaps change places with each other.' };
  [order[i], order[j]] = [order[j], order[i]];
  let next = withAssembly(doc, { elementOrder: order });
  for (const k of order.slice(Math.min(i, j))) {
    const r = setSlot(next, k, DEFAULT_SLOT, { scope: 'span', keepSlots: false });
    if (r.conflict) return { doc, id: null, message: r.conflict };
    next = r.doc;
  }
  return { doc: next, id };
}

export function duplicatePart(doc: DesignDocument, id: string): AddResult {
  const part = findPart(doc, id);
  if (!part) return { doc, id: null };
  if (!isWingElement(part)) return { doc, id: null, message: `${part.name} comes as a pair or belongs to one element. Add another from the parts menu.` };
  const order = doc.assembly.elementOrder;
  if (order.length >= MAX_ELEMENTS) return { doc, id: null, message: 'Eight elements is the most the section solver takes here.' };
  const [nid, n] = nextId(doc, 'flap');
  const copy: WingElementPart = { ...part, id: nid, name: `Flap ${n}`, role: 'flap', stations: part.stations.map((s, i) => ({ ...s, id: `${nid}.s${i}`, v: { ...s.v }, m: { ...s.m } })) };
  const i = order.indexOf(id) + 1;
  const parts = [...doc.assembly.parts];
  parts.splice(parts.indexOf(part) + 1, 0, copy);
  let next = withAssembly(doc, { elementOrder: [...order.slice(0, i), nid, ...order.slice(i)], parts });
  for (const k of [nid, ...order.slice(i)]) {
    const r = setSlot(next, k, DEFAULT_SLOT, { scope: 'span', keepSlots: false });
    if (r.conflict) return { doc, id: null, message: `The copy has no room. ${r.conflict}` };
    next = r.doc;
  }
  return { doc: next, id: nid };
}

/** Remove a part and everything that cannot exist without it. Pylons move to the mainplane when they can. */
export function removePart(doc: DesignDocument, id: string): AddResult {
  const part = findPart(doc, id);
  if (!part) return { doc, id: null };
  const { linked } = doc.assembly;
  if (!isWingElement(part)) {
    const pair = linked && part.kind !== 'gurney' ? doc.assembly.parts.filter((p) => p.kind === part.kind).map((p) => p.id) : [id];
    let next = withAssembly(doc, { parts: doc.assembly.parts.filter((p) => !pair.includes(p.id)) });
    if (part.kind === 'pivot' && !next.assembly.parts.some((p) => p.kind === 'pivot'))
      next = withAssembly(next, { parts: next.assembly.parts.map((p) => (isWingElement(p) ? { ...p, movableInboard: false } : p)) });
    return { doc: next, id: null, message: pair.length > 1 ? 'Both sides were removed. Undo brings them back.' : undefined };
  }
  const order = doc.assembly.elementOrder.filter((e) => e !== id);
  const lead = order[0];
  const lost: string[] = [];
  const parts = doc.assembly.parts.flatMap((p): Part[] => {
    if (p.id === id) return [];
    if (p.kind === 'pylon' && p.mount.elementId === id) { if (!lead) { lost.push(p.name); return []; } return [{ ...p, mount: { ...p.mount, elementId: lead } }]; }
    if (p.kind === 'gurney' && p.elementId === id) { lost.push(p.name); return []; }
    if (p.kind === 'pivot') { const links = p.links.filter((l) => l.elementId !== id); if (!links.length) { lost.push(p.name); return []; } return [{ ...p, links }]; }
    if (isWingElement(p) && p.id === lead && part.role === 'mainplane') return [{ ...p, role: 'mainplane', movableInboard: false }];
    return [p];
  });
  return { doc: withAssembly(doc, { elementOrder: order, parts }), id: null, message: lost.length ? `${part.name} removed with ${lost.join(', ').toLowerCase()}.` : undefined };
}

/* ---------------------------------------------------------------- hardware */

/** Box around every profile in Corner at one span position. */
export function profileBox(doc: DesignDocument, y: number): { x0: number; x1: number; z0: number; z1: number } | null {
  let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
  const spine = new Spine(doc.assembly);
  for (const id of doc.assembly.elementOrder) {
    const p = new ElementLoft(elementOf(doc, id), spine).paramsAt(y);
    for (let i = 0; i <= 24; i++) for (const s of [1, -1] as const) {
      const [x, z] = sectionPoint(p, cosineSample(i, 24), s);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
    }
  }
  return x1 > x0 ? { x0, x1, z0, z1 } : null;
}

const SIDES = [[-1, 'l', 'Left'], [1, 'r', 'Right']] as const;

/** Outline fitted around the tip profiles, counter-clockwise from the lower front corner. */
export function fittedOutline(doc: DesignDocument): OutlineCorner[] {
  const b = profileBox(doc, doc.assembly.halfSpan) ?? { x0: 180, x1: 620, z0: 760, z1: 860 };
  const w = b.x1 - b.x0;
  const h = b.z1 - b.z0;
  const f = (u: number, v: number, r: number, i: number): OutlineCorner => ({ id: `c${i}`, x: Math.round(b.x0 + u * w), z: Math.round(b.z0 + v * h), r });
  const low = -Math.max(0.5, 62 / h);
  return [
    [-0.05, low * 0.45, 30], [0.24, low, 80], [0.8, low, 70], [1.07, 0.1, 54], [1.05, 1 + 15 / h, 16], [0.42, 1 + 10 / h, 120], [-0.05, 0.2 + 30 / h, 26],
  ].map(([u, v, r], i) => f(u, v, r, i));
}

export function addEndplates(doc: DesignDocument): AddResult {
  if (!doc.assembly.elementOrder.length) return { doc, id: null, message: 'Create the mainplane first.' };
  if (doc.assembly.parts.some((p) => p.kind === 'endplate')) return { doc, id: null, message: 'This wing already has endplates.' };
  const outline = fittedOutline(doc);
  const make = ([side, k, name]: (typeof SIDES)[number]): EndplatePart => ({
    id: `endplate-${k}`, kind: 'endplate', name: `${name} endplate`, side, innerY: doc.assembly.halfSpan - 9,
    thickness: 7.5, edgeThickness: 2.4, taperWidth: 26, tilt: 0, edge: 'round', outline: outline.map((c) => ({ ...c })),
  });
  return { doc: withAssembly(doc, { parts: [...doc.assembly.parts, ...SIDES.map(make)] }), id: 'endplate-r' };
}

export function addPylons(doc: DesignDocument): AddResult {
  const lead = doc.assembly.elementOrder[0];
  if (!lead) return { doc, id: null, message: 'Create the mainplane first.' };
  if (doc.assembly.parts.some((p) => p.kind === 'pylon')) return { doc, id: null, message: 'This wing already has mounts.' };
  // The stock neck is re-seated on this mainplane: its forward reach follows the leading edge.
  const y = Math.min(112, doc.assembly.halfSpan * 0.3);
  const p = loftOf(doc, lead).paramsAt(y);
  const [mx] = sectionPoint(p, 0.36, 1);
  const last = PYLON_PATH[PYLON_PATH.length - 1];
  const dx = mx - last.x;
  const dz = sectionPoint(p, 0.36, 1)[1] - 758;
  const n = PYLON_PATH.length - 1;
  const path = PYLON_PATH.map((q, i) => { const s = Math.min(1, i / 3); return { ...q, x: Math.round((q.x + dx * s) * 10) / 10, z: Math.round((q.z + dz * (i / n) ** 0.8) * 10) / 10 }; });
  const make = ([side, k, name]: (typeof SIDES)[number]): PylonPart => ({
    id: `pylon-${k}`, kind: 'pylon', name: `${name} pylon`, y: side * y, mount: { elementId: lead, chordFraction: 0.36 }, path: path.map((q) => ({ ...q })),
  });
  return { doc: withAssembly(doc, { parts: [...doc.assembly.parts, ...SIDES.map(make)] }), id: 'pylon-r' };
}

/** Join the flaps to one hinge. The axis starts inside the last flap and can be moved in the mechanism editor. */
export function addHinge(doc: DesignDocument): AddResult {
  const flaps = doc.assembly.elementOrder.slice(1);
  if (!flaps.length) return { doc, id: null, message: 'A hinge needs at least one flap.' };
  if (doc.assembly.parts.some((p) => p.kind === 'pivot')) return { doc, id: null, message: 'This wing already has a hinge.' };
  const last = loftOf(doc, flaps[flaps.length - 1]).paramsAt(doc.assembly.halfSpan * 0.92);
  // A single flap needs its hinge near the trailing edge, or turning it would not open the slot.
  const [ax, az] = sectionPoint(last, flaps.length === 1 ? 0.85 : 0.62, 1);
  const make = ([side, k, name]: (typeof SIDES)[number]): PivotPart => ({
    id: `pivot-${k}`, kind: 'pivot', name: `${name} pivot`, side, ribThickness: 3, ribMargin: 8.5,
    links: flaps.map((elementId, i) => ({ elementId, chordFraction: i === flaps.length - 1 ? 0.7 : 0.5 })),
  });
  const h = doc.assembly.halfSpan;
  return {
    doc: withAssembly(doc, {
      parts: [...doc.assembly.parts.map((p) => (isWingElement(p) && p.role === 'flap' ? { ...p, movableInboard: true } : p)), ...SIDES.map(make)],
      motion: { axisX: Math.round(ax), axisZ: Math.round(az + 12), movableToAbsY: h - 44, fixedFromAbsY: h - 41, cornerAngle: 0, straightAngle: -10, durationMs: 350, preset: 'custom' },
    }),
    id: 'pivot-r',
  };
}

/** Take the hinge away. The flaps become fixed again and keep their Corner shape. */
export const removeHinge = (doc: DesignDocument): DesignDocument => withAssembly(doc, {
  parts: doc.assembly.parts.filter((p) => p.kind !== 'pivot').map((p) => (isWingElement(p) && p.movableInboard ? { ...p, movableInboard: false } : p)),
});

export function addGurney(doc: DesignDocument, elementId = doc.assembly.elementOrder.at(-1)): AddResult {
  if (!elementId) return { doc, id: null, message: 'Create the mainplane first.' };
  const id = `gurney-${elementId}`;
  if (findPart(doc, id)) return { doc, id: null, message: 'That element already has a Gurney.' };
  const reach = Math.max(...doc.assembly.parts.map((p) => (p.kind === 'endplate' ? -p.innerY : -doc.assembly.halfSpan)), -doc.assembly.halfSpan) * -1;
  const part: GurneyPart = { id, kind: 'gurney', name: `${elementOf(doc, elementId).name} Gurney`, elementId, height: 8, thickness: 1.2, fromY: -reach, toY: reach };
  return { doc: withAssembly(doc, { parts: [...doc.assembly.parts, part] }), id };
}

/** Edit a hardware part. While the sides are linked its partner receives the same change. */
export function editHardware<K extends Part['kind']>(doc: DesignDocument, id: string, f: (p: Extract<Part, { kind: K }>) => Extract<Part, { kind: K }>): DesignDocument {
  const part = findPart(doc, id);
  if (!part) return doc;
  const next: Part = f(part as Extract<Part, { kind: K }>);
  if (next === part) return doc;
  let out = replacePart(doc, next);
  if (doc.assembly.linked && (next.kind === 'endplate' || next.kind === 'pivot')) {
    const other = doc.assembly.parts.find((p) => p.kind === next.kind && 'side' in p && p.side === -next.side);
    if (other) out = replacePart(out, { ...next, id: other.id, name: other.name, side: -next.side as -1 | 1 });
  }
  if (doc.assembly.linked && next.kind === 'pylon') {
    const other = doc.assembly.parts.find((p) => p.kind === 'pylon' && p.id !== id && p.y * (part as PylonPart).y < 0);
    if (other) out = replacePart(out, { ...next, id: other.id, name: other.name, y: -next.y });
  }
  return out;
}

export { placeInSlot };
