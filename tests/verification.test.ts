import { describe, expect, it } from 'vitest';
import { solvePanels, type PanelContour } from '../src/solver/panel';
import { unitLoads } from '../src/solver/loads';

/** Checks of the panel method against exact potential-flow solutions, not against itself. */
type C = [number, number];
const add = (a: C, b: C): C => [a[0] + b[0], a[1] + b[1]];
const sub = (a: C, b: C): C => [a[0] - b[0], a[1] - b[1]];
const mul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const div = (a: C, b: C): C => { const d = b[0] ** 2 + b[1] ** 2; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
const conj = (a: C): C => [a[0], -a[1]];
const abs = (a: C) => Math.hypot(a[0], a[1]);
/** Principal power. The ratio (ζ − b)/(ζ + b) is negative real only on the segment inside the circle. */
const pow = (a: C, n: number): C => { const t = n * Math.atan2(a[1], a[0]); const r = abs(a) ** n; return [r * Math.cos(t), r * Math.sin(t)]; };
const log: string[] = [];

/** Kármán–Trefftz section with a finite trailing-edge angle, exact Cp and lift. */
function karmanTrefftz(N: number, alphaDeg: number) {
  const b = 1;
  const tau = 9 * Math.PI / 180;
  const n = 2 - tau / Math.PI;
  const mu: C = [-0.09, 0.07];
  const R = Math.hypot(b - mu[0], mu[1]);
  const beta = Math.asin(mu[1] / R);
  const alpha = (alphaDeg * Math.PI) / 180;
  const gammaOver2pi = 2 * R * Math.sin(alpha + beta);
  const at = (th: number): { z: C; speed: number } => {
    const zeta = add(mu, [R * Math.cos(th), R * Math.sin(th)]);
    const rho = div(sub(zeta, [b, 0]), add(zeta, [b, 0]));
    const r = pow(rho, n);
    const z = mul([n * b, 0], div(add([1, 0], r), sub([1, 0], r)));
    const e = sub(zeta, mu);
    const dw = add(sub([Math.cos(alpha), -Math.sin(alpha)], div([R * R * Math.cos(alpha), R * R * Math.sin(alpha)], mul(e, e))), div([0, gammaOver2pi], e));
    const dr = mul([n, 0], mul(pow(rho, n - 1), div([2 * b, 0], mul(add(zeta, [b, 0]), add(zeta, [b, 0])))));
    const dz = div(mul([2 * n * b, 0], dr), mul(sub([1, 0], r), sub([1, 0], r)));
    return { z, speed: abs(dw) / abs(dz) };
  };
  const theta = (i: number) => -beta + (2 * Math.PI * i) / N;
  const rot: C = [Math.cos(-alpha), Math.sin(-alpha)];
  const xz = new Float64Array((N + 1) * 2);
  let x0 = Infinity;
  let x1 = -Infinity;
  for (let i = 0; i <= N; i++) {
    const z = i % N === 0 ? ([n * b, 0] as C) : at(theta(i)).z;
    x0 = Math.min(x0, z[0]); x1 = Math.max(x1, z[0]);
    const r = mul(z, rot);
    xz[2 * i] = r[0] * 100; xz[2 * i + 1] = r[1] * 100;
  }
  return { contour: { id: 'kt', xz, lifting: true } as PanelContour, cp: (i: number) => 1 - at(theta(i + 0.5)).speed ** 2, lift: 4 * Math.PI * gammaOver2pi, chord: x1 - x0 };
}

describe('Section solver against exact solutions', () => {
  it('Kármán–Trefftz section: pressure and lift converge to the conformal map', () => {
    const errors = [64, 128, 256, 512].map((N) => {
      const kt = karmanTrefftz(N, 5);
      const s = solvePanels([kt.contour]);
      let sum = 0;
      let count = 0;
      for (let i = Math.ceil(N * 0.02); i < N * 0.98; i++) { sum += (s.cp[i] - kt.cp(i)) ** 2; count++; }
      const u = unitLoads(s)[0];
      const lift = -u.circulation / 0.1; // one unit is 100 mm
      const exact = kt.lift;
      log.push(`KT N=${N}: rms Cp error ${Math.sqrt(sum / count).toExponential(2)}, lift ${lift.toFixed(5)} exact ${exact.toFixed(5)}, error ${((lift / exact - 1) * 100).toFixed(3)}%`);
      return { cp: Math.sqrt(sum / count), lift: Math.abs(lift / exact - 1) };
    });
    console.log(log.join('\n'));
    for (let i = 1; i < errors.length; i++) { expect(errors[i].cp).toBeLessThan(errors[i - 1].cp); expect(errors[i].lift).toBeLessThan(errors[i - 1].lift); }
    expect(errors[2].cp).toBeLessThan(0.02);
    expect(errors[2].lift).toBeLessThan(0.01);
  });

  it('two close cylinders: mutual interference matches the method of images', () => {
    const a = 1;
    for (const [label, half] of [['side by side', [0, 1.1]], ['tandem', [1.1, 0]]] as [string, C][]) {
      const centres: C[] = [[-half[0], -half[1]], half];
      // Repeated circle-theorem reflections of the free stream: a rapidly shrinking doublet series.
      const doublets: { m: C; at: C }[] = [];
      let front = centres.map((c, k) => ({ m: [a * a, 0] as C, at: c, k }));
      for (let r = 0; r < 60; r++) {
        doublets.push(...front);
        front = front.map((d) => {
          const k = 1 - d.k;
          const g = conj(sub(centres[k], d.at));
          return { m: mul([-a * a, 0], div(conj(d.m), mul(g, g))), at: sub(centres[k], div([a * a, 0], g)), k };
        });
      }
      const speed = (z: C) => abs(doublets.reduce((w, d) => { const e = sub(z, d.at); return sub(w, div(d.m, mul(e, e))); }, [1, 0] as C));
      const errs = [64, 128, 256].map((N) => {
        const s = solvePanels(centres.map((c, k) => {
          const xz = new Float64Array((N + 1) * 2);
          for (let i = 0; i <= N; i++) { const t = (2 * Math.PI * (i % N)) / N; xz[2 * i] = (c[0] + Math.cos(t)) * 100; xz[2 * i + 1] = (c[1] + Math.sin(t)) * 100; }
          return { id: `c${k}`, xz, lifting: false };
        }));
        let worst = 0;
        for (let p = 0; p < s.n; p++) {
          const c = centres[p < N ? 0 : 1];
          const t = (2 * Math.PI * ((p % N) + 0.5)) / N;
          worst = Math.max(worst, Math.abs(Math.abs(s.vt[p]) - speed([c[0] + Math.cos(t), c[1] + Math.sin(t)])));
        }
        return worst;
      });
      console.log(`cylinders ${label}: max |V| error ${errs.map((e) => e.toExponential(2)).join(' ')}`);
      expect(errs[2]).toBeLessThan(errs[0]);
      expect(errs[2]).toBeLessThan(0.03);
    }
  });

  it('an unevenly panelled circle still converges to 1 − 4 sin²θ', () => {
    const errs = [64, 128, 256, 512].map((N) => {
      const th = (i: number) => (2 * Math.PI * i) / N + 0.45 * Math.sin((4 * Math.PI * i) / N);
      const xz = new Float64Array((N + 1) * 2);
      for (let i = 0; i <= N; i++) { xz[2 * i] = 100 * Math.cos(th(i % N)); xz[2 * i + 1] = 100 * Math.sin(th(i % N)); }
      const s = solvePanels([{ id: 'c', xz, lifting: false }]);
      let e = 0;
      for (let p = 0; p < N; p++) e = Math.max(e, Math.abs(s.cp[p] - (1 - 4 * Math.sin(Math.atan2(s.zc[p], s.xc[p])) ** 2)));
      return e;
    });
    console.log('uneven circle max |Cp error|', errs.map((e) => e.toExponential(2)).join(' '));
    expect(errs[3]).toBeLessThan(errs[0] / 4);
    expect(errs[3]).toBeLessThan(0.02);
  });
});
