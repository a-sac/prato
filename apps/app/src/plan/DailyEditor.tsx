/** The daily-targets form (spec 023e AC21): one `PlanEdit` of kind `daily`. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { MACRO_KEYS, applyPlanEdit, toDraftDaily, validatePlanRules } from '@prato/domain';
import type { MacroKey, PlanWarningCode } from '@prato/domain';
import { FieldGroup, TextField } from '@/components/form';
import { NoticeBox } from '@/components/notice';
import { t } from '@/i18n';
import type { EditorContext } from './EditorFrame';
import { EditorSave } from './EditorSave';
import { buildDaily, metasFieldFor, toMetasForm, withTraining } from './editor-form';
import type { DayForm, DayKey, MacroField, MetasFieldKey, MetasForm } from './editor-form';
import { mapIssues } from './editor-issues';
import type { MappedIssues } from './editor-issues';

type Errors = MappedIssues<MetasFieldKey>;
type SetRef = (key: MetasFieldKey, el: HTMLElement | null) => void;

function MacroRow({
  day,
  macro,
  field,
  errors,
  setRef,
  onChange,
}: {
  day: DayKey;
  macro: MacroKey;
  field: MacroField;
  errors: Errors['fields'];
  setRef: SetRef;
  onChange: (next: MacroField) => void;
}) {
  const minKey: MetasFieldKey = `${day}.${macro}.min`;
  const maxKey: MetasFieldKey = `${day}.${macro}.max`;
  return (
    <FieldGroup legend={t(`screens.plan.editor.macroLabels.${macro}`)}>
      <div className="grid grid-cols-2 gap-3">
        <TextField
          label={t('screens.plan.editor.min')}
          inputMode="decimal"
          autoComplete="off"
          value={field.min}
          error={errors[minKey]}
          ref={(el) => {
            setRef(minKey, el);
          }}
          onChange={(e) => {
            onChange({ ...field, min: e.target.value });
          }}
        />
        <TextField
          label={t('screens.plan.editor.max')}
          inputMode="decimal"
          autoComplete="off"
          value={field.max}
          error={errors[maxKey]}
          ref={(el) => {
            setRef(maxKey, el);
          }}
          onChange={(e) => {
            onChange({ ...field, max: e.target.value });
          }}
        />
      </div>
      <label className="flex min-h-11 cursor-pointer items-center gap-3">
        <input
          type="checkbox"
          className="size-5 shrink-0"
          checked={field.estimated}
          onChange={(e) => {
            onChange({ ...field, estimated: e.target.checked });
          }}
        />
        <span>{t('screens.plan.editor.estimate')}</span>
      </label>
    </FieldGroup>
  );
}

function DaySection({
  day,
  title,
  form,
  errors,
  setRef,
  onChange,
}: {
  day: DayKey;
  title: string;
  form: DayForm;
  errors: Errors['fields'];
  setRef: SetRef;
  onChange: (next: DayForm) => void;
}) {
  return (
    <section aria-label={title} className="flex flex-col gap-4">
      <h2 className="text-xl">{title}</h2>
      {MACRO_KEYS.map((macro) => (
        <MacroRow
          key={macro}
          day={day}
          macro={macro}
          field={form[macro]}
          errors={errors}
          setRef={setRef}
          onChange={(next) => {
            onChange({ ...form, [macro]: next });
          }}
        />
      ))}
    </section>
  );
}

export function DailyEditor({ ctx }: { ctx: EditorContext }) {
  const [form, setForm] = useState<MetasForm>(() => toMetasForm(toDraftDaily(ctx.base.daily)));
  const [errors, setErrors] = useState<Errors | null>(null);
  const refs = useRef(new Map<MetasFieldKey, HTMLElement | null>());
  const formNotice = useRef<HTMLDivElement>(null);
  const setRef: SetRef = (key, el) => {
    refs.current.set(key, el);
  };

  const warnings = useMemo(() => {
    const built = buildDaily(form);
    if (built.notNumbers.length > 0) return [];
    const r = applyPlanEdit(ctx.base, { kind: 'daily', daily: built.daily });
    if (!r.ok) return [];
    const codes = validatePlanRules(r.value)
      .warnings.filter((w) => w.path.startsWith('daily'))
      .map((w) => w.code);
    return [...new Set<PlanWarningCode>(codes)];
  }, [form, ctx.base]);

  useEffect(() => {
    if (!errors) return;
    const first = [...refs.current.entries()].find(
      ([key, el]) => el && errors.fields[key] !== undefined,
    );
    if (first) first[1]?.focus();
    else if (errors.form) formNotice.current?.focus();
  }, [errors]);

  async function onSubmit(e: { preventDefault: () => void }) {
    e.preventDefault();
    if (ctx.pending || ctx.offline) return;
    const built = buildDaily(form);
    if (built.notNumbers.length > 0) {
      const fields: Errors['fields'] = {};
      for (const key of built.notNumbers) fields[key] = t('screens.plan.issues.notFinite');
      setErrors({ fields, form: false });
      return;
    }
    const issues = await ctx.save({ kind: 'daily', daily: built.daily });
    setErrors(issues ? mapIssues(issues, metasFieldFor) : null);
  }

  return (
    <form
      noValidate
      onSubmit={(e) => {
        void onSubmit(e);
      }}
      className="flex flex-col gap-5"
    >
      <p className="text-ink-muted">{t('screens.plan.editor.targetsHint')}</p>
      {errors?.form ? (
        <div ref={formNotice} role="alert" tabIndex={-1} className="focus:outline-none">
          <NoticeBox tone="danger">{t('screens.plan.editor.failed')}</NoticeBox>
        </div>
      ) : null}
      {warnings.map((code) => (
        <NoticeBox key={code} tone="info">
          {t(`screens.plan.warnings.${code}`)}
        </NoticeBox>
      ))}
      <DaySection
        day="rest"
        title={t('screens.plan.editor.restDay')}
        form={form.rest}
        errors={errors?.fields ?? {}}
        setRef={setRef}
        onChange={(rest) => {
          setForm({ ...form, rest });
        }}
      />
      <label className="flex min-h-11 cursor-pointer items-center gap-3">
        <input
          type="checkbox"
          className="size-5 shrink-0"
          checked={form.training !== null}
          onChange={(e) => {
            setForm(withTraining(form, e.target.checked));
          }}
        />
        <span className="font-semibold">{t('screens.plan.editor.training')}</span>
      </label>
      {form.training ? (
        <DaySection
          day="training"
          title={t('screens.plan.editor.trainingDay')}
          form={form.training}
          errors={errors?.fields ?? {}}
          setRef={setRef}
          onChange={(training) => {
            setForm({ ...form, training });
          }}
        />
      ) : null}
      <EditorSave pending={ctx.pending} offline={ctx.offline} />
    </form>
  );
}
