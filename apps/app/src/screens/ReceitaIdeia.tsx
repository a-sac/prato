import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useRouter } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import { meKey } from '@/auth/session';
import { Button } from '@/components/form';
import { Notice } from '@/components/notice';
import { DelayedLoadingState, ErrorState } from '@/components/states';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { useOnline } from '@/lib/use-online';
import { RecipesLoadError } from '@/recipes/api';
import type { BankAddResult } from '@/recipes/bank-api';
import { RecipeBody } from '@/recipes/RecipeBody';
import { bankQuery, recipesKey } from '@/recipes/query';
import { BackLink } from '@/shell/BackLink';
import { Screen } from '@/shell/Screen';

const linkClass =
  'inline-flex min-h-11 items-center justify-center self-start rounded-input px-4 font-semibold';

/** Neutral copy for a failed add; server text is never rendered. */
function failureKey(res: Extract<BankAddResult, { ok: false }>): MessageKey {
  const e = res.error;
  if (e === 'network') return 'screens.recipes.bank.errors.generic';
  switch (e.code) {
    case 'RECIPE_ALREADY_ADDED':
      return 'screens.recipes.bank.errors.alreadyAdded';
    case 'RECIPE_NAME_TAKEN':
      return 'screens.recipes.bank.errors.nameTaken';
    case 'RECIPE_LIMIT':
      return 'screens.recipes.bank.errors.limit';
    case 'BANK_RECIPE_NOT_FOUND':
      return 'screens.recipes.bank.errors.notFound';
    default:
      return 'screens.recipes.bank.errors.generic';
  }
}

/**
 * Ideia de receita (spec 027c): one bank recipe, read-only, with a one-tap "Adicionar às receitas
 * da casa" (a snapshot copy) or, when the household already has it, a link to that copy.
 */
export function ReceitaIdeia() {
  const { bankId } = useParams({ from: '/_app/receitas/ideias/$bankId' });
  const { recipeBank } = useRouter().options.context;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const online = useOnline();
  const query = useQuery(bankQuery(recipeBank, bankId));
  const ids = useId();
  const [adding, setAdding] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const busy = useRef(false);

  const status = query.error instanceof RecipesLoadError ? query.error.status : 0;
  useEffect(() => {
    if (status === 401) void queryClient.invalidateQueries({ queryKey: meKey });
  }, [status, queryClient]);

  const back = <BackLink to="/receitas/ideias" label={t('screens.recipes.bank.back')} />;

  if (query.isError && query.data === undefined) {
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

  const recipe = query.data;
  const missing = recipe === null;
  const title = missing
    ? t('screens.recipes.bank.notFound.title')
    : recipe
      ? recipe.content.name
      : t('screens.recipes.detailLoading');

  async function add() {
    if (busy.current || !online) return;
    busy.current = true;
    setAdding(true);
    setFailure(null);
    const res = await recipeBank.add(bankId);
    busy.current = false;
    setAdding(false);
    await queryClient.invalidateQueries({ queryKey: recipesKey });
    if (res.ok) {
      await navigate({
        to: '/receitas/$id',
        params: { id: res.id },
        state: (prev) => ({ ...prev, recipeAdded: true }),
      });
      return;
    }
    setFailure(t(failureKey(res)));
  }

  const offlineId = `${ids}-offline`;
  const hintId = `${ids}-hint`;
  const blocked = adding || !online;

  return (
    <>
      {back}
      <Screen title={title} focusOnMount={missing}>
        {recipe === undefined ? (
          <DelayedLoadingState />
        ) : recipe === null ? (
          <div className="mt-4 flex flex-col items-start gap-3">
            <p>{t('screens.recipes.bank.notFound.body')}</p>
            <Link
              to="/receitas/ideias"
              className="inline-flex min-h-11 items-center font-semibold text-primary underline"
            >
              {t('screens.recipes.bank.notFound.link')}
            </Link>
          </div>
        ) : (
          <div className="mt-4 flex flex-col gap-8">
            <div className="flex flex-col gap-2">
              <Notice tone="danger">{failure}</Notice>
              {recipe.addedId ? (
                <>
                  <Notice tone="info">{t('screens.recipes.bank.inHouse')}</Notice>
                  <Link
                    to="/receitas/$id"
                    params={{ id: recipe.addedId }}
                    className={`${linkClass} border border-line bg-surface text-ink`}
                  >
                    {t('screens.recipes.bank.viewRecipe')}
                  </Link>
                </>
              ) : (
                <>
                  <Button
                    aria-disabled={blocked || undefined}
                    aria-describedby={online ? hintId : `${hintId} ${offlineId}`}
                    className="self-start"
                    onClick={() => {
                      void add();
                    }}
                  >
                    {adding ? t('screens.recipes.bank.adding') : t('screens.recipes.bank.add')}
                  </Button>
                  <p id={hintId} className="text-sm text-ink-muted">
                    {t('screens.recipes.bank.copyHint')}
                  </p>
                  {online ? null : (
                    <p id={offlineId} className="text-sm text-ink-muted">
                      {t('screens.recipes.bank.offline')}
                    </p>
                  )}
                </>
              )}
            </div>
            <RecipeBody
              content={recipe.content}
              contains={recipe.derived.contains}
              robotNote={t('screens.recipes.bank.robotNote')}
            />
          </div>
        )}
      </Screen>
    </>
  );
}
