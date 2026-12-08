import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useRouter } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { meKey } from '@/auth/session';
import { Notice } from '@/components/notice';
import { DelayedLoadingState, ErrorState } from '@/components/states';
import { t } from '@/i18n';
import { RecipesLoadError } from '@/recipes/api';
import type { RecipeDetail } from '@/recipes/api';
import { RecipeForm } from '@/recipes/RecipeForm';
import { recipeQuery } from '@/recipes/query';
import { BackLink } from '@/shell/BackLink';
import { Screen } from '@/shell/Screen';

const listLink = (
  <Link
    to="/receitas"
    className="inline-flex min-h-11 items-center font-semibold text-primary underline"
  >
    {t('screens.recipes.notFound.link')}
  </Link>
);

/**
 * Editar receita (spec 026e): 026c's form over `PUT /api/recipes/:id`. The first loaded recipe is
 * pinned as the form's snapshot, so background refetches never rebuild the form or change the
 * `rev` it sends; only an explicit reload does.
 */
export function ReceitaEditar() {
  const { id } = useParams({ from: '/_app/receitas/$id/editar' });
  const { recipes } = useRouter().options.context;
  const queryClient = useQueryClient();
  const query = useQuery(recipeQuery(recipes, id));

  // `undefined` = nothing pinned yet; `null` = the recipe is gone.
  const [snap, setSnap] = useState<RecipeDetail | null | undefined>(undefined);
  const [generation, setGeneration] = useState(0);
  const [reloaded, setReloaded] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  if (snap === undefined && query.data !== undefined) setSnap(query.data);
  const shown = snap === undefined ? query.data : snap;

  const errStatus = query.error instanceof RecipesLoadError ? query.error.status : 0;
  useEffect(() => {
    if (errStatus === 401) void queryClient.invalidateQueries({ queryKey: meKey });
  }, [errStatus, queryClient]);

  async function reload(): Promise<'ok' | 'failed'> {
    try {
      const fresh = await queryClient.query({
        ...recipeQuery(recipes, id),
        staleTime: 0,
        retry: false,
      });
      setSnap(fresh);
      setGeneration((g) => g + 1);
      setReloaded(true);
      setStatus(t('screens.recipes.editor.reloaded'));
      return 'ok';
    } catch {
      return 'failed';
    }
  }

  const back = (
    <BackLink to="/receitas/$id" params={{ id }} label={t('screens.recipes.editor.back')} />
  );
  const title = t('screens.recipes.editor.editTitle');

  if (query.isError && shown === undefined) {
    return (
      <>
        {back}
        <Screen title={title}>
          <ErrorState
            onRetry={() => {
              void query.refetch();
            }}
          />
        </Screen>
      </>
    );
  }

  if (shown === null) {
    return (
      <>
        {back}
        <Screen title={t('screens.recipes.notFound.title')}>
          <div className="mt-4 flex flex-col items-start gap-3">
            <p>{t('screens.recipes.notFound.body')}</p>
            {listLink}
          </div>
        </Screen>
      </>
    );
  }

  return (
    <>
      {back}
      <Screen title={title}>
        {shown === undefined ? (
          <DelayedLoadingState />
        ) : shown.archived ? (
          <div className="mt-4 flex flex-col items-start gap-3">
            <Notice tone="info">{t('screens.recipes.archived')}</Notice>
            {listLink}
          </div>
        ) : (
          <RecipeForm
            key={`${shown.id}:${String(shown.rev)}:${String(generation)}`}
            edit={{
              recipe: shown,
              onReload: reload,
              onRestored: () => {
                setStatus(t('screens.recipes.editor.restoredSave'));
              },
              focusName: reloaded,
            }}
          />
        )}
      </Screen>
      <Notice tone="success">{status}</Notice>
    </>
  );
}
