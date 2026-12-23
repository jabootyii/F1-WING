import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { designToScene, designToSI, sceneToDesign, siToDesign, DESIGN_TO_SCENE_MATRIX, type Vec3 } from '../src/core/frames';
import { canonicalJson, hashJson, sha256 } from '../src/core/hash';
import { kmhToMs } from '../src/core/units';
import { installedSeedDocument, rawSeedDocument, SEED, SEED_CHECKSUM } from '../src/model/seed';
import { migrate, parseDesign, parseDesignText, SchemaError, serialiseDesign } from '../src/model/schema';
import { describeDifferences, LIMITS, readDip, readParam, resetElement, setCentreDip, setElementParam, setTipRise } from '../src/model/commands';
import { evaluateDocument } from '../src/geometry/evaluate';
import { sectionPoint } from '../src/geometry/section';
import type { DesignDocument } from '../src/model/document';

const base = installedSeedDocument();
const edited = setElementParam(setCentreDip(base, 5), 'flap-2', 'incidence', 16.25, { scope: 'tip', keepSlots: false });
const point = (d: DesignDocument, id: string, y: number, u = 0.4): Vec3 => {
  const [x, z] = sectionPoint(evaluateDocument(d).loft(id).paramsAt(y), u, 1);
  return [x, y, z];
};
const mutate = (fn: (d: any) => void): unknown => { const d = JSON.parse(serialiseDesign(base)); fn(d); return d; };

describe('Units, frames and hashes', () => {
  it('round-trips millimetres to SI and back, and km/h uses 3.6', () => {
    for (const p of [[185, -575, 757], [610.123456, 112.5, 846.25], [0, 0, 0]] as Vec3[]) siToDesign(designToSI(p)).forEach((v, i) => expect(v).toBeCloseTo(p[i], 9));
    expect(designToSI([1000, 500, 250])).toEqual([1, 0.5, 0.25]);
    expect(kmhToMs(180)).toBe(50);
  });
  it('uses one proper rotation for graphics, so handedness and normals survive', () => {
    const p: Vec3 = [185, -575, 757];
    sceneToDesign(designToScene(p)).forEach((v, i) => expect(v).toBeCloseTo(p[i], 9));
    const [x, y, z] = ([[1000, 0, 0], [0, 1000, 0], [0, 0, 1000]] as Vec3[]).map(designToScene);
    const cross = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
    cross.forEach((v, i) => expect(v).toBeCloseTo(z[i], 12));
    const M = DESIGN_TO_SCENE_MATRIX;
    const viaMatrix = [0, 1, 2].map((r) => M[r] * p[0] + M[4 + r] * p[1] + M[8 + r] * p[2] + M[12 + r]);
    designToScene(p).forEach((v, i) => expect(v).toBeCloseTo(viaMatrix[i], 12));
  });
  it('hashes match the published SHA-256 vector and ignore key order', () => {
    expect(sha256(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(canonicalJson({ b: 1, a: [1, { d: 2, c: 3 }] })).toBe('{"a":[1,{"c":3,"d":2}],"b":1}');
    expect(hashJson({ a: 1, b: 2 })).toBe(hashJson({ b: 2, a: 1 }));
  });
});

describe('Documents', () => {
  it('keeps the supplied seed file as the only source of RW-01', () => {
    const file = JSON.parse(readFileSync(new URL('../Strata-26-Seed.json', import.meta.url), 'utf8'));
    expect(hashJson(file)).toBe(hashJson(SEED));
    expect(base.derivedFrom?.checksum).toBe(SEED_CHECKSUM);
  });
  it('round-trips edited JSON with an identical document, hash and shape', () => {
    const back = parseDesignText(serialiseDesign(edited));
    expect(back).toEqual(edited);
    expect(hashJson(back)).toBe(hashJson(edited));
    expect(evaluateDocument(back).shapeHash()).toBe(evaluateDocument(edited).shapeHash());
  });
  it('imports the raw seed as RW-01 and refuses a tampered one', () => {
    expect(hashJson(parseDesign(migrate(SEED)).assembly)).toBe(hashJson(base.assembly));
    expect(() => parseDesign({ ...SEED, name: 'other' })).toThrow(SchemaError);
  });
  it('rejects malformed, hostile and inconsistent files with a path', () => {
    const bad: [string, unknown][] = [
      ['unknown schema', mutate((d) => { d.schema = 'strata.design.v9'; })],
      ['non-finite chord', mutate((d) => { d.assembly.parts[0].stations[0].v.chord = null; })],
      ['text for a number', mutate((d) => { d.assembly.halfSpan = '575'; })],
      ['duplicate ids', mutate((d) => { d.assembly.parts[1].id = d.assembly.parts[0].id; })],
      ['missing element', mutate((d) => { d.assembly.elementOrder.pop(); })],
      ['unknown part kind', mutate((d) => { d.assembly.parts[0].kind = 'script'; })],
      ['array for an object', mutate((d) => { d.assembly = []; })],
    ];
    for (const [label, v] of bad) expect(() => parseDesign(v), label).toThrow(SchemaError);
    expect(() => parseDesignText('{"schema":')).toThrow(/not valid JSON/);
    expect(() => parseDesignText(' '.repeat(2_000_001))).toThrow(/2 MB/);
  });
  it('drops fields it does not know instead of carrying them along', () => {
    expect(parseDesign(mutate((d) => { d.extra = { run: 'alert(1)' }; }))).toEqual(base);
  });
});

describe('Edits', () => {
  it('a 5 mm centre dip keeps the tips and tapers smoothly, shared by all three profiles', () => {
    const d = setCentreDip(base, 5);
    const profile = (id: string) => [0, 50, 100, 200, 300, 400, 500, 575].map((y) => {
      const a = point(base, id, y);
      const b = point(d, id, y);
      expect(b[0]).toBeCloseTo(a[0], 9);
      return a[2] - b[2];
    });
    const main = profile('main');
    console.log('5 mm dip, drop by |Y| 0..575:', main.map((v) => v.toFixed(4)).join(' '));
    expect(main[0]).toBeCloseTo(5, 9);
    expect(main[7]).toBeCloseTo(0, 9);
    for (let i = 1; i < main.length; i++) expect(main[i]).toBeLessThan(main[i - 1]);
    for (const id of ['flap-1', 'flap-2']) profile(id).forEach((v, i) => expect(v).toBeCloseTo(main[i], 9));
    // No kink: slope vanishes at the centre and at the tips.
    const drop = (y: number) => point(base, 'main', y)[2] - point(d, 'main', y)[2];
    expect(Math.abs(drop(0.5) - drop(0)) / 0.5).toBeLessThan(1e-4);
    expect(Math.abs(drop(575) - drop(574.5)) / 0.5).toBeLessThan(1e-4);
    expect(drop(-200)).toBeCloseTo(drop(200), 9);
  });
  it('an independent flap edit leaves every other part untouched', () => {
    const d = setElementParam(base, 'flap-2', 'incidence', 17, { scope: 'span', keepSlots: true });
    for (const p of base.assembly.parts) if (p.id !== 'flap-2') expect(d.assembly.parts).toContain(p);
    expect(point(d, 'flap-1', 0)).toEqual(point(base, 'flap-1', 0));
    expect(point(d, 'flap-2', 0, 1)).not.toEqual(point(base, 'flap-2', 0, 1));
  });
  it('Keep slots moves later flaps with the trailing edge; off leaves them in place', () => {
    const on = setElementParam(base, 'main', 'chord', 260, { scope: 'span', keepSlots: true });
    const off = setElementParam(base, 'main', 'chord', 260, { scope: 'span', keepSlots: false });
    expect(point(on, 'flap-1', 0)[0] - point(base, 'flap-1', 0)[0]).toBeCloseTo(12 * Math.cos(Math.PI / 180), 6);
    expect(point(off, 'flap-1', 0)).toEqual(point(base, 'flap-1', 0));
  });
  it('centre and tip scopes touch only their stations', () => {
    const d = setElementParam(base, 'flap-1', 'chord', 125, { scope: 'centre', keepSlots: false });
    const loft = evaluateDocument(d).loft('flap-1');
    expect(loft.paramsAt(0).chord).toBeCloseTo(125, 9);
    expect(loft.paramsAt(575).chord).toBeCloseTo(115, 9);
    expect(loft.paramsAt(-575).chord).toBeCloseTo(115, 9);
    expect(readParam(d, 'flap-1', 'chord', 'tip')).toBe(115);
  });
  it('limits, ignores non-finite input, and returns the same object for no change', () => {
    const o = { scope: 'span', keepSlots: false } as const;
    expect(readParam(setElementParam(base, 'main', 'chord', 1e9, o), 'main', 'chord', 'span')).toBe(LIMITS.chord.max);
    expect(setElementParam(base, 'main', 'chord', NaN, o)).toBe(base);
    expect(setElementParam(base, 'main', 'chord', 248, o)).toBe(base);
    expect(setCentreDip(base, Infinity)).toBe(base);
    expect(setTipRise(base, 48)).toBe(base);
  });
  it('reset and inverse edits return to the RW-01 shape', () => {
    const o = { scope: 'span', keepSlots: false } as const;
    const there = setElementParam(base, 'flap-1', 'incidence', 11, o);
    expect(evaluateDocument(resetElement(there, 'flap-1')).shapeHash()).toBe(evaluateDocument(base).shapeHash());
    expect(evaluateDocument(setElementParam(there, 'flap-1', 'incidence', 7, o)).shapeHash()).toBe(evaluateDocument(base).shapeHash());
    expect(readDip(setCentreDip(setCentreDip(base, 22), 0))).toBe(0);
  });
  it('describes only what differs', () => {
    expect(describeDifferences(base, base)).toEqual([]);
    expect(describeDifferences(base, edited).map((d) => d.label)).toEqual(['Centre dip', 'Flap 2 incidence, tip']);
  });
  it('gives the raw seed a different shape hash from the installed wing, and stable hashes for both', () => {
    expect(evaluateDocument(rawSeedDocument()).shapeHash()).not.toBe(evaluateDocument(base).shapeHash());
    expect(evaluateDocument(installedSeedDocument()).designHash).toBe(evaluateDocument(base).designHash);
  });
});
