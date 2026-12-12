import { validateMeasurement } from '@prato/domain';
import type { IsoDate } from '@prato/domain';
import { useState } from 'react';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button, TextField } from '@/components/form';
import { t } from '@/i18n';
import type { ApiIssue, BodyEntry, MeasurementInput } from './api';
import { errorFor, issueMessage, parseDecimal } from './issues';

export interface MeasurementValue {
  date: string;
  input: MeasurementInput;
}

const text = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));

/**
 * One dated entry (spec 025b2). Validated here with the domain's `validateMeasurement` for fast
 * feedback; the server validates again and its issues are shown the same way.
 */
export function MeasurementForm({
  entry,
  today,
  saving,
  serverIssues,
  onSubmit,
  onCancel,
}: {
  entry: BodyEntry | null;
  today: IsoDate;
  saving: boolean;
  serverIssues: readonly ApiIssue[];
  onSubmit: (v: MeasurementValue) => void;
  onCancel: () => void;
}) {
  const [date, setDate] = useState<string>(entry?.date ?? today);
  const [weight, setWeight] = useState(text(entry?.weightKg));
  const [bodyFat, setBodyFat] = useState(text(entry?.bodyFatPct));
  const [waist, setWaist] = useState(text(entry?.waistCm));
  const [local, setLocal] = useState<readonly ApiIssue[]>([]);
  const issues = [...local, ...serverIssues];

  function submit() {
    const values = {
      weightKg: parseDecimal(weight),
      bodyFatPct: parseDecimal(bodyFat),
      waistCm: parseDecimal(waist),
    };
    const input: MeasurementInput = {};
    for (const [k, v] of Object.entries(values) as [keyof MeasurementInput, number | undefined][]) {
      if (v !== undefined) input[k] = v;
    }
    const r = validateMeasurement({ date, ...input }, today);
    if (!r.ok) {
      setLocal(r.issues ?? []);
      return;
    }
    setLocal([]);
    onSubmit({ date, input });
  }

  const whole = issues.find((i) => i.path === '');
  return (
    <form
      noValidate
      aria-label={t(
        entry
          ? 'screens.body.measurements.formTitleEdit'
          : 'screens.body.measurements.formTitleNew',
      )}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="flex flex-col gap-4 rounded-input border border-line bg-surface p-3"
    >
      <h2 className="text-xl">
        {t(
          entry
            ? 'screens.body.measurements.formTitleEdit'
            : 'screens.body.measurements.formTitleNew',
        )}
      </h2>
      <TextField
        type="date"
        label={t('screens.body.measurements.date')}
        value={date}
        max={today}
        disabled={entry !== null}
        onChange={(e) => {
          setDate(e.target.value);
        }}
        error={errorFor(issues, 'date')}
      />
      <TextField
        label={t('screens.body.measurements.weight')}
        inputMode="decimal"
        value={weight}
        onChange={(e) => {
          setWeight(e.target.value);
        }}
        error={errorFor(issues, 'weightKg')}
      />
      <TextField
        label={t('screens.body.measurements.bodyFat')}
        hint={t('screens.body.measurements.optionalHint')}
        inputMode="decimal"
        value={bodyFat}
        onChange={(e) => {
          setBodyFat(e.target.value);
        }}
        error={errorFor(issues, 'bodyFatPct')}
      />
      <TextField
        label={t('screens.body.measurements.waist')}
        hint={t('screens.body.measurements.optionalHint')}
        inputMode="decimal"
        value={waist}
        onChange={(e) => {
          setWaist(e.target.value);
        }}
        error={errorFor(issues, 'waistCm')}
      />
      {whole ? (
        <p role="alert" className="font-medium text-danger">
          {issueMessage(whole)}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" aria-disabled={saving || undefined}>
          {saving ? t('screens.body.measurements.saving') : t('screens.body.measurements.save')}
        </Button>
        <Button className={nativeNeutralButtonClass} onClick={onCancel}>
          {t('screens.body.measurements.cancel')}
        </Button>
      </div>
    </form>
  );
}
