import { PRICE_BOUNDS } from '../prices/bounds';

export const RECEIPT_BOUNDS = {
  /** Lines kept from a PDF or an OCR read. */
  maxLines: 400,
  maxLineChars: 200,
  /** Items per receipt: one `recordPrices` call. */
  maxItems: PRICE_BOUNDS.pointsPerCallMax,
  qty: { min: 1, max: 99 },
  /** OCR confidence (0-100) under which a line is flagged. */
  lowConf: 70,
  /** Lines kept as the header (store guess); never sent anywhere. */
  headerLines: 8,
  /** A receipt older than this is not accepted as a date. */
  maxAgeDays: PRICE_BOUNDS.maxRecordAgeDays,
  /** `qty x unit` may differ from the line total by this much. */
  checkToleranceCents: 1,
  maxNameChars: 80,
  /** Text items read from a PDF page set. */
  maxTextItems: 20_000,
} as const;
