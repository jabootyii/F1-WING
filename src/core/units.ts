/**
 * Design units: millimetres and degrees. Solver units: SI (m, s, kg, rad).
 * Every conversion in the application goes through this file.
 */
export const DEG = Math.PI / 180;
export const degToRad = (d: number): number => d * DEG;
export const radToDeg = (r: number): number => r / DEG;
export const mmToM = (mm: number): number => mm / 1000;
export const mToMm = (m: number): number => m * 1000;
export const kmhToMs = (kmh: number): number => kmh / 3.6;
export const msToKmh = (ms: number): number => ms * 3.6;

/** ISA sea-level density used as the default section-preview condition. */
export const RHO_ISA = 1.225;

/** Dynamic pressure in pascals from SI density and speed. */
export const dynamicPressure = (rho: number, speedMs: number): number => 0.5 * rho * speedMs * speedMs;
