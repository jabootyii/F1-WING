import type { DesignDocument, StationValues, WingElementPart } from './document';
import { findPart, stationKeys } from './document';
import { CUBIC_KEYS, type CubicValues } from '../geometry/cubic';
import { ElementLoft, Spine } from '../geometry/loft';
import { trailingEdge } from '../geometry/section';
import { quiet, replacePart, withAssembly } from './commands';
import { addEndplates, addGurney, addHinge, addMainplane, addPylons, blankDocument, HEAVY, LIGHT, MEDIUM, type SectionStack } from './construct';
import { installedSeedDocument } from './seed';
import { placeInSlot, type SlotTarget } from './slots';
import { smoothSlopes } from './stations';

/**
 * Starting points for a new wing. RW-01 is the supplied seed, unchanged. Everything else is original
 * to this project and is drawn with the cubic section family. `low-drag` and `high-downforce` name
 * a design intention. Nothing here has been measured in three dimensions.
 */
export interface TemplateInfo {
  id: string;
  name: string;
  tagline: string;
  /** Shown when the name states an aim and not a result. */
  intent?: string;
  build(): DesignDocument;
}

interface Station { y: number; chord: number; incidence: number; sweep?: number; section: CubicValues; slot?: SlotTarget }
interface WingSpec {
  name: string;
  notes: string;
  origin: { x: number; z: number };
  tipRise: number;
  /** Half of the spine, from the centre out. The other half is its mirror. */
  spine: { y: number; dz: number }[];
  main: Station[];
  flaps: { name: string; stations: Station[] }[];
  motion?: Partial<DesignDocument['assembly']['motion']>;
}

const mirrored = <T extends { y: number }>(half: T[]): T[] => [...half.filter((s) => s.y > 0).map((s) => ({ ...s, y: -s.y })), ...half].sort((a, b) => a.y - b.y);

const zero = (keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, 0])) as unknown as StationValues;

/**
 * Build a wing from station tables. Slopes come from the monotone cubic through the values, then each
 * flap is placed station by station so that its slot meets the requested gap and overlap.
 */
export function buildWing(spec: WingSpec): DesignDocument {
  const keys = stationKeys('cubic');
  let doc = blankDocument(spec.name);
  doc = {
    ...withAssembly(doc, { spine: { tipRise: spec.tipRise, stations: mirrored(spec.spine).map((s, i) => ({ id: `spine.s${i}`, y: s.y, dz: s.dz, slope: 0 })) } }),
    notes: spec.notes,
  };
  const make = (id: string, name: string, st: Station[]): WingElementPart => ({
    id, name, kind: 'wing-element', role: id === 'main' ? 'mainplane' : 'flap', section: 'cubic', origin: { ...spec.origin }, movableInboard: false,
    stations: mirrored(st).map((s, i) => ({ id: `${id}.s${i}`, y: s.y, v: { chord: s.chord, incidence: s.incidence, dx: s.sweep ?? 0, dz: 0, ...s.section }, m: zero(keys) })),
  });
  doc = withAssembly(doc, {
    elementOrder: ['main', ...spec.flaps.map((_, i) => `flap-${i + 1}`)],
    parts: [make('main', 'Mainplane', spec.main), ...spec.flaps.map((f, i) => make(`flap-${i + 1}`, f.name, f.stations))],
  });
  doc = smoothSlopes(doc);
  spec.flaps.forEach((f, i) => { doc = seat(doc, `flap-${i + 1}`, i === 0 ? 'main' : `flap-${i}`, mirrored(f.stations).map((s) => s.slot ?? { gap: 10, overlap: 8 })); });
  return doc;
}

/** Place one flap with a slot target per station, blended by the same monotone cubic between them. */
function seat(doc: DesignDocument, id: string, frontId: string, targets: SlotTarget[]): DesignDocument {
  const part = findPart(doc, id) as WingElementPart;
  const spine = new Spine(doc.assembly);
  const front = new ElementLoft(findPart(doc, frontId) as WingElementPart, spine);
  const own = new ElementLoft(part, spine);
  const ys = part.stations.map((s) => s.y);
  const target = (y: number): SlotTarget => {
    let i = 0;
    while (i + 2 < ys.length && y > ys[i + 1]) i++;
    const t = Math.min(1, Math.max(0, (y - ys[i]) / (ys[i + 1] - ys[i])));
    const s = t * t * (3 - 2 * t);
    return { gap: targets[i].gap + s * (targets[i + 1].gap - targets[i].gap), overlap: targets[i].overlap + s * (targets[i + 1].overlap - targets[i].overlap) };
  };
  const at = (y: number): [number, number] => {
    const p = placeInSlot(front.paramsAt(y), own.paramsAt(y), target(y));
    if (!p) { const [x, z] = trailingEdge(front.paramsAt(y)); return [x, z + 20]; }
    return [p[0] - part.origin.x, p[1] - part.origin.z - spine.rise(y)];
  };
  const h = 0.4;
  const last = ys.length - 1;
  return replacePart(doc, {
    ...part,
    stations: part.stations.map((s, i) => {
      const [dx, dz] = at(s.y);
      const [ax, az] = i === 0 ? [dx, dz] : at(s.y - h);
      const [bx, bz] = i === last ? [dx, dz] : at(s.y + h);
      const w = i === 0 || i === last ? h : 2 * h;
      return { ...s, v: { ...s.v, dx, dz }, m: { ...s.m, dx: quiet((bx - ax) / w), dz: quiet((bz - az) / w) } };
    }),
  });
}

const dress = (doc: DesignDocument, motion?: WingSpec['motion'], gurney = 0): DesignDocument => {
  let d = addEndplates(doc).doc;
  d = addPylons(d).doc;
  d = addHinge(d).doc;
  if (gurney > 0) { const g = addGurney(d); d = g.doc; const p = g.id ? findPart(d, g.id) : undefined; if (p?.kind === 'gurney') d = replacePart(d, { ...p, height: gurney }); }
  return motion ? withAssembly(d, { motion: { ...d.assembly.motion, ...motion } }) : d;
};

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** Element k of a stack part-way between two stacks: 0 is the first, 1 the second. */
const blend = (a: SectionStack, b: SectionStack, k: number, t: number): { incidence: number; section: CubicValues } => ({
  incidence: mix(a.incidence[k], b.incidence[k], t),
  section: Object.fromEntries(CUBIC_KEYS.map((key) => [key, mix(a.sections[k][key], b.sections[k][key], t)])) as CubicValues,
});
const row = (y: number, chord: number, q: ReturnType<typeof blend>, sweep = 0, slot?: SlotTarget, turn = 0): Station =>
  ({ y, chord, incidence: q.incidence + turn, section: q.section, sweep, slot });

/** Deep, long-chord centre that rises, shortens and unloads towards the tips. */
export const spoonSpec: WingSpec = {
  name: 'Spoon', notes: 'Original template. Deep, long-chord centre that rises, shortens and unloads towards the tips.',
  origin: { x: 182, z: 798 }, tipRise: 41,
  spine: [{ y: 0, dz: -9 }, { y: 185, dz: -7 }, { y: 370, dz: -1 }, { y: 575, dz: 0 }],
  main: [row(0, 252, blend(HEAVY, MEDIUM, 0, 0.15)), row(185, 249, blend(HEAVY, MEDIUM, 0, 0.25), 1), row(370, 234, blend(HEAVY, MEDIUM, 0, 0.7), 8), row(575, 214, blend(HEAVY, MEDIUM, 0, 1), 18, undefined, 1.5)],
  flaps: [
    { name: 'Flap 1', stations: [
      row(0, 114, blend(HEAVY, MEDIUM, 1, 0.15), 0, { gap: 10.4, overlap: 9 }), row(185, 113, blend(HEAVY, MEDIUM, 1, 0.25), 0, { gap: 10.3, overlap: 8.6 }),
      row(370, 106, blend(HEAVY, MEDIUM, 1, 0.7), 0, { gap: 9.9, overlap: 7.5 }), row(575, 96, blend(HEAVY, MEDIUM, 1, 1), 0, { gap: 9.5, overlap: 6.5 }, -1.5),
    ] },
    { name: 'Flap 2', stations: [
      row(0, 86, blend(HEAVY, MEDIUM, 2, 0.15), 0, { gap: 10, overlap: 7.5 }), row(185, 85, blend(HEAVY, MEDIUM, 2, 0.25), 0, { gap: 10, overlap: 7.4 }),
      row(370, 80, blend(HEAVY, MEDIUM, 2, 0.7), 0, { gap: 9.8, overlap: 6.6 }), row(575, 74, blend(HEAVY, MEDIUM, 2, 1), 0, { gap: 9.5, overlap: 6 }, -2.5),
    ] },
  ],
};

/** Long chords and steep flaps carried almost to the tips. */
export const highSpec: WingSpec = {
  name: 'High downforce', notes: 'Original template. Long chords and steep flaps held across most of the span. The name states the design intention.',
  origin: { x: 172, z: 789 }, tipRise: 50,
  spine: [{ y: 0, dz: 0 }, { y: 240, dz: -4 }, { y: 440, dz: -1 }, { y: 575, dz: 0 }],
  main: [row(0, 256, blend(HEAVY, MEDIUM, 0, 0)), row(240, 256, blend(HEAVY, MEDIUM, 0, 0)), row(440, 248, blend(HEAVY, MEDIUM, 0, 0.3), 3), row(575, 236, blend(HEAVY, MEDIUM, 0, 0.75), 9)],
  flaps: [
    { name: 'Flap 1', stations: [
      row(0, 119, blend(HEAVY, MEDIUM, 1, 0), 0, { gap: 10.5, overlap: 9 }), row(240, 119, blend(HEAVY, MEDIUM, 1, 0), 0, { gap: 10.5, overlap: 9 }),
      row(440, 114, blend(HEAVY, MEDIUM, 1, 0.3), 0, { gap: 10, overlap: 8 }), row(575, 106, blend(HEAVY, MEDIUM, 1, 0.75), 0, { gap: 9.6, overlap: 7 }),
    ] },
    { name: 'Flap 2', stations: [
      row(0, 89, blend(HEAVY, MEDIUM, 2, 0), 0, { gap: 10, overlap: 7.5 }), row(240, 89, blend(HEAVY, MEDIUM, 2, 0), 0, { gap: 10, overlap: 7.5 }),
      row(440, 86, blend(HEAVY, MEDIUM, 2, 0.3), 0, { gap: 9.8, overlap: 7 }), row(575, 78, blend(HEAVY, MEDIUM, 2, 0.8), 0, { gap: 9.5, overlap: 6 }, -2),
    ] },
  ],
};

/** Two thin elements at low incidence with a shallow rise. */
export const lowSpec: WingSpec = {
  name: 'Low drag', notes: 'Original template. Two thin elements at low incidence. The name states the design intention. Section results carry no drag.',
  origin: { x: 206, z: 786 }, tipRise: 45,
  spine: [{ y: 0, dz: -4 }, { y: 200, dz: -3 }, { y: 400, dz: 0 }, { y: 575, dz: 0 }],
  main: [row(0, 248, blend(LIGHT, LIGHT, 0, 0)), row(200, 246, blend(LIGHT, LIGHT, 0, 0), 1), row(400, 232, blend(LIGHT, LIGHT, 0, 0), 8, undefined, -0.4), row(575, 212, blend(LIGHT, LIGHT, 0, 0), 20, undefined, -0.8)],
  flaps: [
    { name: 'Flap 1', stations: [
      row(0, 94, blend(LIGHT, LIGHT, 1, 0), 0, { gap: 10, overlap: 7 }), row(200, 93, blend(LIGHT, LIGHT, 1, 0), 0, { gap: 10, overlap: 7 }),
      row(400, 87, blend(LIGHT, LIGHT, 1, 0), 0, { gap: 9.7, overlap: 6 }, -1), row(575, 78, blend(LIGHT, LIGHT, 1, 0), 0, { gap: 9.4, overlap: 5 }, -2),
    ] },
  ],
};

export const TEMPLATES: TemplateInfo[] = [
  { id: 'blank', name: 'Blank', tagline: 'An empty studio. Draw the first chord or type its size.', build: () => blankDocument('Untitled wing') },
  {
    id: 'single', name: 'Single element', tagline: 'One inverted section across the full span, with endplates.',
    build: () => ({ ...addPylons(addEndplates(addMainplane(blankDocument('Single element'), { x: 210, z: 810, chord: 260, incidence: 2 })).doc).doc, notes: 'Original template. One inverted section.' }),
  },
  { id: 'rw-01', name: 'RW-01', tagline: 'The supplied three-element reference, unchanged.', build: () => installedSeedDocument() },
  { id: 'spoon', name: 'Spoon', tagline: 'Deep centre, thin raised tips. Three drawn sections.', build: () => dress(buildWing(spoonSpec), { straightAngle: -12 }) },
  { id: 'low-drag', name: 'Low drag', tagline: 'Two thin elements at low incidence.', intent: 'Design intention. Drag has not been measured.', build: () => dress(buildWing(lowSpec), { straightAngle: -8 }) },
  { id: 'high-downforce', name: 'High downforce', tagline: 'Long chords and steep flaps across most of the span.', intent: 'Design intention. Wing load has not been measured in 3D.', build: () => dress(buildWing(highSpec), { straightAngle: -14 }) },
];
export const templateOf = (id: string): TemplateInfo | undefined => TEMPLATES.find((t) => t.id === id);

/** A fresh copy with its own identity, so two projects from one template stay separate. */
export function startFrom(id: string): DesignDocument {
  const t = templateOf(id);
  if (!t) throw new Error(`Unknown template ${id}`);
  const d = t.build();
  return id === 'rw-01' ? d : { ...d, id: `wing-${crypto.randomUUID().slice(0, 8)}` };
}
