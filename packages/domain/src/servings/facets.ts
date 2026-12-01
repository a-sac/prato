import type { FacetMap } from '../household/visibility';
import type { CellKind } from '../planner/types';
import type { HouseholdServing, PrivateServing } from './types';

/**
 * 012b facets of a household serving: who and which meal are household data; the scale and the
 * components are `portion` on a shared meal and `mealName` on an individual meal or lunch box.
 */
export function servingFacetMap(kind: CellKind): FacetMap<HouseholdServing> {
  const facet = kind === 'shared' ? 'portion' : 'mealName';
  return { mealKey: 'household', memberId: 'household', scale: facet, components: facet };
}

/**
 * 012b facets of the private serving (ADR-033): plan structure under `plan`, the day type under
 * `training`, plan-fit (compliance) under `goals` (ADR-034). Never stored in household rows.
 */
export const privateServingFacetMap: FacetMap<PrivateServing> = Object.freeze({
  memberId: 'household',
  dayType: 'training',
  portions: 'plan',
  componentBuckets: 'plan',
  compliance: 'goals',
});
