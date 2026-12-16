import { useId, useState } from 'react';
import { SwitchField } from '@/components/form';
import { t } from '@/i18n';
import type { RecipeDetail } from '@/recipes/api';
import {
  formatList,
  formatMinutes,
  formatQty,
  labelAllergen,
  labelEffort,
  labelEquipment,
} from '@/recipes/format';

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

/**
 * The host of an https source link, or undefined when the URL is not a usable https link. The host
 * is shown next to the label so a model-written label cannot hide where the link goes (035a2).
 */
function linkHost(url: string | undefined): string | undefined {
  if (!url?.startsWith('https://')) return undefined;
  try {
    return new URL(url).host || undefined;
  } catch {
    return undefined;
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

/**
 * The read-only body of a recipe: summary, allergens, ingredients, steps (with the per-device robot
 * toggle), notes and source. Shared by the household recipe (026b) and the recipe bank (027c).
 */
export function RecipeBody({
  content,
  contains,
  robotNote,
}: {
  content: RecipeDetail['content'];
  contains: RecipeDetail['derived']['contains'];
  /** Shown above the robot toggle when a variant exists (bank recipes: generic steps). */
  robotNote?: string;
}) {
  const ids = useId();
  const derived = { contains };
  const [bimbyOn, setBimbyOn] = useState(readBimby);
  const bimby = content.bimby;
  const useBimby = bimby !== undefined && bimbyOn;
  const steps = useBimby ? bimby.steps : content.steps;
  const total = useBimby ? bimby.totalMinutes : content.totalMinutes;
  const active = useBimby ? bimby.activeMinutes : content.activeMinutes;
  const source = content.source;
  const url = source?.url;
  const host = linkHost(url);

  return (
    <>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
        <dt className="font-semibold">{t('screens.recipes.summary.servings')}</dt>
        <dd className="[overflow-wrap:anywhere]">
          {content.servings === 1
            ? t('screens.recipes.summary.servingsOne')
            : t('screens.recipes.summary.servingsMany', { n: content.servings })}
        </dd>
        <dt className="font-semibold">{t('screens.recipes.summary.time')}</dt>
        <dd className="[overflow-wrap:anywhere]">
          {t('screens.recipes.summary.timeValue', {
            total: formatMinutes(total),
            active: formatMinutes(active),
          })}
        </dd>
        <dt className="font-semibold">{t('screens.recipes.summary.effort')}</dt>
        <dd>{labelEffort(content.effort)}</dd>
        <dt className="font-semibold">{t('screens.recipes.summary.equipment')}</dt>
        <dd className="[overflow-wrap:anywhere]">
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
        {bimby && robotNote ? <p className="text-sm text-ink-muted">{robotNote}</p> : null}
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
          {url && host ? (
            <>
              {t('screens.recipes.source', { label: '' })}
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center font-semibold text-primary underline"
              >
                {source.label} {t('screens.recipes.sourceHost', { host })}
                <span className="sr-only"> {t('screens.recipes.opensNew')}</span>
              </a>
            </>
          ) : (
            t('screens.recipes.source', { label: source.label })
          )}
        </p>
      ) : null}
    </>
  );
}
