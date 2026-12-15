import type { Browser, BrowserContext, Page } from '@playwright/test';
import { ptPT } from '../../src/i18n/pt-PT.ts';
import { expect } from '../fixtures.ts';

// Shared by the acceptance scenarios (spec 066): synthetic content only.

/** A unique suffix, so a retry on the same server never meets the leftovers of a failed attempt. */
export const unique = (): string => Math.random().toString(36).slice(2, 8);

/** One complete synthetic plan in the `plan_rules` `save_draft` format (no notes). */
export const PLAN_DRAFT = {
  groups: [
    {
      id: 'cereais',
      name: 'Cereais',
      equivalents: [
        {
          food: 'Arroz cozido',
          grams: 110,
          measure: '4 colheres de sopa',
        },
        {
          food: 'Pão de mistura',
          grams: 50,
        },
      ],
    },
    {
      id: 'fruta',
      name: 'Fruta',
      equivalents: [
        {
          food: 'Maçã',
          grams: 150,
          measure: '1 média',
        },
      ],
    },
    {
      id: 'proteina',
      name: 'Proteína',
      equivalents: [
        {
          food: 'Peixe',
          grams: 120,
        },
      ],
    },
  ],
  slots: [
    {
      kind: 'breakfast',
      dayTypes: ['rest', 'training'],
      exchanges: [
        {
          groupId: 'cereais',
          portions: 1.5,
        },
      ],
    },
    {
      kind: 'lunch',
      dayTypes: ['rest', 'training'],
      exchanges: [
        {
          groupId: 'cereais',
          portions: 2,
        },
        {
          groupId: 'proteina',
          portions: 1,
        },
      ],
      targets: {
        kcal: {
          min: 550,
          max: 650,
          estimated: true,
        },
      },
    },
    {
      kind: 'postWorkout',
      dayTypes: ['training'],
      exchanges: [
        {
          groupId: 'fruta',
          portions: 1,
        },
      ],
    },
    {
      kind: 'dinner',
      dayTypes: ['rest', 'training'],
      exchanges: [
        {
          groupId: 'proteina',
          portions: 1,
        },
      ],
    },
  ],
  daily: {
    rest: {
      kcal: {
        min: 1900,
        max: 2100,
      },
      proteinG: {
        min: 120,
        max: 140,
      },
      carbsG: {
        min: 220,
        max: 260,
      },
      fatG: {
        min: 60,
        max: 70,
      },
    },
    training: {
      kcal: {
        min: 2300,
        max: 2500,
        estimated: true,
      },
    },
  },
  rules: [
    {
      kind: 'count',
      id: 'peixe-semana',
      subject: {
        type: 'group',
        id: 'proteina',
      },
      per: 'week',
      min: 3,
      text: 'Peixe pelo menos 3 vezes por semana',
    },
    {
      kind: 'note',
      id: 'sem-fritos',
      text: 'Evitar fritos',
    },
  ],
  tolerance: {
    pct: 0.1,
  },
};

interface Args {
  browser: Browser;
  baseURL: string | undefined;
  extraHTTPHeaders: Record<string, string> | undefined;
  storageState: string;
  /** The project's phone size, so sticky bars never cover content. */
  viewport?: { width: number; height: number };
}

/** A signed-in browser context of one synthetic person (with the harness's per-test client IP). */
export function personContext(a: Args): Promise<BrowserContext> {
  return a.browser.newContext({
    storageState: a.storageState,
    ...(a.baseURL ? { baseURL: a.baseURL } : {}),
    ...(a.extraHTTPHeaders ? { extraHTTPHeaders: a.extraHTTPHeaders } : {}),
    ...(a.viewport ? { viewport: a.viewport } : {}),
  });
}

/** A synthetic household recipe in the API's content format. */
export function recipeContent(name: string, tags: string[] = ['rice'], totalMinutes = 30) {
  return {
    v: 1,
    name,
    servings: 2,
    meals: ['lunch', 'dinner'],
    totalMinutes,
    activeMinutes: Math.min(15, totalMinutes),
    effort: 'easy',
    equipment: [],
    protein: 'none',
    tags,
    ingredients: [{ key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' }],
    steps: ['Passo sintético.'],
  };
}

/** Next Lisbon Monday as YYYY-MM-DD (the week the scenarios plan). */
export function nextMonday(): string {
  const lisbon = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(new Date());
  const d = new Date(`${lisbon}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() + 7 - dow);
  return d.toISOString().slice(0, 10);
}

/** `start` plus `n` days, as YYYY-MM-DD. */
export function addDays(start: string, n: number): string {
  return new Date(Date.parse(`${start}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** Opens next week in Semana and generates (or regenerates) it: the zero-token app action. */
export async function generateNextWeek(page: Page): Promise<void> {
  const w = ptPT.screens.week;
  await page.goto('/semana');
  await page.getByRole('button', { name: w.nextWeek }).click();
  await expect(page.getByRole('button', { name: w.nextWeek })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const generate = page.getByRole('button', { name: w.generate });
  const approve = page.getByRole('button', { name: w.approve });
  await expect(
    generate.or(approve).or(page.getByRole('button', { name: w.undoApprove })),
  ).toBeVisible();
  if (await generate.isVisible()) {
    await generate.click();
  } else {
    await page.getByRole('button', { name: w.regenerate }).click();
    await page
      .getByRole('alertdialog')
      .getByRole('button', { name: w.regenerate, exact: true })
      .click();
  }
  await expect(page.getByText(w.proposal, { exact: true })).toBeVisible();
}
