import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { useEffect, useId, useState } from 'react';
import { meKey } from '@/auth/session';
import { DelayedLoadingState, EmptyState, ErrorState } from '@/components/states';
import { t } from '@/i18n';
import { RecipesLoadError } from '@/recipes/api';
import type { RecipeSummary } from '@/recipes/api';
import { filterRecipes, formatMinutes, labelEffort } from '@/recipes/format';
import { recipeListQuery } from '@/recipes/query';
import { Screen } from '@/shell/Screen';

function meta(r: RecipeSummary): string {
  return t(r.hasBimby ? 'screens.recipes.metaBimby' : 'screens.recipes.meta', {
    time: formatMinutes(r.totalMinutes),
    effort: labelEffort(r.effort),
  });
}

const ideasLinkClass =
  'flex min-h-11 w-full items-center justify-center rounded-input border border-line bg-surface px-4 font-semibold text-ink';

const addLinkClass =
  'flex min-h-11 w-full items-center justify-center rounded-input bg-primary px-4 font-semibold text-on-primary';

/**
 * Receitas da casa (spec 026b AC2–AC4): the household's recipes, searchable by name. Household
 * data, shared by design: only `GET /api/recipes` is read and no person data is shown.
 */
export function Receitas() {
  const { recipes } = useRouter().options.context;
  const queryClient = useQueryClient();
  const query = useQuery(recipeListQuery(recipes));
  const [search, setSearch] = useState('');
  const searchId = useId();

  const status = query.error instanceof RecipesLoadError ? query.error.status : 0;
  useEffect(() => {
    if (status === 401) void queryClient.invalidateQueries({ queryKey: meKey });
  }, [status, queryClient]);

  if (query.isError && !query.data) {
    return (
      <ErrorState
        onRetry={() => {
          void query.refetch();
        }}
      />
    );
  }

  const items = query.data;
  const shown = items ? filterRecipes(items, search) : [];
  const filtering = search.trim() !== '';
  const n = shown.length;
  const countKey = filtering
    ? n === 1
      ? 'screens.recipes.found.one'
      : 'screens.recipes.found.other'
    : n === 1
      ? 'screens.recipes.count.one'
      : 'screens.recipes.count.other';

  return (
    <Screen title={t('screens.recipes.title')}>
      {!items ? (
        <DelayedLoadingState />
      ) : items.length === 0 ? (
        <EmptyState
          title={t('screens.recipes.emptyTitle')}
          body={t('screens.recipes.emptyBody')}
          action={
            <div className="flex w-full flex-col gap-2">
              <Link to="/receitas/nova" className={addLinkClass}>
                {t('screens.recipes.add')}
              </Link>
              <Link to="/receitas/ideias" className={ideasLinkClass}>
                {t('screens.recipes.bank.emptyAction')}
              </Link>
            </div>
          }
        />
      ) : (
        <div className="mt-4 flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <label htmlFor={searchId} className="font-semibold">
              {t('screens.recipes.search')}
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
          <p role="status" className="text-sm text-ink-muted">
            {n === 0 ? t('screens.recipes.noMatch') : t(countKey, { n })}
          </p>
          <ul aria-label={t('screens.recipes.listLabel')} className="flex flex-col gap-2">
            {shown.map((r) => (
              <li key={r.id}>
                <Link
                  to="/receitas/$id"
                  params={{ id: r.id }}
                  className="flex min-h-11 flex-col justify-center rounded-input border border-line bg-surface px-3 py-2"
                >
                  <span className="font-semibold [overflow-wrap:anywhere]">{r.name}</span>
                  <span className="text-sm text-ink-muted">{meta(r)}</span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="mt-2 flex flex-col gap-2">
            <Link to="/receitas/nova" className={addLinkClass}>
              {t('screens.recipes.add')}
            </Link>
            <Link to="/receitas/ideias" className={ideasLinkClass}>
              {t('screens.recipes.bank.link')}
            </Link>
          </div>
        </div>
      )}
    </Screen>
  );
}
