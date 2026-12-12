import { DOSE_UNITS, SLOT_ORDER, validateSupplementSpec } from '@prato/domain';
import type {
  DoseUnit,
  Frequency,
  SlotKind,
  SupplementSource,
  SupplementSpec,
  Timing,
} from '@prato/domain';
import { useEffect, useId, useRef, useState } from 'react';
import { ChoiceChip } from '@/components/choice-chip';
import { Button, FieldGroup, SelectField, TextAreaField, TextField } from '@/components/form';
import { Notice } from '@/components/notice';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import type { ApiIssue, SupplementItem } from './api';
import { weekdayShort } from './labels';

const TIMINGS: readonly Timing[] = [
  'wakeUp',
  'withMeal',
  'preWorkout',
  'postWorkout',
  'bedtime',
  'anytime',
];
const MEAL_SLOTS: readonly SlotKind[] = SLOT_ORDER.filter(
  (s) => s !== 'preWorkout' && s !== 'postWorkout',
);
const FREQUENCIES = ['daily', 'trainingDays', 'restDays', 'asNeeded', 'weekdays'] as const;
const SOURCES: readonly SupplementSource[] = ['dietitian', 'otherProfessional', 'self'];

type Errors = Partial<Record<'name' | 'dose' | 'notes' | 'frequency' | 'form', MessageKey>>;

/** Maps issue codes and paths (domain or server) to one pt-PT message per field. Never raw text. */
export function errorsFor(issues: readonly ApiIssue[]): Errors {
  const out: Errors = {};
  for (const i of issues) {
    if (i.code === 'duplicateName') out.name ??= 'screens.supplements.errors.nameTaken';
    else if (i.code === 'tooMany') out.form ??= 'screens.supplements.errors.tooMany';
    else if (i.path.endsWith('name')) {
      out.name ??=
        i.code === 'blank'
          ? 'screens.supplements.errors.nameRequired'
          : 'screens.supplements.errors.nameInvalid';
    } else if (i.path.includes('dose')) out.dose ??= 'screens.supplements.errors.doseInvalid';
    else if (i.path.endsWith('notes')) out.notes ??= 'screens.supplements.errors.notesInvalid';
    else if (i.path.includes('frequency')) {
      out.frequency ??= 'screens.supplements.errors.weekdaysRequired';
    } else out.form ??= 'screens.supplements.errors.other';
  }
  if (issues.length > 0 && Object.keys(out).length === 0) {
    out.form = 'screens.supplements.errors.other';
  }
  return out;
}

export interface FormValue {
  spec: SupplementSpec;
  source: SupplementSource;
}

/**
 * Add/edit form (spec 025g). The boundary trims name and notes, then the domain validator gives
 * the same field errors as the server would; the server still validates everything.
 */
export function SupplementForm({
  item,
  saving,
  serverIssues,
  onSubmit,
  onCancel,
}: {
  item: SupplementItem | null;
  saving: boolean;
  serverIssues: readonly ApiIssue[];
  onSubmit: (value: FormValue) => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);

  const spec = item?.spec;
  const [name, setName] = useState(spec?.name ?? '');
  const [amount, setAmount] = useState(
    spec?.dose ? String(spec.dose.amount).replace('.', ',') : '',
  );
  const [unit, setUnit] = useState<DoseUnit | ''>(spec?.dose?.unit ?? '');
  const [at, setAt] = useState<Timing>(spec?.timing.at ?? 'anytime');
  const [slot, setSlot] = useState<SlotKind>(spec?.timing.slot ?? 'breakfast');
  const [kind, setKind] = useState<(typeof FREQUENCIES)[number]>(spec?.frequency.kind ?? 'daily');
  const [days, setDays] = useState<number[]>(
    spec?.frequency.kind === 'weekdays' ? [...spec.frequency.days] : [],
  );
  const [source, setSource] = useState<SupplementSource>(item?.source ?? 'self');
  const [notes, setNotes] = useState(spec?.notes ?? '');
  const [local, setLocal] = useState<Errors>({});
  const errors: Errors = { ...errorsFor(serverIssues), ...local };

  function submit(e: React.SyntheticEvent) {
    e.preventDefault();
    if (saving) return;
    const amountNum = Number(amount.trim().replace(',', '.'));
    const hasDose = amount.trim() !== '' || unit !== '';
    const frequency: Frequency =
      kind === 'weekdays' ? { kind, days: [...days].sort((a, b) => a - b) } : { kind };
    const candidate = {
      name: name.trim(),
      ...(hasDose
        ? { dose: { amount: amount.trim() === '' ? Number.NaN : amountNum, unit: unit || 'g' } }
        : {}),
      timing: at === 'withMeal' ? { at, slot } : { at },
      frequency,
      ...(notes.trim() === '' ? {} : { notes: notes.trim() }),
    };
    const r = validateSupplementSpec(candidate);
    const issues = r.ok ? [] : [...(r.issues ?? [])];
    if (hasDose && (amount.trim() === '' || unit === '')) {
      issues.push({ code: 'blank', path: 'dose' });
    }
    if (issues.length > 0 || !r.ok) {
      setLocal(errorsFor(issues));
      return;
    }
    setLocal({});
    onSubmit({ spec: r.value, source });
  }

  const opt = (key: string, label: string) => (
    <option key={key} value={key}>
      {label}
    </option>
  );

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-labelledby={titleId}
      className="flex flex-col gap-4 rounded-input border border-line bg-surface p-3"
    >
      <h2 id={titleId} ref={heading} tabIndex={-1} className="text-xl focus:outline-none">
        {t(item ? 'screens.supplements.form.editTitle' : 'screens.supplements.form.addTitle')}
      </h2>
      <TextField
        label={t('screens.supplements.form.name')}
        hint={t('screens.supplements.form.nameHint')}
        value={name}
        onChange={(e) => {
          setName(e.target.value);
        }}
        error={errors.name ? t(errors.name) : undefined}
        autoComplete="off"
      />
      <div className="grid grid-cols-2 gap-3">
        <TextField
          label={t('screens.supplements.form.dose')}
          hint={t('screens.supplements.form.doseHint')}
          inputMode="decimal"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
          }}
          error={errors.dose ? t(errors.dose) : undefined}
          autoComplete="off"
        />
        <SelectField
          label={t('screens.supplements.form.unit')}
          value={unit}
          onChange={(e) => {
            setUnit(e.target.value as DoseUnit | '');
          }}
        >
          {opt('', t('screens.supplements.form.noUnit'))}
          {DOSE_UNITS.map((u) => opt(u, t(`screens.supplements.unitsMany.${u}`)))}
        </SelectField>
      </div>
      <SelectField
        label={t('screens.supplements.form.timing')}
        value={at}
        onChange={(e) => {
          setAt(e.target.value as Timing);
        }}
      >
        {TIMINGS.map((x) => opt(x, t(`screens.supplements.timing.${x}`)))}
      </SelectField>
      {at === 'withMeal' ? (
        <SelectField
          label={t('screens.supplements.form.slot')}
          value={slot}
          onChange={(e) => {
            setSlot(e.target.value as SlotKind);
          }}
        >
          {MEAL_SLOTS.map((s) => opt(s, t(`screens.supplements.slots.${s}` as MessageKey)))}
        </SelectField>
      ) : null}
      <SelectField
        label={t('screens.supplements.form.frequency')}
        value={kind}
        onChange={(e) => {
          setKind(e.target.value as (typeof FREQUENCIES)[number]);
        }}
        error={kind !== 'weekdays' && errors.frequency ? t(errors.frequency) : undefined}
      >
        {FREQUENCIES.map((k) => opt(k, t(`screens.supplements.frequency.${k}`)))}
      </SelectField>
      {kind === 'weekdays' ? (
        <FieldGroup
          legend={t('screens.supplements.form.weekdays')}
          error={errors.frequency ? t(errors.frequency) : undefined}
        >
          <div className="flex flex-wrap gap-2">
            {[0, 1, 2, 3, 4, 5, 6].map((d) => (
              <ChoiceChip
                key={d}
                type="checkbox"
                label={weekdayShort(d)}
                checked={days.includes(d)}
                onChange={(e) => {
                  setDays((cur) => (e.target.checked ? [...cur, d] : cur.filter((x) => x !== d)));
                }}
              />
            ))}
          </div>
        </FieldGroup>
      ) : null}
      <FieldGroup legend={t('screens.supplements.source.label')}>
        <div className="flex flex-col gap-2">
          {SOURCES.map((s) => (
            <ChoiceChip
              key={s}
              type="radio"
              name="source"
              label={t(`screens.supplements.source.${s}`)}
              checked={source === s}
              onChange={() => {
                setSource(s);
              }}
              className="justify-start"
            />
          ))}
        </div>
      </FieldGroup>
      <TextAreaField
        label={t('screens.supplements.form.notes')}
        hint={t('screens.supplements.form.notesHint')}
        rows={2}
        value={notes}
        onChange={(e) => {
          setNotes(e.target.value);
        }}
        error={errors.notes ? t(errors.notes) : undefined}
      />
      <Notice tone="danger">{errors.form ? t(errors.form) : null}</Notice>
      <div className="flex flex-wrap gap-3">
        <Button type="submit" aria-disabled={saving || undefined}>
          {t(saving ? 'screens.supplements.form.saving' : 'screens.supplements.form.save')}
        </Button>
        <Button onClick={onCancel} className={nativeNeutralButtonClass}>
          {t('screens.supplements.form.cancel')}
        </Button>
      </div>
    </form>
  );
}
