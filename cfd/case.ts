// Writes an OpenFOAM case for the cut of a design, from the same evaluated geometry the browser solver uses.
//   npx vite-node cfd/case.ts -- --out <dir> [--re 1000] [--wall 0.003] [--wake 0.012] [--dt 0.001] [--upstream 8] [--downstream 14] [--side 8] [--end 40] [--record 30] [--until 34] [--every 0.05] [--save 2] [--refine 1]
// Velocity is stored from --record to --until every --every. --save sets how often a restart state is written.
// Lengths are divided by the reference chord and speeds by the inlet speed, so one time unit is one chord of free-stream travel.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hashCoordinates } from '../src/core/hash';
import { evaluateDocument, cutStation } from '../src/geometry/evaluate';
import { slotGaps } from '../src/geometry/checks';
import { installedSeedDocument } from '../src/model/seed';
import { poseAngle } from '../src/geometry/motion';
import { REFERENCE_CHORD_MM } from '../src/solver/loads';
import { RUN_CUT_POINTS } from '../src/field/manifest';
import type { PoseName } from '../src/model/document';

const args = process.argv.slice(2).filter((a) => a !== '--');
const text = (k: string, d: string) => { const i = args.indexOf(`--${k}`); return i < 0 ? d : args[i + 1]; };
const num = (k: string, d: number) => { const v = Number(text(k, String(d))); if (!Number.isFinite(v)) throw new Error(`--${k} needs a number`); return v; };

const out = text('out', '');
if (!out) throw new Error('Give a case directory with --out');
const pose = text('pose', 'corner') as PoseName;
if (pose !== 'corner' && pose !== 'straight') throw new Error('--pose is corner or straight');
const y = num('y', 0);
const o = {
  re: num('re', 1000), wall: num('wall', 0.003), wake: num('wake', 0.012), dt: num('dt', 0.001), upstream: num('upstream', 8), downstream: num('downstream', 14),
  side: num('side', 8), end: num('end', 40), record: num('record', 30), until: num('until', 34), every: num('every', 0.05), save: num('save', 2), refine: num('refine', 1),
};
const L = REFERENCE_CHORD_MM;
const doc = installedSeedDocument();
const ev = evaluateDocument(doc);
const cut = cutStation(ev, y, pose, RUN_CUT_POINTS);
if (!cut.ok) throw new Error(cut.reason);
const patch = (id: string) => id.replace(/[^A-Za-z0-9]/g, '_');

/* ---------------------------------------------------------------- geometry */
const all = cut.elements.flatMap((e) => [...e.contour]);
const xs = all.filter((_, i) => i % 2 === 0).map((v) => v / L);
const zs = all.filter((_, i) => i % 2 === 1).map((v) => v / L);
const box = { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
const mid = (box.z0 + box.z1) / 2;
const f = (v: number) => v.toPrecision(12);
const geo: string[] = [`// ${doc.name}, ${pose}, Y ${y} mm. Coordinates are XR and Z divided by ${L} mm.`, 'Mesh.MshFileVersion = 2.2;'];
let p = 1;
let c = 1;
const loops: number[] = [];
const curves: Record<string, number[]> = {};
for (const e of cut.elements) {
  const n = e.contour.length / 2 - 1; // the last point repeats the first
  const first = p;
  for (let i = 0; i < n; i++) geo.push(`Point(${p++}) = {${f(e.contour[2 * i] / L)}, ${f(e.contour[2 * i + 1] / L)}, 0};`);
  const nose = first + n / 2;
  geo.push(`Spline(${c}) = {${first}:${nose}};`, `Spline(${c + 1}) = {${nose}:${first + n - 1}, ${first}};`, `Curve Loop(${c}) = {${c}, ${c + 1}};`);
  curves[patch(e.elementId)] = [c, c + 1];
  loops.push(c);
  c += 2;
}
const [X0, X1, Z0, Z1] = [box.x0 - o.upstream, box.x1 + o.downstream, mid - o.side, mid + o.side];
const q = p;
for (const [x, z] of [[X0, Z0], [X1, Z0], [X1, Z1], [X0, Z1]]) geo.push(`Point(${p++}) = {${f(x)}, ${f(z)}, 0};`);
const s = c;
geo.push(`Line(${s}) = {${q}, ${q + 1}};`, `Line(${s + 1}) = {${q + 1}, ${q + 2}};`, `Line(${s + 2}) = {${q + 2}, ${q + 3}};`, `Line(${s + 3}) = {${q + 3}, ${q}};`);
geo.push(`Curve Loop(${s}) = {${s}, ${s + 1}, ${s + 2}, ${s + 3}};`, `Plane Surface(1) = {${s}, ${loops.join(', ')}};`);
const walls = Object.values(curves).flat();
geo.push(
  'Mesh.MeshSizeExtendFromBoundary = 0; Mesh.MeshSizeFromPoints = 0; Mesh.MeshSizeFromCurvature = 0;',
  `Field[1] = Distance; Field[1].CurvesList = {${walls.join(', ')}}; Field[1].Sampling = 600;`,
  // Fine at the walls, still fine enough across the shear layers, then growing with distance.
  `Field[2] = MathEval; Field[2].F = "${o.wall / o.refine} + ${0.085 / o.refine}*F1";`,
  // The recorded window behind the wing.
  `Field[3] = Box; Field[3].VIn = ${o.wake / o.refine}; Field[3].VOut = ${1.2 / o.refine}; Field[3].XMin = ${f(box.x0 - 0.12)}; Field[3].XMax = ${f(box.x1 + 2.6)}; Field[3].YMin = ${f(mid - 0.45)}; Field[3].YMax = ${f(mid + 0.95)}; Field[3].Thickness = 6;`,
  'Field[4] = Min; Field[4].FieldsList = {2, 3};',
  'Background Field = 4;',
  'Mesh.Algorithm = 6; Mesh.RecombinationAlgorithm = 1; Recombine Surface{1};',
  'Mesh.Smoothing = 8;',
  'e[] = Extrude {0, 0, 0.1} { Surface{1}; Layers{1}; Recombine; };',
  'Physical Volume("fluid") = {e[1]};',
  'Physical Surface("frontAndBack") = {1, e[0]};',
  `Physical Surface("bottom") = {e[2]}; Physical Surface("outlet") = {e[3]}; Physical Surface("top") = {e[4]}; Physical Surface("inlet") = {e[5]};`,
);
Object.keys(curves).forEach((name, i) => geo.push(`Physical Surface("${name}") = {e[${6 + 2 * i}], e[${7 + 2 * i}]};`));

/* ------------------------------------------------------------ dictionaries */
const head = (cls: string, object: string) => `FoamFile { version 2.0; format ascii; class ${cls}; object ${object}; }\n`;
const names = Object.keys(curves);
const wallList = names.join(' ');
const files: Record<string, string> = {
  'mesh.geo': geo.join('\n') + '\n',
  'constant/transportProperties': `${head('dictionary', 'transportProperties')}transportModel Newtonian;\nnu [0 2 -1 0 0 0 0] ${1 / o.re};\n`,
  'constant/turbulenceProperties': `${head('dictionary', 'turbulenceProperties')}simulationType laminar;\n`,
  '0/U': `${head('volVectorField', 'U')}dimensions [0 1 -1 0 0 0 0];\ninternalField uniform (1 0 0);\nboundaryField {
  inlet { type fixedValue; value uniform (1 0 0); }
  outlet { type inletOutlet; inletValue uniform (0 0 0); value uniform (1 0 0); }
  top { type slip; }\n  bottom { type slip; }
  frontAndBack { type empty; }
${names.map((n) => `  ${n} { type noSlip; }`).join('\n')}\n}\n`,
  '0/p': `${head('volScalarField', 'p')}dimensions [0 2 -2 0 0 0 0];\ninternalField uniform 0;\nboundaryField {
  inlet { type zeroGradient; }\n  outlet { type fixedValue; value uniform 0; }
  top { type slip; }\n  bottom { type slip; }
  frontAndBack { type empty; }
${names.map((n) => `  ${n} { type zeroGradient; }`).join('\n')}\n}\n`,
  'system/fvSchemes': `${head('dictionary', 'fvSchemes')}ddtSchemes { default backward; }
gradSchemes { default Gauss linear; }
divSchemes { default none; div(phi,U) Gauss linearUpwind grad(U); div((nuEff*dev2(T(grad(U))))) Gauss linear; }
laplacianSchemes { default Gauss linear corrected; }
interpolationSchemes { default linear; }
snGradSchemes { default corrected; }
`,
  'system/fvSolution': `${head('dictionary', 'fvSolution')}solvers {
  p { solver GAMG; smoother GaussSeidel; tolerance 1e-6; relTol 0.02; }
  pFinal { $p; relTol 0; }
  U { solver smoothSolver; smoother symGaussSeidel; tolerance 1e-7; relTol 0; }
}
PISO { nCorrectors 2; nNonOrthogonalCorrectors 1; }
`,
  'system/controlDict': `${head('dictionary', 'controlDict')}application icoFoam;
startFrom latestTime; startTime 0; stopAt endTime; endTime ${o.end}; deltaT ${o.dt};
writeControl runTime; writeInterval ${o.save}; purgeWrite 0; writeFormat ascii; writePrecision 8; writeCompression off; timeFormat general; timePrecision 8; runTimeModifiable true;
functions {
  snapshots { type writeObjects; libs (utilityFunctionObjects); objects (U); writeOption anyWrite; timeStart ${o.record}; timeEnd ${o.until + o.every / 2}; writeControl runTime; writeInterval ${o.every}; }
  forces { type forceCoeffs; libs (forces); writeControl timeStep; writeInterval 10; patches (${wallList}); rho rhoInf; rhoInf 1; pRef 0; CofR (0 0 0); dragDir (1 0 0); liftDir (0 1 0); pitchAxis (0 0 1); magUInf 1; lRef 1; Aref 0.1; }
${names.map((n) => `  forces_${n} { type forceCoeffs; libs (forces); writeControl timeStep; writeInterval 10; patches (${n}); rho rhoInf; rhoInf 1; pRef 0; CofR (0 0 0); dragDir (1 0 0); liftDir (0 1 0); pitchAxis (0 0 1); magUInf 1; lRef 1; Aref 0.1; }`).join('\n')}
${['inlet', 'outlet'].map((n) => `  flux_${n} { type surfaceFieldValue; libs (fieldFunctionObjects); writeControl timeStep; writeInterval 10; log false; writeFields false; regionType patch; name ${n}; operation sum; fields (phi); }`).join('\n')}
  wake { type probes; libs (sampling); writeControl timeStep; writeInterval 10; fields (U); probeLocations ((${f(box.x1 + 0.5)} ${f(box.z1 + 0.05)} 0.05) (${f(box.x1 + 1)} ${f(box.z1 + 0.1)} 0.05) (${f(box.x1 + 2)} ${f(box.z1 + 0.15)} 0.05)); }
}
`,
};
for (const [name, body] of Object.entries(files)) {
  mkdirSync(join(out, name, '..'), { recursive: true });
  writeFileSync(join(out, name), body);
}
writeFileSync(join(out, 'case.json'), JSON.stringify({
  options: o, referenceChordMm: L, station: y, pose, poseAngleDeg: poseAngle(doc.assembly.motion, pose),
  geometryHash: hashCoordinates(cut.elements.map((e) => e.contour)), shapeHash: ev.shapeHash(), patches: names,
  elements: cut.elements.map((e) => ({ id: e.elementId, label: e.label })), gapsMm: slotGaps(ev, y, pose).map((g) => g.gap),
  domain: { x0: X0, x1: X1, z0: Z0, z1: Z1 }, box,
}, null, 1));
console.log(`${out}: Re ${o.re}, ${names.length} elements, gaps ${slotGaps(ev, y, pose).map((g) => g.gap.toFixed(2)).join(' and ')} mm`);
