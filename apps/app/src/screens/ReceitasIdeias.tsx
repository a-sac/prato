import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { useEffect, useId, useState } from 'react';
import { meKey } from '@/auth/session';
import { DelayedLoadingState, ErrorState } from '@/components/states';
import { t } from '@/i18n';
import { RecipesLoadError } from '@/recipes/api';
import type { BankSummary } from '@/recipes/bank-api';
import { filterRecipes, formatMinutes, labelEffort } from '@/recipes/format';
import { bankListQuery } from '@/recipes/query';
import { BackLink } from '@/shell/BackLink';
import { Screen } from '@/shell/Screen';

type MealFilter = 'all' | 'main' | 'breakfast' | 'snack';
const FILTERS: readonly MealFilter[] = ['all', 'main', 'breakfast', 'snack'];

function matchesMeal(r: BankSummary, f: MealFilter): boolean {
  switch (f) {
    case 'all':
      return true;
    case 'main':
      return r.meals.length > 0;
    case 'breakfast':
      return r.tags.includes('breakfast');
    case 'snack':
      return r.tags.includes('snack');
  }
}

function meta(r: BankSummary): string {
  return t(r.hasBimby ? 'screens.recipes.metaBimby' : 'screens.recipes.meta', {
    time: formatMinutes(r.totalMinutes),
    effort: labelEffort(r.effort),
  });
}

/**
 * Ideias de receitas (spec 027c): the read-only recipe bank, searchable by name and filterable by
 * meal. Reference content, identical for every household; only `addedId` is household data.
 */
export function ReceitasIdeias() {
  const { recipeBank } = useRouter().options.context;
  const queryClient = useQueryClient();
  const query = useQuery(bankListQuery(recipeBank));
  const [search, setSearch] = useState('');
  const [meal, setMeal] = useState<MealFilter>('all');
  const searchId = useId();
  const radioName = useId();

  const status = query.error instanceof RecipesLoadError ? query.error.status : 0;
  useEffect(() => {
    if (status === 401) void queryClient.invalidateQueries({ queryKey: meKey });
  }, [status, queryClient]);

  const back = <BackLink to="/receitas" label={t('screens.recipes.back')} />;

  if (query.isError && !query.data) {
    return (
      <>
        {back}
        <ErrorState
          onRetry={() => {
            void query.refetch();
          }}
        />
      </>
    );
  }

  const items = query.data;
  const shown = items
    ? filterRecipes(
        items.filter((r) => matchesMeal(r, meal)),
        search,
      )
    : [];
  const filtering = search.trim() !== '' || meal !== 'all';
  const n = shown.length;
  const countKey = filtering
    ? n === 1
      ? 'screens.recipes.bank.found.one'
      : 'screens.recipes.bank.found.other'
    : n === 1
      ? 'screens.recipes.bank.count.one'
      : 'screens.recipes.bank.count.other';

  return (
    <>
      {back}
      <Screen title={t('screens.recipes.bank.title')}>
        {!items ? (
          <DelayedLoadingState />
        ) : (
          <div className="mt-4 flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={searchId} className="font-semibold">
                {t('screens.recipes.bank.search')}
              </label>
              <input
                id={searchId}
                type="search"
                enterKeyHint="search"
                autoComplete="off"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                }}
                className="min-h-11 w-full rounded-input border border-field-border bg-surface px-3 text-base text-ink"
              />
            </div>
            <fieldset className="flex min-w-0 flex-col gap-1">
              <legend className="mb-1.5 font-semibold">
                {t('screens.recipes.bank.mealLegend')}
              </legend>
              {FILTERS.map((f) => {
                const id = `${radioName}-${f}`;
                return (
                  <label
                    key={f}
                    htmlFor={id}
                    className="flex min-h-11 cursor-pointer items-center gap-3"
                  >
                    <input
                      id={id}
                      type="radio"
                      name={radioName}
                      value={f}
                      checked={meal === f}
                      onChange={() => {
                        setMeal(f);
                      }}
                      className="size-6 shrink-0 accent-primary"
                    />
                    <span>{t(`screens.recipes.bank.meal.${f}`)}</span>
                  </label>
                );
              })}
            </fieldset>
            <p role="status" className="text-sm text-ink-muted">
              {n === 0 ? t('screens.recipes.bank.noMatch') : t(countKey, { n })}
            </p>
            <ul aria-label={t('screens.recipes.bank.listLabel')} className="flex flex-col gap-2">
              {shown.map((r) => (
                <li key={r.id}>
                  <Link
                    to="/receitas/ideias/$bankId"
                    params={{ bankId: r.id }}
                    className="flex min-h-11 flex-col justify-center rounded-input border border-line bg-surface px-3 py-2"
                  >
                    <span className="font-semibold [overflow-wrap:anywhere]">{r.name}</span>
                    <span className="text-sm text-ink-muted">{meta(r)}</span>
                    {r.addedId ? (
                      <span className="text-sm text-ink-muted">
                        {t('screens.recipes.bank.inHouse')}
                      </span>
                    ) : null}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Screen>
    </>
  );
}
