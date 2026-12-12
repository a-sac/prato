import { FieldGroup, TextField } from '@/components/form';
import { t } from '@/i18n';
import type { MacroKey } from '@prato/domain';
import type { MacroField } from './editor-form';

/** One macro's min, max and estimate flag; `minKey`/`maxKey` name its fields for errors and focus. */
export function MacroRow<K extends string>({
  minKey,
  maxKey,
  macro,
  field,
  errors,
  setRef,
  onChange,
}: {
  minKey: K;
  maxKey: K;
  macro: MacroKey;
  field: MacroField;
  errors: Partial<Record<K, string>>;
  setRef: (key: K, el: HTMLElement | null) => void;
  onChange: (next: MacroField) => void;
}) {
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
