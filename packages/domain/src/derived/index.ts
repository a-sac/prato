export * from './types';
export {
  MACRO_NUTRIENT,
  addValues,
  equivalentMacros,
  groupPortionProfile,
  scaleValue,
} from './compose';
export { deriveTargets, type DeriveError } from './derive';
export { DERIVED_METHOD, DERIVED_ROUNDING, roundTo, toDerivedTarget } from './round';
export {
  effectiveTarget,
  targetsSideBySide,
  type TargetPair,
  type TargetPairs,
  type TargetsSideBySide,
} from './view';
