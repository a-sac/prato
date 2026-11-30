import { readSheet, SheetNotFoundError } from 'read-excel-file/node';
import type { Cell, Grid } from './cells.ts';

/** The only importer of `read-excel-file`. Returns `null` when the sheet does not exist. */
export async function readGrid(input: string | Uint8Array, sheet: string): Promise<Grid | null> {
  try {
    const data = await readSheet(typeof input === 'string' ? input : Buffer.from(input), sheet);
    return data.map((row) => row.map((c): Cell => c));
  } catch (e) {
    if (e instanceof SheetNotFoundError) return null;
    throw e;
  }
}
