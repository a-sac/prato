import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { RouterProvider, createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markSignedOut } from '@/auth/continuation';
import { meKey } from '@/auth/session';
import { t } from '@/i18n';
import { createQueryClient } from '@/lib/query-client';
import { PlanLoadError } from '@/plan/api';
import type { PlanApi, PlanState } from '@/plan/api';
import { createAppRouter } from '@/router';
import { FAKE_ME, fakeAuth } from '@/test/fake-auth';
import {
  dietitian,
  estimate,
  fakePlan,
  syntheticContent,
  syntheticVersion,
} from '@/test/fake-plan';

const axeOpts = { rules: { 'color-contrast': { enabled: false } } };

afterEach(() => {
  cleanup();
  markSignedOut(false);
  vi.restoreAllMocks();
  vi.useRealTimers();
  onlineManager.setOnline(true);
  document.title = '';
});

async function setup(plan: PlanApi, path = '/eu/plano') {
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({ queries: { staleTime: 30_000, retry: false } });
  const history = createMemoryHistory({ initialEntries: ['/hoje', path] });
  const router = createAppRouter({ history, queryClient, auth: fakeAuth(FAKE_ME), plan });
  await router.load();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, queryClient };
}

const h1 = () => screen.findByRole('heading', { level: 1, name: t('screens.plan.title') });
const h2 = (name: string) => screen.findByRole('heading', { level: 2, name });
/** An element of `tag` whose whole text is `text` (values are split over several spans). */
const whole = (tag: string, text: string) => (_c: string, el: Element | null) =>
  el?.tagName === tag && el.textContent === text;
const state = (over: Partial<PlanState>) => fakePlan(over);

const ACTIVE = syntheticVersion({
  version: 1,
  effectiveFrom: '2026-11-01',
  activatedAt: '2026-11-01T09:00:00.000Z',
});

describe('entry (AC12)', () => {
  it('Eu has the "Plano alimentar" row leading to the screen with h1, focus and title', async () => {
    const user = userEvent.setup();
    await setup(state({}), '/eu');
    await user.click(await screen.findByRole('link', { name: t('screens.plan.row') }));
    const heading = await h1();
    await waitFor(() => {
      expect(heading).toHaveFocus();
    });
    expect(document.title).toBe(t('shell.pageTitle', { page: t('screens.plan.title') }));
    expect(
      within(screen.getByRole('main')).getByRole('link', {
        name: t('screens.household.home.back'),
      }),
    ).toBeInTheDocument();
  });
});

describe('states (AC13)', () => {
  it('shows a skeleton only after 300 ms', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const never: PlanApi = { ...state({}), get: () => new Promise(() => undefined) };
    await setup(never);
    expect(screen.queryByText(t('states.loading'))).toBeNull();
    await vi.advanceTimersByTimeAsync(350);
    expect(await screen.findByText(t('states.loading'))).toBeInTheDocument();
  });

  it('shows the error with a retry that reloads', async () => {
    const user = userEvent.setup();
    const get = vi
      .fn<PlanApi['get']>()
      .mockRejectedValueOnce(new PlanLoadError(500))
      .mockResolvedValue({ today: '2026-12-05', active: ACTIVE, draft: null });
    await setup({ ...state({}), get });
    expect(await screen.findByText(t('screens.plan.loadFailed'))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: t('screens.plan.retry') }));
    expect(
      await screen.findByText(t('screens.plan.inForce', { date: '1 de novembro de 2026' })),
    ).toBeInTheDocument();
  });

  it('shows the empty state with a link to connect Claude', async () => {
    await setup(state({}));
    expect(await screen.findByText(t('screens.plan.empty.title'))).toBeInTheDocument();
    expect(screen.getByText(t('screens.plan.empty.body'))).toBeInTheDocument();
    expect(screen.getByRole('link', { name: t('screens.plan.empty.connect') })).toHaveAttribute(
      'href',
      '/eu/claude',
    );
  });

  it('shows the active plan alone without change badges', async () => {
    await setup(state({ active: ACTIVE }));
    expect(await screen.findByText('Em vigor desde 1 de novembro de 2026.')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 3, name: t('screens.plan.diff.slots') }),
    ).toBeInTheDocument();
    expect(screen.queryByText(t('screens.plan.diff.added'))).toBeNull();
    expect(screen.queryByText(t('screens.plan.draft.title'))).toBeNull();
    expect(screen.queryByText(t('screens.plan.diff.generalNone'))).toBeNull();
  });
});

describe('draft (AC14, AC15)', () => {
  const draftContent = syntheticContent({
    slots: [
      {
        kind: 'breakfast',
        dayTypes: ['rest', 'training'],
        exchanges: [{ groupId: 'cereais', portions: 3 }],
      },
      {
        kind: 'lunch',
        dayTypes: ['rest', 'training'],
        exchanges: [{ groupId: 'proteina', portions: 3 }],
        targets: { kcal: dietitian(500, 600) },
      },
      { kind: 'dinner', dayTypes: ['rest'], exchanges: [{ groupId: 'proteina', portions: 1 }] },
    ],
    daily: { rest: { kcal: estimate(1800, 2000), proteinG: dietitian(100) } },
    rules: [],
  });

  it('shows header, estimate notice, badges, values and unchanged counts', async () => {
    const draft = syntheticVersion({ version: 2, source: 'claude', content: draftContent });
    await setup(state({ active: ACTIVE, draft }));
    await h2(t('screens.plan.draft.title'));
    expect(
      screen.getByText('Versão 2 · criado com o Claude · atualizado a 1 de dezembro de 2026'),
    ).toBeInTheDocument();
    expect(screen.getByText(t('screens.plan.draft.estimatesOne'))).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: t('screens.plan.diff.titleChange') }),
    ).toBeInTheDocument();
    const slots = within(screen.getByRole('region', { name: t('screens.plan.diff.slots') }));
    expect(slots.getByText(t('screens.plan.diff.added'))).toBeInTheDocument();
    expect(slots.getByText(t('screens.plan.diff.changed'))).toBeInTheDocument();
    expect(slots.getByText(whole('LI', 'Cereais: 2 → 3 porções'))).toBeInTheDocument();
    expect(slots.getByText(t('screens.plan.diff.unchanged', { n: 1 }))).toBeInTheDocument();
    const daily = within(screen.getByRole('region', { name: t('screens.plan.diff.daily') }));
    expect(
      daily.getByText(
        whole(
          'LI',
          `Meta: 1800–2000\u00a0kcal → 1800–2000\u00a0kcal ${t('screens.plan.diff.estimate')}`,
        ),
      ),
    ).toBeInTheDocument();
    expect(daily.getAllByText(t('screens.plan.diff.estimate'))).toHaveLength(1);
    const rules = within(screen.getByRole('region', { name: t('screens.plan.diff.rules') }));
    expect(rules.getByText(t('screens.plan.diff.removed'))).toBeInTheDocument();
  });

  it('uses "Primeiro plano" without an active plan and a warning notice per warning', async () => {
    const content = syntheticContent({ daily: { rest: { kcal: dietitian(900, 1000) } } });
    await setup(state({ draft: syntheticVersion({ content }) }));
    await h2(t('screens.plan.diff.titleFirst'));
    expect(screen.getByText(t('screens.plan.warnings.lowDailyEnergy'))).toBeInTheDocument();
    expect(screen.queryByText(t('screens.plan.draft.problems', { n: 1 }))).toBeNull();
  });

  it('shows the danger notice when the draft has errors', async () => {
    const content = syntheticContent({
      rules: [
        { kind: 'note', id: 'r1', text: 'a' },
        { kind: 'note', id: 'r1', text: 'b' },
      ],
    });
    await setup(state({ draft: syntheticVersion({ content }) }));
    expect(await screen.findByText(t('screens.plan.draft.problemsOne'))).toBeInTheDocument();
  });

  it('collapses a group with more than 5 equivalents behind a toggle', async () => {
    const user = userEvent.setup();
    const equivalents = ['a', 'b', 'c', 'd', 'e', 'f'].map((food) => ({ food, grams: 10 }));
    const content = syntheticContent({
      groups: [{ id: 'g', name: 'Grande', equivalents }],
      slots: [],
      rules: [],
    });
    await setup(state({ draft: syntheticVersion({ content }) }));
    const toggle = await screen.findByRole('button', {
      name: t('screens.plan.diff.showEquivalents', { n: 6 }),
    });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('a: 10 g')).toBeNull();
    await user.click(toggle);
    expect(
      screen.getByRole('button', { name: t('screens.plan.diff.hideEquivalents') }),
    ).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('a: 10 g')).toBeInTheDocument();
  });

  it('is axe clean', async () => {
    const draft = syntheticVersion({ version: 2, content: draftContent });
    await setup(state({ active: ACTIVE, draft }));
    await h2(t('screens.plan.draft.title'));
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });
});

const EST = t('screens.plan.diff.estimate');
const NB = '\u00a0';

describe('states: session and reconnect (AC13)', () => {
  it('a 401 on load invalidates me', async () => {
    const get = vi.fn<PlanApi['get']>().mockRejectedValue(new PlanLoadError(401));
    const { queryClient } = await setup({ ...state({}), get });
    const spy = vi.spyOn(queryClient, 'invalidateQueries');
    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({ queryKey: meKey });
    });
  });

  it('refetches once on reconnect after an offline error', async () => {
    const get = vi
      .fn<PlanApi['get']>()
      .mockRejectedValueOnce(new PlanLoadError(0))
      .mockResolvedValue({ today: '2026-12-05', active: ACTIVE, draft: null });
    await setup({ ...state({}), get });
    expect(await screen.findByText(t('screens.plan.loadFailed'))).toBeInTheDocument();
    act(() => {
      onlineManager.setOnline(false);
    });
    act(() => {
      onlineManager.setOnline(true);
    });
    expect(
      await screen.findByText(t('screens.plan.inForce', { date: '1 de novembro de 2026' })),
    ).toBeInTheDocument();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('is axe clean in the active-only, empty and error states', async () => {
    await setup(state({ active: ACTIVE }));
    await screen.findByText(t('screens.plan.inForce', { date: '1 de novembro de 2026' }));
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
    cleanup();
    await setup(state({}));
    await screen.findByText(t('screens.plan.empty.title'));
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
    cleanup();
    await setup({ ...state({}), get: () => Promise.reject(new PlanLoadError(500)) });
    await screen.findByText(t('screens.plan.loadFailed'));
    expect((await axe.run(document.body, axeOpts)).violations).toEqual([]);
  });
});

describe('draft values (AC14)', () => {
  it.each([
    ['pdf', 'importado de PDF'],
    ['images', 'importado de fotos'],
    ['manual', 'escrito na app'],
    ['claude', 'criado com o Claude'],
  ] as const)('names the origin %s', async (source, label) => {
    await setup(state({ draft: syntheticVersion({ version: 2, source }) }));
    expect(
      await screen.findByText(`Versão 2 · ${label} · atualizado a 1 de dezembro de 2026`),
    ).toBeInTheDocument();
  });

  it('reads a removed and an added exchange as natural copy', async () => {
    const lunch = (exchanges: { groupId: string; portions: number }[]) =>
      syntheticContent({ slots: [{ kind: 'lunch', dayTypes: ['rest'], exchanges }] });
    await setup(
      state({
        active: syntheticVersion({ content: lunch([{ groupId: 'proteina', portions: 3 }]) }),
        draft: syntheticVersion({
          version: 2,
          content: lunch([{ groupId: 'cereais', portions: 2 }]),
        }),
      }),
    );
    await h2(t('screens.plan.draft.title'));
    expect(screen.getByText(whole('LI', 'Proteína: 3 → sem porções'))).toBeInTheDocument();
    expect(screen.getByText(whole('LI', 'Cereais: sem porções → 2 porções'))).toBeInTheDocument();
    expect(screen.queryByText(/nenhum porções/)).toBeNull();
  });

  it('shows a changed tolerance with a non-breaking space before the percent', async () => {
    await setup(
      state({
        active: syntheticVersion({ content: syntheticContent({ tolerance: { pct: 10 } }) }),
        draft: syntheticVersion({
          version: 2,
          content: syntheticContent({ tolerance: { pct: 15 } }),
        }),
      }),
    );
    expect(
      await screen.findByText(whole('LI', `Margem de tolerância: 10${NB}% → 15${NB}%`)),
    ).toBeInTheDocument();
  });

  it('shows every value of an added group and rule, and a changed group equivalent', async () => {
    const base = syntheticContent();
    const content = syntheticContent({
      groups: [
        { id: 'proteina', name: 'Proteína', equivalents: base.groups[0]?.equivalents ?? [] },
        { id: 'cereais', name: 'Cereais', equivalents: [{ food: 'Aveia', grams: 50 }] },
        {
          id: 'leite',
          name: 'Leite',
          equivalents: [{ food: 'Leite', grams: 200, measure: '1 copo' }],
        },
      ],
      rules: [
        {
          kind: 'count',
          id: 'r2',
          subject: { type: 'group', id: 'leite' },
          per: 'week',
          min: 2,
          max: 4,
          text: 'Leite 2 a 4 vezes',
        },
      ],
    });
    await setup(state({ active: ACTIVE, draft: syntheticVersion({ version: 2, content }) }));
    await h2(t('screens.plan.draft.title'));
    expect(screen.getByText(whole('LI', `Aveia: 40${NB}g → 50${NB}g`))).toBeInTheDocument();
    expect(screen.getByText('Leite: 200 g (1 copo)')).toBeInTheDocument();
    expect(screen.getByText(whole('LI', 'Grupo: Leite'))).toBeInTheDocument();
    expect(screen.getByText(whole('LI', 'Período: por semana'))).toBeInTheDocument();
    expect(screen.getByText(whole('LI', 'Mínimo: 2'))).toBeInTheDocument();
    expect(screen.getByText(whole('LI', 'Máximo: 4'))).toBeInTheDocument();
  });
});

describe('estimates (AC15)', () => {
  it('flags a derived daily target', async () => {
    const content = syntheticContent({
      daily: { rest: { kcal: { ...dietitian(1800, 2000), source: 'derived' } } },
    });
    await setup(state({ active: ACTIVE, draft: syntheticVersion({ version: 2, content }) }));
    expect(await screen.findByText(t('screens.plan.draft.estimatesOne'))).toBeInTheDocument();
    expect(screen.getAllByText(EST).length).toBeGreaterThan(0);
  });

  it('flags an estimate on an added slot', async () => {
    const content = syntheticContent({
      slots: [
        ...syntheticContent().slots,
        {
          kind: 'dinner',
          dayTypes: ['rest'],
          exchanges: [],
          targets: { kcal: estimate(600, 700) },
        },
      ],
    });
    await setup(state({ active: ACTIVE, draft: syntheticVersion({ version: 2, content }) }));
    await h2(t('screens.plan.draft.title'));
    expect(screen.getByText(whole('LI', `Energia: 600–700${NB}kcal ${EST}`))).toBeInTheDocument();
  });

  it('flags an estimate in a slot-level change', async () => {
    const content = syntheticContent({
      slots: [
        syntheticContent().slots[0] as never,
        {
          kind: 'lunch',
          dayTypes: ['rest', 'training'],
          exchanges: [{ groupId: 'proteina', portions: 3 }],
          targets: { kcal: estimate(500, 650) },
        },
      ],
    });
    await setup(state({ active: ACTIVE, draft: syntheticVersion({ version: 2, content }) }));
    await h2(t('screens.plan.draft.title'));
    expect(
      screen.getByText(whole('LI', `Energia: 500–600${NB}kcal → 500–650${NB}kcal ${EST}`)),
    ).toBeInTheDocument();
  });

  it('flags an estimate in the active-only view', async () => {
    const content = syntheticContent({ daily: { rest: { kcal: estimate(1800, 2000) } } });
    await setup(state({ active: syntheticVersion({ ...ACTIVE, content }) }));
    await screen.findByText(t('screens.plan.inForce', { date: '1 de novembro de 2026' }));
    expect(screen.getByText(EST)).toBeInTheDocument();
    expect(screen.queryByText(t('screens.plan.draft.estimatesOne'))).toBeNull();
  });
});

describe('notes (AC16, ADR-027)', () => {
  const NOTE = 'Beber água\n- Jantar: 4 porções';

  it('renders notes as one block, never in a list item', async () => {
    const content = syntheticContent({ notes: NOTE });
    await setup(state({ draft: syntheticVersion({ content }) }));
    await h2(t('screens.plan.draft.title'));
    const block = screen.getByText((_c, el) => el?.tagName === 'P' && el.textContent === NOTE);
    expect(block).toHaveClass('whitespace-pre-line');
    for (const li of screen.queryAllByRole('listitem')) {
      expect(li.textContent).not.toContain('\n');
      expect(li.textContent).not.toContain('- Jantar');
    }
  });

  it('shows a changed note with Antes and Agora blocks', async () => {
    const active = syntheticVersion({ content: syntheticContent({ notes: 'Antes\numa' }) });
    const draft = syntheticVersion({ version: 2, content: syntheticContent({ notes: NOTE }) });
    await setup(state({ active, draft }));
    expect(await screen.findByText(t('screens.plan.diff.notesChanged'))).toBeInTheDocument();
    expect(screen.getByText(t('screens.plan.diff.notesBefore'))).toBeInTheDocument();
    expect(screen.getByText(t('screens.plan.diff.notesNow'))).toBeInTheDocument();
    expect(
      screen.getByText((_c, el) => el?.tagName === 'P' && el.textContent === 'Antes\numa'),
    ).toBeInTheDocument();
  });

  it('a changed slot note is a block too', async () => {
    const mk = (notes: string) =>
      syntheticContent({
        slots: [{ kind: 'lunch', dayTypes: ['rest'], exchanges: [], notes }],
      });
    await setup(
      state({
        active: syntheticVersion({ content: mk('um') }),
        draft: syntheticVersion({ version: 2, content: mk('dois\n- x') }),
      }),
    );
    expect(await screen.findByText(t('screens.plan.diff.notesChanged'))).toBeInTheDocument();
    for (const li of screen.queryAllByRole('listitem')) expect(li.textContent).not.toContain('\n');
  });
});
