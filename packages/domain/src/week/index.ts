// Stored week proposal (033a, ADR-067): pure. Servers store `WeekDoc` (household) and
// `PersonWeekDoc` (person, `self`), read both through `load*`, and answer each viewer with
// `weekViewFor`.
export * from './types';
export { loadPersonWeekDoc, loadWeekDoc } from './load';
export { dropPastPersonal, forCheck, splitDraft, withoutPastDays } from './split';
export { afterEdit, setApproval, weekStatus } from './approval';
export { attendanceOf, contextDrift, plannedMealFacetMap, weekViewFor } from './view';
export { defaultEater, recentFrom, withLeftoverSnapshot, withRhythmSnapshot } from './input';
export { adoptBankRefs, bankRefsOf } from './bank';
export {
  applySwap,
  SWAP_LIMITS,
  swapGate,
  swapOptions,
  swapTarget,
  type SwapResult,
  type SwapTarget,
} from './swap';
export { carryDrift, carryFrom, carryRootsOf, generateCarried, offeredCarry } from './carry';
export { carryGuests, guestCell, homeCellKey, partsAt, setGuests } from './guests';
export { PLAN_FITS, planFitsOf, type PlanFit } from './fits';
export { sampleDays, sampleView, type SampleRecipe, type SampleWeek } from './sample';
