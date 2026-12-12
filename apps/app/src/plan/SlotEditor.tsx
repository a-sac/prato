/** The slot form (spec 023f AC23): one `PlanEdit` of kind `slot`, or its removal. */
import { Link } from '@tanstack/react-router';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { MACRO_KEYS, SLOT_ORDER } from '@prato/domain';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button, FieldGroup, SelectField, TextAreaField, TextField } from '@/components/form';
import { NoticeBox } from '@/components/notice';
import { t } from '@/i18n';
import type { EditorContext } from './EditorFrame';
import { EditorSave } from './EditorSave';
import { MacroRow } from './MacroRow';
import { mapIssues } from './editor-issues';
import type { MappedIssues } from './editor-issues';
import {
  buildSlot,
  exchangeKey,
  emptySlotForm,
  nextGroupId,
  slotFieldFor,
  toSlotForm,
} from './slot-form';
import type { SlotFieldKey, SlotForm } from './slot-form';

// React Aria stays out of the entry chunk (ADR-063).
const AlertDialog = lazy(() =>
  import('@/components/alert-dialog').then((m) => ({ default: m.AlertDialog })),
);

type Errors = MappedIssues<SlotFieldKey>;

/** `index` is the slot's position, `null` to add one, `-1` for an index that is not a number. */
export function SlotEditor({ ctx, index }: { ctx: EditorContext; index: number | null }) {
  const existing = index === null ? undefined : ctx.base.slots[index];
  const missing = index !== null && existing === undefined;
  const [form, setForm] = useState<SlotForm>(() =>
    existing ? toSlotForm(existing) : emptySlotForm(),
  );
  const [errors, setErrors] = useState<Errors | null>(null);
  const refs = useRef(new Map<string, HTMLElement | null>());
  const formNotice = useRef<HTMLDivElement>(null);
  const setRef = (key: string, el: HTMLElement | null) => {
    refs.current.set(key, el);
  };
  const groups = ctx.base.groups;
  const target = index ?? ctx.base.slots.length;

  useEffect(() => {
    if (!errors) return;
    const first = [...refs.current.entries()].find(
      ([key, el]) => el && errors.fields[key as SlotFieldKey] !== undefined,
    );
    if (first) first[1]?.focus();
    else if (errors.form) formNotice.current?.focus();
  }, [errors]);

  if (missing) {
    return (
      <div className="flex flex-col gap-3">
        <NoticeBox tone="warning">{t('screens.plan.slot.notFound')}</NoticeBox>
        <Link
          to="/eu/plano"
          className="inline-flex min-h-11 items-center font-semibold text-primary underline"
        >
          {t('screens.plan.editor.backToPlan')}
        </Link>
      </div>
    );
  }

  async function submit(e: { preventDefault: () => void }) {
    e.preventDefault();
    if (ctx.pending || ctx.offline) return;
    const built = buildSlot(form);
    if (built.notNumbers.length > 0) {
      const fields: Errors['fields'] = {};
      for (const key of built.notNumbers) fields[key] = t('screens.plan.issues.notFinite');
      setErrors({ fields, form: false });
      return;
    }
    const issues = await ctx.save({ kind: 'slot', index, item: built.slot });
    setErrors(issues ? mapIssues(issues, slotFieldFor(target)) : null);
  }

  async function remove() {
    const issues = await ctx.save({ kind: 'slot', index, item: null });
    setErrors(issues ? { fields: {}, form: true } : null);
  }

  const err = errors?.fields ?? {};
  const setRow = (i: number, patch: Partial<SlotForm['exchanges'][number]>) => {
    setForm({
      ...form,
      exchanges: form.exchanges.map((x, j) => (j === i ? { ...x, ...patch } : x)),
    });
  };
  const noneLeft =
    groups.length === 0 ||
    nextGroupId(
      groups.map((g) => g.id),
      form.exchanges,
    ) === '';

  return (
    <form
      noValidate
      onSubmit={(e) => {
        void submit(e);
      }}
      className="flex flex-col gap-5"
    >
      {errors?.form ? (
        <div ref={formNotice} role="alert" tabIndex={-1} className="focus:outline-none">
          <NoticeBox tone="danger">{t('screens.plan.editor.failed')}</NoticeBox>
        </div>
      ) : null}
      <SelectField
        label={t('screens.plan.slot.kind')}
        value={form.kind}
        error={err.kind}
        ref={(el) => {
          setRef('kind', el);
        }}
        onChange={(e) => {
          setForm({ ...form, kind: e.target.value as SlotForm['kind'] });
        }}
      >
        {SLOT_ORDER.map((k) => (
          <option key={k} value={k}>
            {t(`screens.plan.kinds.${k}`)}
          </option>
        ))}
      </SelectField>
      <FieldGroup legend={t('screens.plan.slot.days')} error={err.dayTypes}>
        {(['rest', 'training'] as const).map((d, i) => (
          <label key={d} className="flex min-h-11 cursor-pointer items-center gap-3">
            <input
              type="checkbox"
              className="size-5 shrink-0"
              checked={form[d]}
              aria-invalid={err.dayTypes ? true : undefined}
              ref={(el) => {
                if (i === 0) setRef('dayTypes', el);
              }}
              onChange={(e) => {
                setForm({ ...form, [d]: e.target.checked });
              }}
            />
            <span>
              {t(d === 'rest' ? 'screens.plan.editor.restDay' : 'screens.plan.editor.trainingDay')}
            </span>
          </label>
        ))}
      </FieldGroup>
      {form.exchanges.map((x, i) => (
        <FieldGroup
          key={i}
          legend={t('screens.plan.slot.row', { n: i + 1 })}
          {...(i === 0 && err.exchanges ? { error: err.exchanges } : {})}
        >
          <SelectField
            label={t('screens.plan.slot.group')}
            value={x.groupId}
            error={err[exchangeKey(i, 'groupId')]}
            ref={(el) => {
              setRef(exchangeKey(i, 'groupId'), el);
            }}
            onChange={(e) => {
              setRow(i, { groupId: e.target.value });
            }}
          >
            {x.groupId === '' || !groups.some((g) => g.id === x.groupId) ? (
              <option value={x.groupId} />
            ) : null}
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </SelectField>
          <TextField
            label={t('screens.plan.slot.portions')}
            hint={t('screens.plan.slot.portionsHint')}
            inputMode="decimal"
            autoComplete="off"
            value={x.portions}
            error={err[exchangeKey(i, 'portions')]}
            ref={(el) => {
              setRef(exchangeKey(i, 'portions'), el);
            }}
            onChange={(e) => {
              setRow(i, { portions: e.target.value });
            }}
          />
          <Button
            className={`self-start ${nativeNeutralButtonClass}`}
            aria-label={t('screens.plan.slot.removeRow', { n: i + 1 })}
            onClick={() => {
              setForm({ ...form, exchanges: form.exchanges.filter((_, j) => j !== i) });
            }}
          >
            {t('screens.plan.slot.remove')}
          </Button>
        </FieldGroup>
      ))}
      {groups.length === 0 ? (
        <p className="text-ink-muted">{t('screens.plan.slot.noGroups')}</p>
      ) : null}
      <Button
        className={`self-start ${nativeNeutralButtonClass}`}
        aria-disabled={noneLeft ? true : undefined}
        onClick={() => {
          if (noneLeft) return;
          setForm({
            ...form,
            exchanges: [
              ...form.exchanges,
              {
                groupId: nextGroupId(
                  groups.map((g) => g.id),
                  form.exchanges,
                ),
                portions: '1',
              },
            ],
          });
        }}
      >
        {t('screens.plan.slot.addGroup')}
      </Button>
      <section aria-label={t('screens.plan.slot.targets')} className="flex flex-col gap-4">
        <h2 className="text-xl">{t('screens.plan.slot.targets')}</h2>
        {MACRO_KEYS.map((macro) => (
          <MacroRow
            key={macro}
            minKey={`targets.${macro}.min`}
            maxKey={`targets.${macro}.max`}
            macro={macro}
            field={form.targets[macro]}
            errors={err}
            setRef={setRef}
            onChange={(next) => {
              setForm({ ...form, targets: { ...form.targets, [macro]: next } });
            }}
          />
        ))}
      </section>
      <TextAreaField
        label={t('screens.plan.slot.notes')}
        rows={4}
        value={form.notes}
        error={err.notes}
        ref={(el) => {
          setRef('notes', el);
        }}
        onChange={(e) => {
          setForm({ ...form, notes: e.target.value });
        }}
      />
      <EditorSave pending={ctx.pending} offline={ctx.offline} />
      {index !== null ? (
        <Suspense fallback={null}>
          <AlertDialog
            triggerLabel={t('screens.plan.slot.removeSlot')}
            triggerClassName="w-full"
            title={t('screens.plan.slot.removeTitle')}
            description={t('screens.plan.slot.removeBody')}
            cancelLabel={t('screens.plan.slot.removeCancel')}
            actionLabel={t('screens.plan.slot.removeConfirm')}
            onAction={() => {
              void remove();
            }}
          />
        </Suspense>
      ) : null}
    </form>
  );
}
