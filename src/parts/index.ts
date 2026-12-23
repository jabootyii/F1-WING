import { registerPart } from './registry';
import { wingElementDefinition } from './wingElement';
import { endplateDefinition, pivotDefinition, pylonDefinition } from './hardware';

let ready = false;
/** Registers the parts that ship with Stage 01. Safe to call more than once. */
export function registerCoreParts(): void {
  if (ready) return;
  ready = true;
  registerPart(wingElementDefinition);
  registerPart(endplateDefinition);
  registerPart(pylonDefinition);
  registerPart(pivotDefinition);
}
