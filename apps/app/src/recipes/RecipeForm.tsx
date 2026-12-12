import { RECIPE_EFFORTS, RECIPE_PROTEINS, SENSITIVITIES, validateRecipe } from '@prato/domain';
import type {
  FoodSuggestion,
  Issue,
  RecipeEffort,
  RecipeProtein,
  RecipeTag,
  Sensitivity,
} from '@prato/domain';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouter } from '@tanstack/react-router';
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import type { SubmitEvent } from 'react';
import { meKey } from '@/auth/session';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button, FieldGroup, SelectField, TextField } from '@/components/form';
import { Notice } from '@/components/notice';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { useOnline } from '@/lib/use-online';
import {
  editIngredientName,
  emptyIngredientRow,
  emptyRecipeForm,
  fromRecipeContent,
  nextIngredientKey,
  toRecipeContent,
} from './editor-form.ts';
import type { RecipeDetail } from './api.ts';
import type { IngredientRow, RecipeForm as FormState, UnitChoice } from './editor-form.ts';
import { issueMessage, issueTarget, lifecycleFailure, saveFailure } from './editor-issues.ts';
import type { FieldId, IssueMaps } from './editor-issues.ts';
import {
  formatList,
  labelAllergen,
  labelEffort,
  labelProtein,
  labelTag,
  labelUnit,
} from './format.ts';
import { useRestoreRecipe } from './lifecycle.ts';
import { recipesKey } from './query.ts';
import { BimbyFields } from './BimbyFields.tsx';
import { EquipmentTagsFields, NotesSourceFields } from './RecipeDetailsFields.tsx';
import { StepsField } from './StepsField.tsx';
import { useFoodIndex } from './use-food-index.ts';

// React Aria stays out of the entry chunk (ADR-057/063); the form falls back to plain text fields.
const FoodCombobox = lazy(() =>
  import('@/components/food-combobox').then((m) => ({ default: m.FoodCombobox })),
);

const allergenList = (s: FoodSuggestion): string =>
  formatList(s.contains.map((a) => labelAllergen(a)));

const m = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.recipes.editor.${key}` as MessageKey, vars);
/** Needs the catalog: the server decides these, the client never does. */
const FOOD_DEPENDENT = new Set(['missingContains', 'unknownFoodId', 'notConvertible']);
const ADD_INGREDIENT = 'add-ingredient';

const choiceClass = 'flex min-h-11 cursor-pointer items-center gap-3 rounded-input';
const inputControl = 'size-5 shrink-0 accent-primary';
const secondaryButton = `self-start ${nativeNeutralButtonClass}`;

function Radio({
  name,
  label,
  checked,
  onChange,
  dataField,
}: {
  name: string;
  label: string;
  checked: boolean;
  onChange: () => void;
  dataField?: string | undefined;
}) {
  return (
    <label className={choiceClass}>
      <input
        data-field={dataField}
        type="radio"
        name={name}
        checked={checked}
        onChange={onChange}
        className={inputControl}
      />
      {label}
    </label>
  );
}

/** The order of the fields on screen: the first error in this order gets the focus (DR-24). */
function fieldOrder(form: FormState, hasFieldset: (r: IngredientRow) => boolean): FieldId[] {
  return [
    'name',
    'servings',
    'meals',
    'totalMinutes',
    'activeMinutes',
    'effort',
    'protein',
    ...form.ingredients.flatMap((r) =>
      [
        'name',
        'qty',
        'unit',
        ...(r.unit === 'unit' ? ['gramsEach'] : []),
        ...(hasFieldset(r) ? ['contains'] : []),
      ].map((f) => `ing:${r.key}:${f}`),
    ),
    ...form.steps.map((s) => `step:${s.id}`),
    ...(form.bimbyOn
      ? [
          'bimby.totalMinutes',
          'bimby.activeMinutes',
          ...form.bimbySteps.map((s) => `bstep:${s.id}`),
        ]
      : []),
    'notes',
    'source.label',
    'source.url',
  ];
}

const toggleTag = (tags: readonly RecipeTag[], tag: RecipeTag, on: boolean): RecipeTag[] =>
  on ? [...tags.filter((x) => x !== tag), tag] : tags.filter((x) => x !== tag);

function dedupe(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    if (seen.has(i.path)) return false;
    seen.add(i.path);
    return true;
  });
}

/**
 * The minimal "add a recipe" form (spec 026c). State is local and never persisted. Validation
 * here is a courtesy: the server links foods and validates again, and its issues land on the
 * same fields.
 */
export interface RecipeFormEdit {
  /** The snapshot the form is built from; its `rev` is the one every save sends. */
  recipe: RecipeDetail;
  /** Refetches the recipe; the screen then remounts this form (or replaces it). */
  onReload: () => Promise<'ok' | 'failed'>;
  /** Called after "Repor receita" succeeded, so the screen can announce it (026d AC9). */
  onRestored?: () => void;
  /** Focus "Nome" on mount (after a reload). */
  focusName?: boolean;
}

export function RecipeForm({ edit }: { edit?: RecipeFormEdit } = {}) {
  const router = useRouter();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { recipes } = router.options.context;
  const online = useOnline();
  const foodIndex = useFoodIndex();

  const [form, setForm] = useState<FormState>(() =>
    edit ? fromRecipeContent(edit.recipe.content) : emptyRecipeForm(),
  );
  // Keys the recipe had when loaded are never handed out again, even after removal.
  const loadedKeys = useRef(edit ? edit.recipe.content.ingredients.map((i) => i.key) : []);
  const usedKeys = () => [...loadedKeys.current, ...form.ingredients.map((r) => r.key)];
  const [stale, setStale] = useState(false);
  const [reloading, setReloading] = useState(false);
  const reloadingRef = useRef(false);
  const [errors, setErrors] = useState<Record<FieldId, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  // 026d: the save hit RECIPE_ARCHIVED, so the recipe can be put back from here.
  const [restorable, setRestorable] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const restoringRef = useRef(false);
  const restore = useRestoreRecipe(recipes, edit?.recipe.id ?? '');
  const restoreRef = useRef<HTMLButtonElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const focusNext = useRef<FieldId | null>(edit?.focusName ? 'name' : null);

  // 026h: the name input is replaced by the combobox when the lazy index arrives. Remember the
  // focused name input and its caret, and give both to the new input after the swap.
  const nameFocus = useRef<{ node: HTMLInputElement; start: number; end: number } | null>(null);
  const trackName = (el: EventTarget) => {
    if (el instanceof HTMLInputElement && /^ing:.+:name$/.test(el.dataset.field ?? '')) {
      nameFocus.current = {
        node: el,
        start: el.selectionStart ?? el.value.length,
        end: el.selectionEnd ?? el.value.length,
      };
    }
  };
  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    // The combobox mounts when its lazy chunk resolves, which does not re-render this component.
    const handOver = () => {
      const saved = nameFocus.current;
      if (!saved || saved.node.isConnected) return;
      const next = form.querySelector<HTMLInputElement>(
        `input[data-field="${saved.node.dataset.field ?? ''}"]`,
      );
      if (next && next !== saved.node) {
        next.focus();
        next.setSelectionRange(saved.start, saved.end);
        nameFocus.current = { ...saved, node: next };
      }
    };
    const observer = new MutationObserver(handOver);
    observer.observe(form, { childList: true, subtree: true });
    const onTrack = (e: Event) => {
      if (e.target) trackName(e.target);
    };
    const onBlur = (e: Event) => {
      const node = e.target;
      // A removed input also blurs; only a node that stays mounted means the user left the field.
      queueMicrotask(() => {
        if (nameFocus.current?.node === node && nameFocus.current.node.isConnected) {
          nameFocus.current = null;
        }
      });
    };
    form.addEventListener('focusin', onTrack);
    form.addEventListener('select', onTrack);
    form.addEventListener('input', onTrack);
    form.addEventListener('focusout', onBlur);
    return () => {
      form.removeEventListener('focusin', onTrack);
      form.removeEventListener('select', onTrack);
      form.removeEventListener('input', onTrack);
      form.removeEventListener('focusout', onBlur);
      observer.disconnect();
    };
  }, []);
  useEffect(() => {
    const id = focusNext.current;
    if (id === null) return;
    focusNext.current = null;
    formRef.current?.querySelector<HTMLElement>(`[data-field="${id}"]`)?.focus();
  });

  const err = (id: FieldId) => errors[id];
  const clear = (id: FieldId) => {
    setErrors((e) => {
      if (!(id in e)) return e;
      return Object.fromEntries(Object.entries(e).filter(([k]) => k !== id));
    });
  };
  const dropErrors = (match: (id: string) => boolean) => {
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !match(k))));
  };
  const patch = (p: Partial<FormState>, id?: FieldId) => {
    setForm((f) => ({ ...f, ...p }));
    if (id) clear(id);
  };
  const patchRow = (key: string, p: Partial<IngredientRow>, id?: FieldId) => {
    setForm((f) => ({
      ...f,
      ingredients: f.ingredients.map((r) => (r.key === key ? { ...r, ...p } : r)),
    }));
    if (id) clear(id);
  };

  /** 026h: the catalog answers for this row (name matched, no stored link, server not asking). */
  const catalogOf = (row: IngredientRow): FoodSuggestion | undefined => {
    if (!foodIndex || row.ask) return undefined;
    if (row.foodId !== undefined) return foodIndex.food(row.foodId);
    return foodIndex.match(row.name);
  };
  const fromCatalog = (row: IngredientRow) =>
    row.foodId === undefined && catalogOf(row) !== undefined;
  /** Declared allergens the catalog does not list: they are saved too, so they are shown. */
  const extrasOf = (row: IngredientRow, food: FoodSuggestion): Sensitivity[] =>
    row.choice === 'some'
      ? SENSITIVITIES.filter((x) => row.contains.includes(x) && !food.contains.includes(x))
      : [];

  function show(issues: Issue[], maps: IssueMaps, snapshot: FormState) {
    const asking = new Set(
      issues
        .filter((i) => i.code === 'missingContains')
        .map((i) => issueTarget(i, maps))
        .filter((id) => id.startsWith('ing:'))
        .map((id) => id.split(':')[1]),
    );
    if (asking.size > 0) {
      setForm((f) => ({
        ...f,
        ingredients: f.ingredients.map((r) => (asking.has(r.key) ? { ...r, ask: true } : r)),
      }));
    }
    const next: Record<FieldId, string> = {};
    let general = false;
    const hasFieldset = (r: IngredientRow) =>
      r.foodId === undefined && (asking.has(r.key) || catalogOf(r) === undefined);
    const order = fieldOrder(snapshot, hasFieldset);
    for (const issue of dedupe(issues)) {
      const target = issueTarget(issue, maps);
      const msg = target === 'form' || !order.includes(target) ? null : issueMessage(issue, target);
      if (target === 'form' || msg === null) general = true;
      else if (!(target in next)) next[target] = t(msg.key, msg.params);
    }
    setErrors(next);
    setFormError(general ? m('errors.failed') : null);
    focusNext.current = order.find((id) => id in next) ?? null;
  }

  async function save(snapshot: FormState) {
    const built = toRecipeContent(snapshot, fromCatalog);
    const maps: IssueMaps = {
      ingredientRow: built.ingredientRow,
      ingredientUnit: built.ingredientUnit,
      stepRow: built.stepRow,
      bimbyStepRow: built.bimbyStepRow,
      firstIngredient: snapshot.ingredients[0]?.key,
      firstStep: snapshot.steps[0]?.id,
      firstBimbyStep: snapshot.bimbySteps[0]?.id,
    };
    const local = [
      ...built.issues,
      ...validateRecipe(built.content, new Map()).errors.filter((i) => !FOOD_DEPENDENT.has(i.code)),
    ];
    if (local.length > 0) {
      show(local, maps, snapshot);
      return;
    }
    pendingRef.current = true;
    setPending(true);
    const failed = { ok: false as const, error: 'network' as const };
    const res = edit
      ? await recipes
          .update(edit.recipe.id, built.content, edit.recipe.rev)
          .then((r) => (r.ok ? { ...r, id: edit.recipe.id } : r))
          .catch(() => failed)
      : await recipes.create(built.content).catch(() => failed);
    if (res.ok) {
      if (edit) await queryClient.invalidateQueries({ queryKey: recipesKey });
      else void queryClient.invalidateQueries({ queryKey: recipesKey });
      // `HistoryState` is an open interface: the updater keeps the entry's own keys and adds the flag.
      await navigate({
        to: '/receitas/$id',
        params: { id: res.id },
        replace: true,
        state: (prev) => ({ ...prev, recipeSaved: true }),
      });
      return;
    }
    pendingRef.current = false;
    setPending(false);
    const failure = saveFailure(res.error);
    switch (failure.kind) {
      case 'session':
        void queryClient.invalidateQueries({ queryKey: meKey });
        return;
      case 'issues':
        show(failure.issues, maps, snapshot);
        return;
      case 'field':
        setErrors({ [failure.field]: t(failure.key) });
        setFormError(null);
        focusNext.current = failure.field;
        return;
      case 'form':
        setFormError(t(failure.key));
        return;
      case 'stale':
        setStale(true);
        setFormError(m('errors.stale'));
        return;
      case 'gone':
        void queryClient.invalidateQueries({ queryKey: recipesKey });
        setFormError(m('errors.archived'));
        setRestorable(failure.restorable);
        return;
    }
  }

  function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pendingRef.current || reloadingRef.current || restoringRef.current || !online) return;
    setErrors({});
    setFormError(null);
    setStale(false);
    setRestorable(false);
    save(form).catch(() => {
      pendingRef.current = false;
      setPending(false);
      setFormError(m('errors.failed'));
    });
  }

  const rename = (key: string, name: string) => {
    setForm((f) => ({
      ...f,
      ingredients: f.ingredients.map((r) => (r.key === key ? editIngredientName(r, name) : r)),
    }));
    clear(`ing:${key}:name`);
  };
  const nameField = (row: IngredientRow) => (
    <TextField
      data-field={`ing:${row.key}:name`}
      label={m('ingredients.name')}
      autoComplete="off"
      value={row.name}
      onChange={(e) => {
        rename(row.key, e.target.value);
      }}
      error={err(`ing:${row.key}:name`)}
    />
  );
  const optionsFor = (row: IngredientRow) => {
    if (!foodIndex) return [];
    const found = foodIndex.suggest(row.name);
    // Nothing left to choose once the typed name is the only suggestion.
    if (found.length === 1 && foodIndex.match(row.name)) return [];
    return found.map((f) => ({
      id: f.id,
      name: f.name,
      detail:
        f.contains.length === 0
          ? m('ingredients.optionNone')
          : m('ingredients.optionContains', { list: allergenList(f) }),
    }));
  };

  const addIngredient = () => {
    const row = emptyIngredientRow(usedKeys());
    focusNext.current = `ing:${nextIngredientKey(usedKeys())}:name`;
    setForm((f) => ({ ...f, ingredients: [...f.ingredients, row] }));
  };
  const removeIngredient = (idx: number) => {
    const following = form.ingredients[idx + 1];
    focusNext.current = following ? `ing:${following.key}:name` : ADD_INGREDIENT;
    const gone = form.ingredients[idx];
    if (gone) dropErrors((k) => k.startsWith(`ing:${gone.key}:`));
    setForm((f) => ({ ...f, ingredients: f.ingredients.filter((_, i) => i !== idx) }));
  };

  const toggleChip = (row: IngredientRow, s: Sensitivity, on: boolean) => {
    patchRow(
      row.key,
      { contains: on ? [...row.contains, s] : row.contains.filter((x) => x !== s) },
      `ing:${row.key}:contains`,
    );
  };

  async function putBack() {
    if (!edit || restoringRef.current || pendingRef.current || !online) return;
    restoringRef.current = true;
    setRestoring(true);
    setFormError(null);
    const res = await restore.mutateAsync();
    restoringRef.current = false;
    setRestoring(false);
    if (res.ok) {
      setRestorable(false);
      edit.onRestored?.();
      focusNext.current = 'submit';
      return;
    }
    const f = lifecycleFailure('restore', res.error);
    if (f.kind === 'notice') setFormError(t(f.key));
    else if (f.kind === 'gone') {
      setFormError(m('errors.archived'));
      setRestorable(false);
    }
  }

  async function reload() {
    if (!edit || reloadingRef.current) return;
    reloadingRef.current = true;
    setReloading(true);
    const outcome = await edit.onReload().catch(() => 'failed' as const);
    if (outcome === 'ok') return; // the screen replaces this form
    reloadingRef.current = false;
    setReloading(false);
    setFormError(m('errors.reloadFailed'));
  }

  const offlineId = 'recipe-offline';
  const blocked = pending || restoring || !online;

  return (
    <form
      ref={formRef}
      method="post"
      noValidate
      onSubmit={onSubmit}
      className="mt-4 flex flex-col gap-6"
    >
      <TextField
        data-field="name"
        label={m('name')}
        name="recipe-name"
        autoComplete="off"
        value={form.name}
        onChange={(e) => {
          patch({ name: e.target.value }, 'name');
        }}
        error={err('name')}
      />
      <TextField
        data-field="servings"
        label={m('servings')}
        hint={m('servingsHint')}
        name="recipe-servings"
        inputMode="numeric"
        autoComplete="off"
        value={form.servings}
        onChange={(e) => {
          patch({ servings: e.target.value }, 'servings');
        }}
        error={err('servings')}
      />
      <FieldGroup legend={m('meals')} hint={m('mealsHint')} error={err('meals')}>
        {(['breakfast', 'lunch', 'snack', 'dinner'] as const).map((meal, i) => {
          const isTag = meal === 'breakfast' || meal === 'snack';
          return (
            <label key={meal} className={choiceClass}>
              <input
                data-field={i === 0 ? 'meals' : undefined}
                type="checkbox"
                checked={isTag ? form.tags.includes(meal) : form[meal]}
                onChange={(e) => {
                  patch(
                    isTag
                      ? { tags: toggleTag(form.tags, meal, e.target.checked) }
                      : { [meal]: e.target.checked },
                    'meals',
                  );
                }}
                className={inputControl}
              />
              {isTag ? labelTag(meal) : m(meal)}
            </label>
          );
        })}
      </FieldGroup>
      <div className="flex flex-wrap gap-x-4 gap-y-6">
        <TextField
          data-field="totalMinutes"
          className="min-w-40 flex-1"
          label={m('totalMinutes')}
          hint={m('totalMinutesHint')}
          name="recipe-total"
          inputMode="numeric"
          autoComplete="off"
          value={form.totalMinutes}
          onChange={(e) => {
            patch({ totalMinutes: e.target.value }, 'totalMinutes');
          }}
          error={err('totalMinutes')}
        />
        <TextField
          data-field="activeMinutes"
          className="min-w-40 flex-1"
          label={m('activeMinutes')}
          hint={m('activeMinutesHint')}
          name="recipe-active"
          inputMode="numeric"
          autoComplete="off"
          value={form.activeMinutes}
          onChange={(e) => {
            patch({ activeMinutes: e.target.value }, 'activeMinutes');
          }}
          error={err('activeMinutes')}
        />
      </div>
      <FieldGroup legend={m('effort')} error={err('effort')}>
        {RECIPE_EFFORTS.map((effort: RecipeEffort, i) => (
          <Radio
            key={effort}
            name="recipe-effort"
            label={labelEffort(effort)}
            checked={form.effort === effort}
            dataField={i === 0 ? 'effort' : undefined}
            onChange={() => {
              patch({ effort }, 'effort');
            }}
          />
        ))}
      </FieldGroup>
      <SelectField
        data-field="protein"
        label={m('protein')}
        name="recipe-protein"
        value={form.protein}
        onChange={(e) => {
          patch({ protein: e.target.value as RecipeProtein | '' }, 'protein');
        }}
        error={err('protein')}
      >
        <option value="">{m('proteinPlaceholder')}</option>
        {RECIPE_PROTEINS.map((p) => (
          <option key={p} value={p}>
            {labelProtein(p)}
          </option>
        ))}
      </SelectField>
      <EquipmentTagsFields form={form} patch={patch} />

      <section aria-labelledby="recipe-ingredients" className="flex flex-col gap-3">
        <h2 id="recipe-ingredients" className="text-xl">
          {m('ingredients.title')}
        </h2>
        <p className="text-sm text-ink-muted">{m('ingredients.hint')}</p>
        <ol className="flex flex-col gap-4">
          {form.ingredients.map((row, idx) => {
            const k = (f: string) => `ing:${row.key}:${f}`;
            const catalog = catalogOf(row);
            return (
              <li key={row.key}>
                <fieldset className="flex min-w-0 flex-col gap-4 rounded-card border border-line p-3">
                  <legend className="px-1 font-semibold">
                    {m('ingredients.legend', { n: idx + 1 })}
                  </legend>
                  {foodIndex ? (
                    <Suspense fallback={nameField(row)}>
                      <FoodCombobox
                        dataField={k('name')}
                        label={m('ingredients.name')}
                        value={row.name}
                        onChange={(name) => {
                          rename(row.key, name);
                        }}
                        options={optionsFor(row)}
                        error={err(k('name'))}
                        describedBy={catalogOf(row) ? `catalog-${row.key}` : undefined}
                      />
                    </Suspense>
                  ) : (
                    nameField(row)
                  )}
                  <div className="flex flex-wrap gap-x-4 gap-y-4">
                    {row.unit === 'qb' ? null : (
                      <TextField
                        data-field={k('qty')}
                        className="min-w-32 flex-1"
                        label={m('ingredients.qty')}
                        type="text"
                        inputMode="decimal"
                        autoComplete="off"
                        value={row.qty}
                        onChange={(e) => {
                          patchRow(row.key, { qty: e.target.value }, k('qty'));
                        }}
                        error={err(k('qty'))}
                      />
                    )}
                    <SelectField
                      data-field={k('unit')}
                      className="min-w-32 flex-1"
                      label={m('ingredients.unit')}
                      value={row.unit}
                      onChange={(e) => {
                        patchRow(row.key, { unit: e.target.value as UnitChoice }, k('unit'));
                        clear(k('gramsEach'));
                      }}
                      error={err(k('unit'))}
                    >
                      <option value="g">{labelUnit('g')}</option>
                      <option value="ml">{labelUnit('ml')}</option>
                      <option value="unit">{labelUnit('unit')}</option>
                      <option value="qb">{t('screens.recipes.ingredients.asNeeded')}</option>
                    </SelectField>
                  </div>
                  {row.unit === 'unit' ? (
                    <TextField
                      data-field={k('gramsEach')}
                      label={m('ingredients.gramsEach')}
                      hint={m('ingredients.gramsEachHint')}
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      value={row.gramsEach}
                      onChange={(e) => {
                        patchRow(row.key, { gramsEach: e.target.value }, k('gramsEach'));
                      }}
                      error={err(k('gramsEach'))}
                    />
                  ) : null}
                  {catalog ? (
                    <div id={`catalog-${row.key}`} className="flex flex-col gap-1">
                      <p className="text-sm text-ink-muted">
                        {catalog.contains.length === 0
                          ? m('ingredients.fromCatalogNone')
                          : m('ingredients.fromCatalog', { list: allergenList(catalog) })}
                      </p>
                      {extrasOf(row, catalog).length > 0 ? (
                        <>
                          <p className="text-sm text-ink-muted">
                            {m('ingredients.alsoMarked', {
                              list: formatList(extrasOf(row, catalog).map((a) => labelAllergen(a))),
                            })}
                          </p>
                          <Button
                            className={secondaryButton}
                            onClick={() => {
                              patchRow(row.key, { choice: 'unset', contains: [] });
                            }}
                          >
                            {m('ingredients.clearMarked')}
                          </Button>
                        </>
                      ) : null}
                    </div>
                  ) : row.foodId === undefined ? (
                    <FieldGroup
                      legend={m('ingredients.allergens')}
                      hint={m('ingredients.allergensHint')}
                      error={err(k('contains'))}
                    >
                      <Radio
                        name={`allergens-${row.key}`}
                        label={m('ingredients.none')}
                        checked={row.choice === 'none'}
                        dataField={k('contains')}
                        onChange={() => {
                          patchRow(row.key, { choice: 'none' }, k('contains'));
                        }}
                      />
                      <Radio
                        name={`allergens-${row.key}`}
                        label={m('ingredients.some')}
                        checked={row.choice === 'some'}
                        onChange={() => {
                          patchRow(row.key, { choice: 'some' }, k('contains'));
                        }}
                      />
                      {row.choice === 'some' ? (
                        <FieldGroup legend={m('ingredients.which')}>
                          <div className="flex flex-wrap gap-2">
                            {SENSITIVITIES.map((s) => (
                              <label
                                key={s}
                                className="flex min-h-11 cursor-pointer items-center gap-2 rounded-chip border border-field-border bg-surface px-3"
                              >
                                <input
                                  type="checkbox"
                                  checked={row.contains.includes(s)}
                                  onChange={(e) => {
                                    toggleChip(row, s, e.target.checked);
                                  }}
                                  className={inputControl}
                                />
                                {labelAllergen(s)}
                              </label>
                            ))}
                          </div>
                        </FieldGroup>
                      ) : null}
                    </FieldGroup>
                  ) : (
                    <p className="text-sm text-ink-muted">{m('ingredients.linked')}</p>
                  )}
                  {form.ingredients.length > 1 ? (
                    <Button
                      className={secondaryButton}
                      onClick={() => {
                        removeIngredient(idx);
                      }}
                    >
                      {m('ingredients.remove')}
                    </Button>
                  ) : null}
                </fieldset>
              </li>
            );
          })}
        </ol>
        <Button data-field={ADD_INGREDIENT} className={secondaryButton} onClick={addIngredient}>
          {m('ingredients.add')}
        </Button>
      </section>

      <StepsField
        headingId="recipe-steps"
        title={t('screens.recipes.steps.title')}
        steps={form.steps}
        prefix="step"
        errors={errors}
        stepLabel={(n) => m('steps.step', { n })}
        upLabel={(n) => m('steps.upLabel', { n })}
        downLabel={(n) => m('steps.downLabel', { n })}
        addLabel={m('steps.add')}
        removeLabel={m('steps.remove')}
        onChange={(update) => {
          setForm((f) => ({ ...f, steps: update(f.steps) }));
        }}
        onEdit={clear}
        onRemoved={(id) => {
          dropErrors((k) => k === id);
        }}
        requestFocus={(id) => {
          focusNext.current = id;
        }}
      />
      <BimbyFields
        form={form}
        patch={patch}
        setSteps={(update) => {
          setForm((f) => ({ ...f, bimbySteps: update(f.bimbySteps) }));
        }}
        errors={errors}
        clear={clear}
        dropErrors={dropErrors}
        requestFocus={(id) => {
          focusNext.current = id;
        }}
      />
      <NotesSourceFields form={form} patch={patch} err={err} />

      <div className="flex flex-col gap-2">
        <Notice tone="danger">{formError}</Notice>
        {stale ? (
          <Button
            aria-disabled={reloading || undefined}
            className={`self-start ${nativeNeutralButtonClass}`}
            onClick={() => {
              void reload();
            }}
          >
            {reloading ? m('reloading') : m('reload')}
          </Button>
        ) : null}
        {restorable ? (
          <Button
            ref={restoreRef}
            aria-disabled={restoring || !online || undefined}
            className={`self-start ${nativeNeutralButtonClass}`}
            onClick={() => {
              void putBack();
            }}
          >
            {restoring ? t('screens.recipes.restoring') : t('screens.recipes.restore')}
          </Button>
        ) : null}
        {online ? null : (
          <p id={offlineId} className="text-sm text-ink-muted">
            {m('offline')}
          </p>
        )}
        <Button
          ref={submitRef}
          data-field="submit"
          type="submit"
          aria-disabled={blocked || undefined}
          aria-describedby={online ? undefined : offlineId}
          className="w-full"
        >
          {pending ? m('saving') : m('save')}
        </Button>
      </div>
    </form>
  );
}
