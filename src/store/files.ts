import { BRAND } from '../config/brand';
import type { DesignDocument, PoseName } from '../model/document';
import { hasMotion } from '../model/document';
import { serialiseDesign } from '../model/schema';
import { comparisonCsv, pressureCsv } from '../solver/table';
import { analysisArchive, buildGlb, buildSurfaces } from '../export/surfaces';
import { evaluatedOf, get } from './store';
import { notify } from './actions';

function download(data: BlobPart, type: string, name: string, suffix: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${name.replace(/[^\w.-]+/g, '-').replace(/^-|-$/g, '') || 'design'}${suffix}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export const exportDesign = (doc: DesignDocument = get().doc): void => download(serialiseDesign(doc), 'application/json', doc.name, BRAND.documentFileSuffix);

export function exportPressure(): void {
  const s = get();
  const r = s.section.result;
  if (r && s.section.status === 'ready' && s.speedKmh > 0) download(pressureCsv(r, s), 'text/csv', `${s.doc.name}-Y${s.stationY}-${s.pose}`, '.cp.csv');
}

export function exportComparison(): void {
  const cases = get().compare.cases?.flatMap((c) => (c.result ? [{ ...c, result: c.result }] : []));
  if (cases?.length === 2) download(comparisonCsv(cases), 'text/csv', `${get().doc.name}-${cases[0].label}-${cases[1].label}`, '.compare.csv');
}

export function exportGlb(): void {
  const { doc, pose } = get();
  if (!doc.assembly.elementOrder.length) { notify('There is no geometry to export yet.', 'warning'); return; }
  download(buildGlb(evaluatedOf(doc), pose, doc.name), 'model/gltf-binary', `${doc.name}-${pose}`, '.glb');
}

/** Both endpoints as named closed solids with a manifest. Open or inside-out solids stop the export. */
export function exportAnalysis(): void {
  const { doc } = get();
  const ev = evaluatedOf(doc);
  if (!doc.assembly.elementOrder.length) { notify('There is no geometry to export yet.', 'warning'); return; }
  const open = buildSurfaces(ev, 'corner').entries.filter((e) => !e.closed);
  if (open.length) { notify(`Not exported. ${open.map((e) => e.bodyId).join(', ')} ${open.length === 1 ? 'is' : 'are'} not a closed solid. Repair the shape first.`, 'warning'); return; }
  const poses: PoseName[] = hasMotion(doc.assembly) ? ['corner', 'straight'] : ['corner'];
  download(analysisArchive(doc, ev, poses), 'application/zip', doc.name, '.surfaces.zip');
}
