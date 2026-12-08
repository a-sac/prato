import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useParams, useRouter } from '@tanstack/react-router';
import { useEffect, useId, useState } from 'react';
import { meKey } from '@/auth/session';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { SwitchField } from '@/components/form';
import { Notice } from '@/components/notice';
import { DelayedLoadingState, ErrorState } from '@/components/states';
import { t } from '@/i18n';
import { RecipesLoadError } from '@/recipes/api';
import type { RecipeDetail } from '@/recipes/api';
import {
  formatList,
  formatMinutes,
  formatQty,
  labelAllergen,
  labelEffort,
  labelEquipment,
} from '@/recipes/format';
import { recipeQuery } from '@/recipes/query';
import { BackLink } from '@/shell/BackLink';
import { Screen } from '@/shell/Screen';

const BIMBY_KEY = 'prato.recipes.bimbySteps';

/** Per-device choice (DR-2); storage that throws or is absent means off. */
function readBimby(): boolean {
  try {
    return window.localStorage.getItem(BIMBY_KEY) === '1';
  } catch {
    return false;
  }
}
function writeBimby(on: boolean): void {
  try {
    window.localStorage.setItem(BIMBY_KEY, on ? '1' : '0');
  } catch {
    // remembered for this visit only
  }
}

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="text-xl">
        {title}
      </h2>
      {children}
    </section>
  );
}

function RecipeBody({ recipe }: { recipe: RecipeDetail }) {
  const { content, derived } = recipe;
  const ids = useId();
  const [bimbyOn, setBimbyOn] = useState(readBimby);
  const bimby = content.bimby;
  const useBimby = bimby !== undefined && bimbyOn;
  const steps = useBimby ? bimby.steps : content.steps;
  const total = useBimby ? bimby.totalMinutes : content.totalMinutes;
  const active = useBimby ? bimby.activeMinutes : content.activeMinutes;
  const source = content.source;
  const url = source?.url;

  return (
    <div className="mt-4 flex flex-col gap-8">
      {recipe.archived ? (
        <Notice tone="info">{t('screens.recipes.archived')}</Notice>
      ) : (
        <Link
          to="/receitas/$id/editar"
          params={{ id: recipe.id }}
          className={`self-start ${nativeNeutralButtonClass} inline-flex min-h-11 items-center justify-center rounded-input px-4 font-semibold`}
        >
          {t('screens.recipes.edit')}
        </Link>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
        <dt className="font-semibold">{t('screens.recipes.summary.servings')}</dt>
        <dd>
          {content.servings === 1
            ? t('screens.recipes.summary.servingsOne')
            : t('screens.recipes.summary.servingsMany', { n: content.servings })}
        </dd>
        <dt className="font-semibold">{t('screens.recipes.summary.time')}</dt>
        <dd>
          {t('screens.recipes.summary.timeValue', {
            total: formatMinutes(total),
            active: formatMinutes(active),
          })}
        </dd>
        <dt className="font-semibold">{t('screens.recipes.summary.effort')}</dt>
        <dd>{labelEffort(content.effort)}</dd>
        <dt className="font-semibold">{t('screens.recipes.summary.equipment')}</dt>
        <dd>
          {content.equipment.length === 0
            ? t('screens.recipes.summary.noEquipment')
            : formatList(content.equipment.map(labelEquipment))}
        </dd>
      </dl>
      <Section id={`${ids}-alergenios`} title={t('screens.recipes.allergens.title')}>
        <p>
          {derived.contains.length === 0
            ? t('screens.recipes.allergens.none')
            : t('screens.recipes.allergens.contains', {
                list: formatList(derived.contains.map(labelAllergen)),
              })}
        </p>
        <p className="text-sm text-ink-muted">{t('screens.recipes.allergens.note')}</p>
      </Section>
      <Section id={`${ids}-ingredientes`} title={t('screens.recipes.ingredients.title')}>
        <ul className="flex flex-col gap-2">
          {content.ingredients.map((i) => (
            <li key={i.key} className="[overflow-wrap:anywhere]">
              {i.qty === null ? (
                <>
                  {i.name} <strong>{formatQty(null, i.unit)}</strong>
                </>
              ) : (
                <>
                  <strong>{formatQty(i.qty, i.unit)}</strong> {i.name}
                </>
              )}
            </li>
          ))}
        </ul>
      </Section>
      <Section id={`${ids}-preparacao`} title={t('screens.recipes.steps.title')}>
        {bimby ? (
          <SwitchField
            label={t('screens.recipes.steps.bimby')}
            description={t('screens.recipes.steps.bimbyHint')}
            checked={bimbyOn}
            pending={false}
            onCheckedChange={(on) => {
              setBimbyOn(on);
              writeBimby(on);
            }}
          />
        ) : null}
        <ol className="flex list-decimal flex-col gap-3 pl-6">
          {steps.map((s, idx) => (
            <li key={idx} className="whitespace-pre-line [overflow-wrap:anywhere]">
              {s}
            </li>
          ))}
        </ol>
      </Section>
      {content.notes ? (
        <Section id={`${ids}-notas`} title={t('screens.recipes.notes')}>
          <p className="whitespace-pre-line [overflow-wrap:anywhere]">{content.notes}</p>
        </Section>
      ) : null}
      {source ? (
        <p className="[overflow-wrap:anywhere]">
          {url?.startsWith('https://') ? (
            <>
              {t('screens.recipes.source', { label: '' })}
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center font-semibold text-primary underline"
              >
                {source.label}
                <span className="sr-only"> {t('screens.recipes.opensNew')}</span>
              </a>
            </>
          ) : (
            t('screens.recipes.source', { label: source.label })
          )}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Receita (spec 026b AC5–AC13): one recipe of the household, read-only. Only
 * `GET /api/recipes/:id` is read; server text is never rendered.
 */
export function Receita() {
  const { id } = useParams({ from: '/_app/receitas/$id' });
  const { recipes } = useRouter().options.context;
  const queryClient = useQueryClient();
  const query = useQuery(recipeQuery(recipes, id));
  // Set by the create form (026c); a persistent status region so it is announced.
  const saved = useLocation({
    select: (l) => (l.state as { recipeSaved?: unknown }).recipeSaved === true,
  });

  // Mount the live region empty, then fill it after the first paint so it is announced.
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => {
      setSavedMsg(t('screens.recipes.editor.saved'));
    }, 0);
    return () => {
      clearTimeout(timer);
    };
  }, [saved]);

  const status = query.error instanceof RecipesLoadError ? query.error.status : 0;
  useEffect(() => {
    if (status === 401) void queryClient.invalidateQueries({ queryKey: meKey });
  }, [status, queryClient]);

  const back = <BackLink to="/receitas" label={t('screens.recipes.back')} />;

  if (query.isError && query.data === undefined) {
    return (
      <>
        {back}
        <Notice tone="success">{savedMsg}</Notice>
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
    ? t('screens.recipes.notFound.title')
    : recipe
      ? recipe.content.name
      : t('screens.recipes.detailLoading');

  return (
    <>
      {back}
      <Notice tone="success">{savedMsg}</Notice>
      <Screen title={title} focusOnMount={missing}>
        {recipe === undefined ? (
          <DelayedLoadingState />
        ) : recipe === null ? (
          <div className="mt-4 flex flex-col items-start gap-3">
            <p>{t('screens.recipes.notFound.body')}</p>
            <Link
              to="/receitas"
              className="inline-flex min-h-11 items-center font-semibold text-primary underline"
            >
              {t('screens.recipes.notFound.link')}
            </Link>
          </div>
        ) : (
          <RecipeBody key={recipe.id} recipe={recipe} />
        )}
      </Screen>
    </>
  );
}
