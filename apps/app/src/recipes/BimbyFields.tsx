import { SwitchField, TextField } from '@/components/form';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import type { RecipeForm, StepRow } from './editor-form.ts';
import type { FieldId } from './editor-issues.ts';
import { StepsField } from './StepsField.tsx';

const m = (key: string, vars?: Record<string, string | number>) =>
  t(`screens.recipes.editor.${key}` as MessageKey, vars);

/**
 * "Tem versão Bimby" (spec 026g): a native switch that opens the Bimby times and steps. Off keeps
 * what was typed but the document omits `bimby`; on starts empty, never copied from the main steps.
 */
export function BimbyFields({
  form,
  patch,
  setSteps,
  errors,
  clear,
  dropErrors,
  requestFocus,
}: {
  form: RecipeForm;
  patch: (p: Partial<RecipeForm>, id?: FieldId) => void;
  setSteps: (update: (prev: StepRow[]) => StepRow[]) => void;
  errors: Readonly<Record<string, string>>;
  clear: (id: FieldId) => void;
  dropErrors: (match: (id: string) => boolean) => void;
  requestFocus: (id: FieldId) => void;
}) {
  return (
    <>
      <SwitchField
        label={m('bimby.switch')}
        description={m('bimby.switchHint')}
        checked={form.bimbyOn}
        pending={false}
        onCheckedChange={(on) => {
          patch({ bimbyOn: on });
          if (!on) dropErrors((k) => k.startsWith('bstep:') || k.startsWith('bimby.'));
        }}
      />
      {form.bimbyOn ? (
        <>
          <div className="flex flex-wrap gap-x-4 gap-y-6">
            <TextField
              data-field="bimby.totalMinutes"
              className="min-w-40 flex-1"
              label={m('bimby.totalMinutes')}
              hint={m('totalMinutesHint')}
              name="recipe-bimby-total"
              inputMode="numeric"
              autoComplete="off"
              value={form.bimbyTotal}
              onChange={(e) => {
                patch({ bimbyTotal: e.target.value }, 'bimby.totalMinutes');
              }}
              error={errors['bimby.totalMinutes']}
            />
            <TextField
              data-field="bimby.activeMinutes"
              className="min-w-40 flex-1"
              label={m('bimby.activeMinutes')}
              hint={m('activeMinutesHint')}
              name="recipe-bimby-active"
              inputMode="numeric"
              autoComplete="off"
              value={form.bimbyActive}
              onChange={(e) => {
                patch({ bimbyActive: e.target.value }, 'bimby.activeMinutes');
              }}
              error={errors['bimby.activeMinutes']}
            />
          </div>
          <StepsField
            headingId="recipe-bimby-steps"
            title={t('screens.recipes.steps.bimby')}
            steps={form.bimbySteps}
            prefix="bstep"
            idPrefix="b"
            errors={errors}
            stepLabel={(n) => m('bimby.step', { n })}
            upLabel={(n) => m('bimby.upLabel', { n })}
            downLabel={(n) => m('bimby.downLabel', { n })}
            addLabel={m('bimby.add')}
            removeLabel={m('bimby.remove')}
            onChange={setSteps}
            onEdit={clear}
            onRemoved={(id) => {
              dropErrors((k) => k === id);
            }}
            requestFocus={requestFocus}
          />
        </>
      ) : null}
    </>
  );
}
