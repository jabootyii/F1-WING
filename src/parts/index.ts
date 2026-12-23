import { registerPart } from './registry';
import { wingElementDefinition } from './wingElement';
import { endplateDefinition, pivotDefinition, pylonDefinition } from './hardware';
import { gurneyDefinition } from './gurney';

let ready = false;
/** Registers the parts of the rear wing. Safe to call more than once. */
export function registerCoreParts(): void {
  if (ready) return;
  ready = true;
  registerPart(wingElementDefinition);
  registerPart(endplateDefinition);
  registerPart(pylonDefinition);
  registerPart(pivotDefinition);
  registerPart(gurneyDefinition);
}
