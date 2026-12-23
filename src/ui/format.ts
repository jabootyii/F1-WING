export const minus = (s: string): string => s.replace(/-/g, '−');
/** A value that rounds to zero is written without a sign. */
export const fmt = (v: number, d = 1): string => { const t = v.toFixed(d); return minus(Number(t) === 0 ? t.replace('-', '') : t); };
export const signed = (v: number, d = 1): string => { const t = Math.abs(v).toFixed(d); return `${Number(t) === 0 ? '' : v > 0 ? '+' : '−'}${t}`; };
export const poseName = (p: 'corner' | 'straight'): string => (p === 'corner' ? 'Corner' : 'Straight');
/** Ticks and lengths shared by every load display, so two results can be compared by eye. */
export const LOAD_STEPS = [700, 1500, 3000, 6000, 12000, 30000] as const;
export const loadScale = (max: number): number => LOAD_STEPS.find((s) => s >= max) ?? max;
/** Length of the downforce arrow, millimetres in the model for each N/m. */
export const ARROW = 0.1;
export const contourPath = (c: ArrayLike<number>, f: (x: number, z: number) => [number, number], close = true): string => {
  let d = '';
  for (let i = 0; i < c.length; i += 2) { const [x, y] = f(c[i], c[i + 1]); d += `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`; }
  return close && d ? `${d}Z` : d;
};
/** Per cent change, or null when the base is too small to divide by: below 2% of dynamic pressure times the reference chord. */
export const percent = (from: number, to: number, q: number, refChordMm: number): number | null =>
  (Math.abs(from) < 0.02 * q * (refChordMm / 1000) || q === 0 ? null : ((to - from) / Math.abs(from)) * 100);
