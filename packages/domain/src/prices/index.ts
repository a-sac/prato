export { PRICE_BOUNDS } from './bounds';
export {
  basketLines,
  budgetStatus,
  referenceStore,
  summariseBasket,
  type BasketReference,
  type BasketSummary,
  type BudgetState,
  type BudgetStatus,
  type StoreSummary,
  type SummaryOptions,
} from './basket';
export { displayRange, parseEuroCents, type DisplayRange } from './display';
export {
  DRIFT,
  SPREAD,
  confidenceOfSpread,
  effectivePrice,
  freshnessOf,
  groupPointsByProduct,
  isStale,
  median,
  spreadFor,
  type EffectivePrice,
  type Freshness,
} from './effective';
export { coverLine, type Cover, type CoverCandidate, type PackPick } from './cover';
export {
  clearlyLower,
  commonTotals,
  compareBasket,
  suggestSplit,
  type BasketComparison,
  type CompareInput,
  type CompareStore,
  type Entry as CompareEntry,
  type Money3,
  type Split,
  type StoreComparison,
  type Verdict,
} from './compare';
export { estimateStore, type StoreEstimateInput } from './estimate';
export { CONFIDENCE_LEVELS, PRICE_SOURCES } from './types';
export type {
  ConfidenceLevel,
  EstimateLine,
  PricedLine,
  PricePer,
  PricePoint,
  PriceSource,
  Store,
  StoreEstimate,
  StoreProduct,
  UnitPrice,
} from './types';
export {
  compareUnitPrice,
  loosePackSize,
  perOf,
  unitPrice,
  type UnitPriceInput,
} from './unit-price';
export {
  SOURCE_CAPS,
  priceJump,
  validatePricePoint,
  type PriceIssueCode,
  type ValidPricePoint,
  type ValidateOptions,
} from './validate';
export { STALE_LIMIT, recheckCandidates, recheckDue } from './recheck';
export type {
  RecheckCandidate,
  RecheckInput,
  RecheckKind,
  RecheckPack,
  RecheckResult,
  RecheckStore,
} from './recheck';
export { referenceUnitPrice, type ReferenceInput } from './reference';
export { shoppingSettingsOf } from './settings';
export {
  PRICES_BRIEF_BYTES,
  PRICE_RECORD_SHAPE,
  STORE_NAME_MAX,
  basketWeek,
  estimateDigest,
  packText,
  parsePackText,
  parseRecordItem,
  recordDigest,
  staleDigest,
  staleEmptyWhy,
  unknownStoreDigest,
  type EstimateDigestInput,
  type PackText,
  type RecordDigestInput,
  type RecordFailure,
  type RecordIssueCode,
  type RecordItem,
  type RecordOrigin,
  type StaleDigestInput,
  type StaleEmptyWhy,
} from './mcp';
