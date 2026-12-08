import { EQUIPMENT, RECIPE_TAGS } from '@prato/domain';
import type { Equipment, RecipeTag } from '@prato/domain';
import { ChoiceChip } from '@/components/choice-chip';
import { FieldGroup, TextAreaField, TextField } from '@/components/form';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import type { RecipeForm } from './editor-form.ts';
import type { FieldId } from './editor-issues.ts';
import { labelEquipment, labelTag } from './format.ts';

const m = (key: string) => t(`screens.recipes.editor.${key}` as MessageKey);
const chips = 'flex flex-wrap gap-2';

interface Props {
  form: RecipeForm;
  patch: (p: Partial<RecipeForm>, id?: FieldId) => void;
  err: (id: FieldId) => string | undefined;
}

const toggle = <T extends string>(list: readonly T[], item: T, on: boolean): T[] =>
  on ? [...list, item] : list.filter((x) => x !== item);

/** Equipamento and Etiquetas (spec 026f AC3, AC4). `breakfast` and `snack` live under Refeições. */
export function EquipmentTagsFields({ form, patch, err }: Props) {
  return (
    <>
      <FieldGroup legend={m('equipment')} hint={m('equipmentHint')} error={err('equipment')}>
        <div className={chips}>
          {EQUIPMENT.map((item: Equipment, i) => (
            <ChoiceChip
              key={item}
              data-field={i === 0 ? 'equipment' : undefined}
              type="checkbox"
              label={labelEquipment(item)}
              checked={form.equipment.includes(item)}
              onChange={(e) => {
                patch({ equipment: toggle(form.equipment, item, e.target.checked) }, 'equipment');
              }}
            />
          ))}
        </div>
      </FieldGroup>
      <FieldGroup legend={m('tags')} hint={m('tagsHint')} error={err('tags')}>
        <div className={chips}>
          {RECIPE_TAGS.filter((x) => x !== 'breakfast' && x !== 'snack').map(
            (tag: RecipeTag, i) => (
              <ChoiceChip
                key={tag}
                data-field={i === 0 ? 'tags' : undefined}
                type="checkbox"
                label={labelTag(tag)}
                checked={form.tags.includes(tag)}
                onChange={(e) => {
                  patch({ tags: toggle(form.tags, tag, e.target.checked) }, 'tags');
                }}
              />
            ),
          )}
        </div>
      </FieldGroup>
    </>
  );
}

/** Notas and Fonte (spec 026f AC8, AC9). */
export function NotesSourceFields({ form, patch, err }: Props) {
  return (
    <>
      <TextAreaField
        data-field="notes"
        label={m('notes')}
        hint={m('notesHint')}
        rows={3}
        value={form.notes}
        onChange={(e) => {
          patch({ notes: e.target.value }, 'notes');
        }}
        error={err('notes')}
      />
      <FieldGroup legend={m('source.title')} hint={m('source.hint')}>
        <TextField
          data-field="source.label"
          label={m('source.label')}
          autoComplete="off"
          value={form.sourceLabel}
          onChange={(e) => {
            patch({ sourceLabel: e.target.value }, 'source.label');
          }}
          error={err('source.label')}
        />
        <TextField
          data-field="source.url"
          className="mt-3"
          label={m('source.url')}
          hint={m('source.urlHint')}
          type="url"
          inputMode="url"
          autoComplete="off"
          value={form.sourceUrl}
          onChange={(e) => {
            patch({ sourceUrl: e.target.value }, 'source.url');
          }}
          error={err('source.url')}
        />
      </FieldGroup>
    </>
  );
}
