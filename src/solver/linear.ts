/** Dense LU with partial pivoting, row-major, in place. */
export interface LU { n: number; a: Float64Array; piv: Int32Array; norm1: number; singular: boolean }

export function luFactor(a: Float64Array, n: number): LU {
  const piv = new Int32Array(n);
  let norm1 = 0;
  for (let j = 0; j < n; j++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += Math.abs(a[i * n + j]);
    if (s > norm1) norm1 = s;
  }
  let singular = false;
  for (let k = 0; k < n; k++) {
    let p = k;
    let best = Math.abs(a[k * n + k]);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(a[i * n + k]);
      if (v > best) { best = v; p = i; }
    }
    piv[k] = p;
    if (!(best > norm1 * 1e-15)) { singular = true; break; }
    if (p !== k)
      for (let j = 0; j < n; j++) {
        const t = a[k * n + j];
        a[k * n + j] = a[p * n + j];
        a[p * n + j] = t;
      }
    const inv = 1 / a[k * n + k];
    const rowK = a.subarray(k * n, k * n + n);
    for (let i = k + 1; i < n; i++) {
      const f = a[i * n + k] * inv;
      a[i * n + k] = f;
      if (f === 0) continue;
      const rowI = a.subarray(i * n, i * n + n);
      for (let j = k + 1; j < n; j++) rowI[j] -= f * rowK[j];
    }
  }
  return { n, a, piv, norm1, singular };
}

export function luSolve({ n, a, piv }: LU, b: Float64Array): Float64Array {
  const x = Float64Array.from(b);
  for (let k = 0; k < n; k++) {
    const p = piv[k];
    if (p !== k) { const t = x[k]; x[k] = x[p]; x[p] = t; }
  }
  for (let i = 1; i < n; i++) {
    let s = x[i];
    for (let j = 0; j < i; j++) s -= a[i * n + j] * x[j];
    x[i] = s;
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = x[i];
    for (let j = i + 1; j < n; j++) s -= a[i * n + j] * x[j];
    x[i] = s / a[i * n + i];
  }
  return x;
}

function luSolveTransposed({ n, a, piv }: LU, b: Float64Array): Float64Array {
  const x = Float64Array.from(b);
  for (let i = 0; i < n; i++) {
    let s = x[i];
    for (let j = 0; j < i; j++) s -= a[j * n + i] * x[j];
    x[i] = s / a[i * n + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = x[i];
    for (let j = i + 1; j < n; j++) s -= a[j * n + i] * x[j];
    x[i] = s;
  }
  for (let k = n - 1; k >= 0; k--) {
    const p = piv[k];
    if (p !== k) { const t = x[k]; x[k] = x[p]; x[p] = t; }
  }
  return x;
}

/** Hager's 1-norm condition estimate (a lower bound that is normally within a small factor). */
export function conditionEstimate(lu: LU): number {
  const { n } = lu;
  let x: Float64Array = new Float64Array(n).fill(1 / n);
  let est = 0;
  for (let it = 0; it < 5; it++) {
    const y = luSolve(lu, x);
    let sum = 0;
    for (let i = 0; i < n; i++) sum += Math.abs(y[i]);
    if (sum <= est) break;
    est = sum;
    const z = luSolveTransposed(lu, Float64Array.from(y, (v) => (v >= 0 ? 1 : -1)));
    let j = 0;
    for (let i = 1; i < n; i++) if (Math.abs(z[i]) > Math.abs(z[j])) j = i;
    x = new Float64Array(n);
    x[j] = 1;
  }
  return est * lu.norm1;
}
