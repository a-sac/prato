/** The group form (spec 023g AC24): one `PlanEdit` of kind `group`; the id is never shown. */
import { useEffect, useRef, useState } from 'react';
import { FieldError, FieldGroup, TextField } from '@/components/form';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button } from '@/components/form';
import { NoticeBox } from '@/components/notice';
import { t } from '@/i18n';
import type { EditorContext } from './EditorFrame';
import { EditorSave } from './EditorSave';
import { issueMessage, mapIssues } from './editor-issues';
import type { MappedIssues } from './editor-issues';
import {
  buildGroup,
  emptyRow,
  groupFieldFor,
  rowKey,
  newGroupForm,
  toGroupForm,
  uniqueSlug,
} from './item-form';
import type { GroupFieldKey, GroupForm } from './item-form';
import { RemoveItem } from './RemoveItem';

type Errors = MappedIssues<GroupFieldKey>;

export function GroupEditor({ ctx, index }: { ctx: EditorContext; index: number | null }) {
  const existing = index === null ? undefined : ctx.base.groups[index];
  const [form, setForm] = useState<GroupForm>(() =>
    existing ? toGroupForm(existing) : newGroupForm(),
  );
  const [errors, setErrors] = useState<Errors | null>(null);
  const [removeIssue, setRemoveIssue] = useState<string | null>(null);
  const refs = useRef(new Map<GroupFieldKey, HTMLElement | null>());
  const formNotice = useRef<HTMLDivElement>(null);
  const setRef = (key: GroupFieldKey, el: HTMLElement | null) => {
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
  const setRow = (i: number, patch: Partial<GroupForm['rows'][number]>) => {
    setForm({ ...form, rows: form.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  };

  async function onSubmit(e: { preventDefault: () => void }) {
    e.preventDefault();
    if (ctx.pending || ctx.offline) return;
    setRemoveIssue(null);
    const id =
      existing?.id ??
      uniqueSlug(
        form.name,
        ctx.base.groups.map((g) => g.id),
      );
    const built = buildGroup(form, id);
    if (built.notNumbers.length > 0) {
      const f: Errors['fields'] = {};
      for (const key of built.notNumbers) f[key] = t('screens.plan.issues.notFinite');
      setErrors({ fields: f, form: false });
      return;
    }
    const at = index ?? ctx.base.groups.length;
    const issues = await ctx.save({ kind: 'group', index, item: built.group });
    setErrors(issues ? mapIssues(issues, (p) => groupFieldFor(p, at)) : null);
  }

  async function remove() {
    if (index === null) return;
    setErrors(null);
    const issues = await ctx.save({ kind: 'group', index, item: null });
    if (!issues) return;
    const used = issues.find((i) => i.code === 'unknownGroup');
    setRemoveIssue(
      used
        ? (issueMessage(used, { removingGroup: true }) ?? t('screens.plan.editor.failed'))
        : t('screens.plan.editor.failed'),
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
      {removeIssue ? (
        <div role="alert">
          <NoticeBox tone="danger">{removeIssue}</NoticeBox>
        </div>
      ) : null}
      <TextField
        label={t('screens.plan.editor.group.name')}
        autoComplete="off"
        value={form.name}
        error={fields.name}
        ref={(el) => {
          setRef('name', el);
        }}
        onChange={(e) => {
          setForm({ ...form, name: e.target.value });
        }}
      />
      {form.rows.map((row, i) => (
        <FieldGroup key={row.key} legend={t('screens.plan.editor.group.equivalent', { n: i + 1 })}>
          <TextField
            label={t('screens.plan.editor.group.food')}
            autoComplete="off"
            value={row.food}
            error={fields[rowKey(i, 'food')]}
            ref={(el) => {
              setRef(rowKey(i, 'food'), el);
            }}
            onChange={(e) => {
              setRow(i, { food: e.target.value });
            }}
          />
          <div className="grid grid-cols-2 gap-3">
            <TextField
              label={t('screens.plan.editor.group.grams')}
              inputMode="decimal"
              autoComplete="off"
              value={row.grams}
              error={fields[rowKey(i, 'grams')]}
              ref={(el) => {
                setRef(rowKey(i, 'grams'), el);
              }}
              onChange={(e) => {
                setRow(i, { grams: e.target.value });
              }}
            />
            <TextField
              label={t('screens.plan.editor.group.measure')}
              autoComplete="off"
              value={row.measure}
              error={fields[rowKey(i, 'measure')]}
              ref={(el) => {
                setRef(rowKey(i, 'measure'), el);
              }}
              onChange={(e) => {
                setRow(i, { measure: e.target.value });
              }}
            />
          </div>
          <Button
            className={`self-start ${nativeNeutralButtonClass}`}
            aria-label={t('screens.plan.editor.group.removeRow', { n: i + 1 })}
            onClick={() => {
              setErrors(null);
              setForm({ ...form, rows: form.rows.filter((_, j) => j !== i) });
            }}
          >
            {t('screens.plan.editor.remove')}
          </Button>
        </FieldGroup>
      ))}
      <div className="flex flex-col gap-1.5">
        <Button
          className={`self-start ${nativeNeutralButtonClass}`}
          aria-describedby={fields.rows ? 'group-rows-error' : undefined}
          ref={(el: HTMLButtonElement | null) => {
            setRef('rows', el);
          }}
          onClick={() => {
            setForm({
              ...form,
              rows: [...form.rows, emptyRow(form.nextKey)],
              nextKey: form.nextKey + 1,
            });
          }}
        >
          {t('screens.plan.editor.group.add')}
        </Button>
        <FieldError id="group-rows-error" error={fields.rows} />
      </div>
      <EditorSave pending={ctx.pending} offline={ctx.offline} />
      {existing ? (
        <RemoveItem
          trigger={t('screens.plan.editor.group.remove')}
          title={t('screens.plan.editor.group.removeTitle')}
          body={t('screens.plan.editor.group.removeBody')}
          confirm={t('screens.plan.editor.group.removeConfirm')}
          cancel={t('screens.plan.editor.group.removeCancel')}
          disabled={ctx.pending || ctx.offline}
          onRemove={() => {
            void remove();
          }}
        />
      ) : null}
    </form>
  );
}
