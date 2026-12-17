/** The general form (spec 023e AC21): tolerance and notes, one `PlanEdit` of kind `general`. */
import { useEffect, useRef, useState } from 'react';
import { TextAreaField, TextField } from '@/components/form';
import { NoticeBox } from '@/components/notice';
import { t } from '@/i18n';
import type { EditorContext } from './EditorFrame';
import { EditorSave } from './EditorSave';
import { buildGeneral, generalFieldFor, toGeneralForm } from './editor-form';
import type { GeneralFieldKey, GeneralForm } from './editor-form';
import { mapIssues } from './editor-issues';
import type { MappedIssues } from './editor-issues';

type Errors = MappedIssues<GeneralFieldKey>;

export function GeneralEditor({ ctx }: { ctx: EditorContext }) {
  const [form, setForm] = useState<GeneralForm>(() => toGeneralForm(ctx.base));
  const [errors, setErrors] = useState<Errors | null>(null);
  const tolerance = useRef<HTMLInputElement>(null);
  const notes = useRef<HTMLTextAreaElement>(null);
  const formNotice = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!errors) return;
    if (errors.fields.tolerance !== undefined) tolerance.current?.focus();
    else if (errors.fields.notes !== undefined) notes.current?.focus();
    else if (errors.form) formNotice.current?.focus();
  }, [errors]);

  async function onSubmit(e: { preventDefault: () => void }) {
    e.preventDefault();
    if (ctx.pending || ctx.offline) return;
    const built = buildGeneral(form);
    if (built.notNumbers.length > 0) {
      setErrors({ fields: { tolerance: t('screens.plan.issues.notFinite') }, form: false });
      return;
    }
    const issues = await ctx.save({
      kind: 'general',
      tolerancePct: built.tolerancePct,
      notes: built.notes,
    });
    setErrors(
      issues ? mapIssues(issues, generalFieldFor, (f) => (f === 'tolerance' ? 100 : 1)) : null,
    );
  }

  return (
    <form
      noValidate
      onSubmit={(e) => {
        void onSubmit(e);
      }}
      className="flex flex-col gap-5"
    >
      {errors?.form ? (
        <div ref={formNotice} role="alert" tabIndex={-1} className="focus:outline-none">
          <NoticeBox tone="danger">{t('screens.plan.editor.failed')}</NoticeBox>
        </div>
      ) : null}
      <TextField
        label={t('screens.plan.editor.tolerance')}
        hint={t('screens.plan.editor.toleranceHint')}
        inputMode="decimal"
        autoComplete="off"
        value={form.tolerance}
        error={errors?.fields.tolerance}
        ref={tolerance}
        onChange={(e) => {
          setForm({ ...form, tolerance: e.target.value });
        }}
      />
      <TextAreaField
        label={t('screens.plan.editor.notes')}
        rows={6}
        value={form.notes}
        error={errors?.fields.notes}
        ref={notes}
        onChange={(e) => {
          setForm({ ...form, notes: e.target.value });
        }}
      />
      <EditorSave pending={ctx.pending} offline={ctx.offline} />
    </form>
  );
}
