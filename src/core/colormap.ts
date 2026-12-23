/**
 * Dark-centred diverging map for Cp. Zero is the studio black, suction runs blue, compression runs
 * red. Both arms use the same slope, so equal |Cp| has equal strength. Values beyond the ends saturate.
 */
export const CP_RANGE = { suction: -2, compression: 1 } as const;

const REACH = 2;
const SUCTION = ['#0e1215', '#143445', '#1f6483', '#4f9fc6', '#a9d9f0'];
const COMPRESSION = ['#0e1215', '#3b1f1c', '#7a3a2e', '#bf6c5a', '#f2b9aa'];

const rgb = (h: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
const arm = (stops: string[], t: number): [number, number, number] => {
  const x = Math.min(1, Math.max(0, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const a = rgb(stops[i]);
  const b = rgb(stops[i + 1]);
  return [0, 1, 2].map((k) => Math.round(a[k] + (b[k] - a[k]) * (x - i))) as [number, number, number];
};

export const cpColor = (cp: number): [number, number, number] =>
  cp < 0 ? arm(SUCTION, -cp / REACH) : arm(COMPRESSION, cp / REACH);

const span = CP_RANGE.compression - CP_RANGE.suction;

/** 512-texel lookup, linear from the suction limit to the compression limit. */
export function cpLookup(): Uint8Array {
  const n = 512;
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) out.set([...cpColor(CP_RANGE.suction + (span * i) / (n - 1)), 255], i * 4);
  return out;
}

export const cpGradientCss = (): string =>
  `linear-gradient(to right, ${Array.from({ length: 25 }, (_, i) => `rgb(${cpColor(CP_RANGE.suction + (span * i) / 24).join(' ')})`).join(', ')})`;

/** Local speed over free-stream speed. One blue ramp from dark to light, the same range for every result. */
export const SPEED_RANGE = { low: 0, high: 2.5 } as const;
const SPEED: [number, string][] = [[0, '#050608'], [0.5, '#0d1a21'], [1, '#17394a'], [1.5, '#2c7391'], [2, '#68b5d3'], [2.5, '#e3f6fd']];
export function speedColor(v: number): [number, number, number] {
  const x = Math.min(SPEED_RANGE.high, Math.max(SPEED_RANGE.low, v));
  const i = Math.min(SPEED.length - 2, SPEED.findIndex((_, k) => k + 1 === SPEED.length || x <= SPEED[k + 1][0]));
  const [a, ca] = SPEED[i];
  const [b, cb] = SPEED[i + 1];
  const [p, q] = [rgb(ca), rgb(cb)];
  return [0, 1, 2].map((k) => Math.round(p[k] + (q[k] - p[k]) * ((x - a) / (b - a)))) as [number, number, number];
}
export const speedGradientCss = (): string => `linear-gradient(to right, ${SPEED.map(([v, c]) => `${c} ${(v / SPEED_RANGE.high) * 100}%`).join(', ')})`;
