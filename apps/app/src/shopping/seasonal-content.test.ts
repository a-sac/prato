import { describe, expect, it } from 'vitest';
import { validateSeasonalCalendar } from '@prato/domain';
import type { CatalogEntry, GroceryContent } from '@prato/domain';
import allergens from '../../../../content/foods/allergens.json';
import catalog from '../../../../content/foods/catalog.json';
import grocery from '../../../../content/foods/grocery.json';
import calendar from '../../../../content/seasonal/calendar.json';

describe('content/seasonal/calendar.json', () => {
  it('passes the validator against the committed catalog, grocery and allergens', () => {
    const r = validateSeasonalCalendar(
      calendar,
      catalog as unknown as readonly CatalogEntry[],
      grocery as unknown as GroceryContent,
      allergens,
    );
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
  });
});
