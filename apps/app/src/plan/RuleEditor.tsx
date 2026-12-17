/** The rule form (spec 023g AC24): one `PlanEdit` of kind `rule`; ids are `rN`, never shown. */
import { useEffect, useRef, useState } from 'react';
import { SelectField, TextAreaField, TextField } from '@/components/form';
import { NoticeBox } from '@/components/notice';
import { t } from '@/i18n';
import type { EditorContext } from './EditorFrame';
import { EditorSave } from './EditorSave';
import { mapIssues } from './editor-issues';
import type { MappedIssues } from './editor-issues';
import { buildRule, newRuleForm, nextRuleId, ruleFieldFor, toRuleForm } from './item-form';
import type { RuleFieldKey, RuleForm } from './item-form';
import { RemoveItem } from './RemoveItem';

type Errors = MappedIssues<RuleFieldKey>;

export function RuleEditor({ ctx, index }: { ctx: EditorContext; index: number | null }) {
  const existing = index === null ? undefined : ctx.base.rules[index];
  const [form, setForm] = useState<RuleForm>(() =>
    existing ? toRuleForm(existing) : newRuleForm(ctx.base.groups[0]?.id ?? ''),
  );
  const [errors, setErrors] = useState<Errors | null>(null);
  const [removeFailed, setRemoveFailed] = useState(false);
  const refs = useRef(new Map<RuleFieldKey, HTMLElement | null>());
  const formNotice = useRef<HTMLDivElement>(null);
  const setRef = (key: RuleFieldKey, el: HTMLElement | null) => {
    refs.current.set(key, el);
  };

  useEffect(() => {
    if (!errors) return;
    const first = [...refs.current.entries()].find(
      ([key, el]) => el && errors.fields[key] !== undefined,
    );
    if (first) first[1]?.focus();
    else if (errors.form) formNotice.current?.focus();
  }, [errors]);

  const fields = errors?.fields ?? {};
  const patch = (p: Partial<RuleForm>) => {
    setForm({ ...form, ...p });
  };

  async function onSubmit(e: { preventDefault: () => void }) {
    e.preventDefault();
    if (ctx.pending || ctx.offline) return;
    setRemoveFailed(false);
    const id = existing?.id ?? nextRuleId(ctx.base.rules);
    const built = buildRule(form, id);
    if (built.notWhole.length > 0) {
      const f: Errors['fields'] = {};
      for (const key of built.notWhole) f[key] = t('screens.plan.editor.rule.wholeNumber');
      setErrors({ fields: f, form: false });
      return;
    }
    const at = index ?? ctx.base.rules.length;
    const issues = await ctx.save({ kind: 'rule', index, item: built.rule });
    setErrors(issues ? mapIssues(issues, (p) => ruleFieldFor(p, at)) : null);
  }

  async function remove() {
    if (index === null) return;
    setErrors(null);
    const issues = await ctx.save({ kind: 'rule', index, item: null });
    setRemoveFailed(issues !== null);
  }

  const isCount = form.kind === 'count';
  return (
    <form
      noValidate
      onSubmit={(e) => {
        void onSubmit(e);
      }}
      className="flex flex-col gap-5"
    >
      {errors?.form || removeFailed ? (
        <div ref={formNotice} role="alert" tabIndex={-1} className="focus:outline-none">
          <NoticeBox tone="danger">{t('screens.plan.editor.failed')}</NoticeBox>
        </div>
      ) : null}
      <SelectField
        label={t('screens.plan.editor.rule.kind')}
        value={form.kind}
        onChange={(e) => {
          patch({ kind: e.target.value === 'note' ? 'note' : 'count' });
        }}
      >
        <option value="count">{t('screens.plan.editor.rule.count')}</option>
        <option value="note">{t('screens.plan.editor.rule.note')}</option>
      </SelectField>
      {isCount ? (
        <>
          {form.subjectType === 'tag' ? (
            <p className="font-semibold">
              {t('screens.plan.editor.rule.tag', { id: form.subjectId })}
            </p>
          ) : (
            <SelectField
              label={t('screens.plan.editor.rule.subject')}
              value={form.subjectId}
              error={fields.subject}
              ref={(el) => {
                setRef('subject', el);
              }}
              onChange={(e) => {
                patch({ subjectId: e.target.value });
              }}
            >
              {ctx.base.groups.some((g) => g.id === form.subjectId) ? null : (
                <option value={form.subjectId}>{t('screens.plan.editor.rule.chooseGroup')}</option>
              )}
              {ctx.base.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </SelectField>
          )}
          <SelectField
            label={t('screens.plan.editor.rule.per')}
            value={form.per}
            error={fields.per}
            ref={(el) => {
              setRef('per', el);
            }}
            onChange={(e) => {
              patch({ per: e.target.value === 'week' ? 'week' : 'day' });
            }}
          >
            <option value="day">{t('screens.plan.editor.rule.perDay')}</option>
            <option value="week">{t('screens.plan.editor.rule.perWeek')}</option>
          </SelectField>
          <div className="grid grid-cols-2 gap-3">
            <TextField
              label={t('screens.plan.editor.rule.min')}
              inputMode="numeric"
              autoComplete="off"
              value={form.min}
              error={fields.min}
              ref={(el) => {
                setRef('min', el);
              }}
              onChange={(e) => {
                patch({ min: e.target.value });
              }}
            />
            <TextField
              label={t('screens.plan.editor.rule.max')}
              inputMode="numeric"
              autoComplete="off"
              value={form.max}
              error={fields.max}
              ref={(el) => {
                setRef('max', el);
              }}
              onChange={(e) => {
                patch({ max: e.target.value });
              }}
            />
          </div>
        </>
      ) : null}
      <TextAreaField
        label={t('screens.plan.editor.rule.text')}
        rows={3}
        value={form.text}
        error={fields.text}
        ref={(el) => {
          setRef('text', el);
        }}
        onChange={(e) => {
          patch({ text: e.target.value });
        }}
      />
      <EditorSave pending={ctx.pending} offline={ctx.offline} />
      {existing ? (
        <RemoveItem
          trigger={t('screens.plan.editor.rule.remove')}
          title={t('screens.plan.editor.rule.removeTitle')}
          body={t('screens.plan.editor.rule.removeBody')}
          confirm={t('screens.plan.editor.rule.removeConfirm')}
          cancel={t('screens.plan.editor.rule.removeCancel')}
          disabled={ctx.pending || ctx.offline}
          onRemove={() => {
            void remove();
          }}
        />
      ) : null}
    </form>
  );
}
