import { NUTRIENT_KEYS, type FoodSourceId, type NutrientKey } from '@prato/domain';

export interface SourceConfig {
  readonly source: FoodSourceId;
  readonly url: string;
  /** sha256 of the raw file. `fetch` and `import` fail closed on a mismatch. */
  readonly sha256: string;
  readonly fileName: string;
  readonly sheet: string;
  /** 1-based row holding the headers. */
  readonly headerRow: number;
  readonly version: string;
  readonly licence: string;
  readonly attribution: string;
  /** Output path, relative to the repository root. */
  readonly out: string;
  readonly codeHeader: string;
  readonly nameHeader: string;
  readonly columns: Readonly<Record<NutrientKey, string>>;
  /** Rows whose `header` cell equals `value` state their values per 100 ml. */
  readonly perMl?: { readonly header: string; readonly value: string };
}

const columns = (headers: readonly string[]): Record<NutrientKey, string> =>
  Object.fromEntries(NUTRIENT_KEYS.map((k, i) => [k, headers[i] ?? ''])) as Record<
    NutrientKey,
    string
  >;

export const SOURCES = {
  ciqual: {
    source: 'ciqual',
    url: 'https://entrepot.recherche.data.gouv.fr/api/access/datafile/666260',
    sha256: '5555c572fa3735991298d832d0427788fa69a11b4fd20a5d580d58942369fbb0',
    fileName: 'ciqual-2025.xlsx',
    sheet: 'composition nutritionnelle',
    headerRow: 1,
    version: '2025-11-03',
    licence: 'Etalab 2.0',
    attribution:
      'Table Ciqual 2025, ANSES, https://doi.org/10.57745/RDMHWY, updated 2025-11-03, Etalab 2.0 licence',
    out: 'content/foods/sources/ciqual-2025.json',
    codeHeader: 'alim_code',
    nameHeader: 'alim_nom_fr',
    // Same order as NUTRIENT_KEYS.
    columns: columns([
      'Energie, N x facteur Jones, avec fibres (kcal/100 g)',
      'Protéines, N x facteur de Jones (g/100 g)',
      'Glucides (g/100 g)',
      'Lipides (g/100 g)',
      'Fibres alimentaires (g/100 g)',
      'Sucres (g/100 g)',
      'AG saturés (g/100 g)',
      'Sel chlorure de sodium (g/100 g)',
      'Sodium (mg/100 g)',
      'Eau (g/100 g)',
      'Alcool (éthanol) (g/100 g)',
    ]),
  },
  'insa-tca': {
    source: 'insa-tca',
    url: 'https://portfir.insa.min-saude.pt/wp-content/uploads/2025/11/insa_tca.xlsx',
    sha256: '155d233b6e16e21848d766bb9a13c1965b8c990b6cd8e69e3f39f4df75c066ca',
    fileName: 'insa-tca-7.1-2026.xlsx',
    sheet: 'INSA - BDCA_v 7.1 - 2026',
    headerRow: 2,
    version: '7.1-2026',
    licence: 'INSA terms of use (attribution required; no redistribution)',
    attribution:
      'Fonte: Base de Dados da Composição de Alimentos. Instituto Nacional de Saúde Doutor Ricardo Jorge, I. P.- INSA. v 7.1 - 2026',
    out: '.cache/foods/insa-tca-7.1-2026.json',
    codeHeader: 'Cod',
    nameHeader: 'Nome do alimento',
    columns: columns([
      'Energia [kcal]',
      'Proteínas [g]',
      'Hidratos de carbono [g]',
      'Lípidos [g]',
      'Fibra [g]',
      'Açúcares [g]',
      'Ácidos gordos saturados [g]',
      'Sal [g]',
      'Sódio [mg]',
      'Água [g]',
      'Álcool [g]',
    ]),
    perMl: { header: 'Nível 1', value: 'Bebidas alcoólicas' },
  },
} as const satisfies Record<'ciqual' | 'insa-tca', SourceConfig>;

export type ImportSource = keyof typeof SOURCES;
export const isImportSource = (s: string): s is ImportSource => s in SOURCES;
