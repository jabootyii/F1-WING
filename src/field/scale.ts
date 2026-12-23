/** Colour scale for speed. Data stay physical up to the last step, and only this maps them to colour. */
export type SpeedMap = 'speed' | 'uniform';
/** Limits in units of the free-stream speed, or in m/s. */
export interface SpeedScale { unit: 'ratio' | 'ms'; lo: number; hi: number }
export const DEFAULT_SCALE: SpeedScale = { unit: 'ratio', lo: 0, hi: 2 };
/** The same picture at the default 180 km/h, labelled in m/s. */
export const DEFAULT_STEADY: SpeedScale = { unit: 'ms', lo: 0, hi: 100 };

/** The scale as multiples of the free stream. A scale in m/s needs a speed to mean anything. */
export const ratioScale = (s: SpeedScale, freestream: number): { lo: number; hi: number } =>
  s.unit === 'ratio' || freestream <= 0 ? { lo: s.lo, hi: s.hi } : { lo: s.lo / freestream, hi: s.hi / freestream };
/** The same picture in the other unit. */
export const convertScale = (s: SpeedScale, unit: SpeedScale['unit'], freestream: number): SpeedScale => {
  if (s.unit === unit || freestream <= 0) return s;
  const k = unit === 'ms' ? freestream : 1 / freestream;
  return { unit, lo: s.lo * k, hi: s.hi * k };
};

type Stop = [number, string];
/** Slow blue, cyan, green at the free stream, then yellow and red. The free stream always sits at the middle. */
const SPEED: Stop[] = [
  [0, '#1a1068'], [0.09, '#1b2bb0'], [0.2, '#1463ea'], [0.31, '#12a2ee'], [0.4, '#17cfc6'], [0.5, '#2bd46a'],
  [0.6, '#9ade3a'], [0.69, '#f2e033'], [0.79, '#fbab24'], [0.9, '#ef5a22'], [1, '#c81e24'],
];
/** Viridis, sampled. Equal steps in speed look equally large, also with most colour vision deficiencies. */
const UNIFORM: Stop[] = [
  [0, '#440154'], [0.125, '#472d7b'], [0.25, '#3b528b'], [0.375, '#2c728e'], [0.5, '#21918c'], [0.625, '#28ae80'], [0.75, '#5ec962'], [0.875, '#addc30'], [1, '#fde725'],
];
/** Speeds beyond the ends get their own colours, so clipping is visible in the field as well as in the legend. */
export const OVER = '#fff1f4';
export const UNDER = '#05060a';

const rgb = (h: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
const TABLE: Record<SpeedMap, Stop[]> = { speed: SPEED, uniform: UNIFORM };

/* Stops are joined by a smooth curve in OKLab. Straight segments in RGB leave kinks that read as false contour lines. */
type Triple = [number, number, number];
const toLab = (h: string): Triple => {
  const [r, g, b] = rgb(h).map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
};
const fromLab = ([L, A, B]: Triple): Triple => {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
    .map((c) => { const v = Math.min(1, Math.max(0, c)); return Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)); }) as Triple;
};
const lab = new Map<SpeedMap, { t: number[]; c: Triple[]; d: Triple[] }>();
function curve(map: SpeedMap) {
  let q = lab.get(map);
  if (!q) {
    const t = TABLE[map].map((s) => s[0]);
    const c = TABLE[map].map((s) => toLab(s[1]));
    const n = t.length;
    const slope = (i: number, k: number) => (c[i + 1][k] - c[i][k]) / (t[i + 1] - t[i]);
    // Monotone cubic slopes, so no channel overshoots between two stops.
    const d = c.map((_, i) => [0, 1, 2].map((k) => {
      if (i === 0) return slope(0, k);
      if (i === n - 1) return slope(n - 2, k);
      const [a, b] = [slope(i - 1, k), slope(i, k)];
      return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
    }) as Triple);
    q = { t, c, d };
    lab.set(map, q);
  }
  return q;
}

/** Colour at a position 0 to 1 along the map. */
export function mapColor(map: SpeedMap, at: number): [number, number, number] {
  const { t, c, d } = curve(map);
  const x = Math.min(1, Math.max(0, at));
  let i = 0;
  while (i < t.length - 2 && x > t[i + 1]) i++;
  const h = t[i + 1] - t[i];
  const s = (x - t[i]) / h;
  const [h00, h10, h01, h11] = [(1 + 2 * s) * (1 - s) ** 2, s * (1 - s) ** 2, s * s * (3 - 2 * s), s * s * (s - 1)];
  return fromLab([0, 1, 2].map((k) => h00 * c[i][k] + h10 * h * d[i][k] + h01 * c[i + 1][k] + h11 * h * d[i + 1][k]) as Triple);
}

/** Position along the map for a speed ratio. Below 0 or above 1 means outside the scale. */
export function mapPosition(map: SpeedMap, v: number, lo: number, hi: number): number {
  if (map === 'speed' && lo < 1 && hi > 1) return v < 1 ? (0.5 * (v - lo)) / (1 - lo) : 0.5 + (0.5 * (v - 1)) / (hi - 1);
  return (v - lo) / (hi - lo);
}
export function speedPaint(map: SpeedMap, v: number, lo: number, hi: number): [number, number, number] {
  const t = mapPosition(map, v, lo, hi);
  return t > 1 ? rgb(OVER) : t < 0 ? rgb(UNDER) : mapColor(map, t);
}

export const LUT_SIZE = 1024;
export function speedLookup(map: SpeedMap): Uint8Array {
  const out = new Uint8Array(LUT_SIZE * 4);
  for (let i = 0; i < LUT_SIZE; i++) out.set([...mapColor(map, i / (LUT_SIZE - 1)), 255], i * 4);
  return out;
}
/** Legend gradient on a linear axis from lo to hi. */
export const scaleCss = (map: SpeedMap, lo: number, hi: number): string =>
  `linear-gradient(to right, ${Array.from({ length: 49 }, (_, i) => `rgb(${mapColor(map, mapPosition(map, lo + ((hi - lo) * i) / 48, lo, hi)).join(' ')})`).join(', ')})`;

/** Round numbers for the legend. */
export function ticks(lo: number, hi: number, target = 6): number[] {
  const raw = (hi - lo) / target;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= raw * 0.999) as number;
  const out: number[] = [];
  for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + step * 1e-6; i++) out.push(Number((i * step).toPrecision(6)));
  return out;
}
