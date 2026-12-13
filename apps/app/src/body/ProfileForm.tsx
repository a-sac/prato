import {
  DAILY_ACTIVITIES,
  ESTIMATE_BOUNDS,
  ESTIMATE_GOALS,
  INTENSITIES,
  SESSION_KINDS,
  SEXES,
  GOAL_SPORT_CONTEXT_MAX,
  validateEstimateProfile,
} from '@prato/domain';
import type { DailyActivity, EstimateGoal, IsoDate, Sex } from '@prato/domain';
import { Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button, FieldGroup, SelectField, TextField } from '@/components/form';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import type { ApiIssue, BodyProfile } from './api';
import { errorFor, issueMessage, parseDecimal } from './issues';

interface SessionDraft {
  kind: string;
  minutes: string;
  intensity: string;
}

const GOAL_KEY: Record<EstimateGoal, MessageKey> = {
  muscleGain: 'screens.body.estimates.form.goalMuscleGain',
  recomposition: 'screens.body.estimates.form.goalRecomposition',
  performance: 'screens.body.estimates.form.goalPerformance',
  maintenance: 'screens.body.estimates.form.goalMaintenance',
};
const SEX_KEY: Record<Sex, MessageKey> = {
  female: 'screens.body.estimates.form.sexFemale',
  male: 'screens.body.estimates.form.sexMale',
};
const ACTIVITY_KEY: Record<DailyActivity, MessageKey> = {
  seated: 'screens.body.estimates.form.activitySeated',
  mixed: 'screens.body.estimates.form.activityMixed',
  onFeet: 'screens.body.estimates.form.activityOnFeet',
};
const KIND_KEY: Record<(typeof SESSION_KINDS)[number], MessageKey> = {
  crossfit: 'screens.body.estimates.form.kindCrossfit',
  strength: 'screens.body.estimates.form.kindStrength',
  run: 'screens.body.estimates.form.kindRun',
  teamSport: 'screens.body.estimates.form.kindTeamSport',
  other: 'screens.body.estimates.form.kindOther',
};
const INTENSITY_KEY: Record<(typeof INTENSITIES)[number], MessageKey> = {
  moderate: 'screens.body.estimates.form.intensityModerate',
  vigorous: 'screens.body.estimates.form.intensityVigorous',
};

const num = (n: number | undefined) => (n === undefined ? '' : String(n));

/**
 * The AC2 fields of 025b plus the optional stated goal (ADR-038 Q1). The goal never changes a
 * number. Validated here with the domain for quick feedback; the server validates again.
 */
export function ProfileForm({
  profile,
  today,
  saving,
  serverIssues,
  onSubmit,
}: {
  profile: BodyProfile | null;
  today: IsoDate;
  saving: boolean;
  serverIssues: readonly ApiIssue[];
  onSubmit: (p: BodyProfile) => void;
}) {
  const [sex, setSex] = useState<string>(profile?.sex ?? '');
  const [birthYear, setBirthYear] = useState(num(profile?.birthYear));
  const [height, setHeight] = useState(num(profile?.heightCm));
  const [activity, setActivity] = useState<string>(profile?.dailyActivity ?? '');
  const [sessions, setSessions] = useState<SessionDraft[]>(
    (profile?.trainingDay ?? []).map((s) => ({
      kind: s.kind,
      minutes: String(s.minutes),
      intensity: s.intensity,
    })),
  );
  const [days, setDays] = useState(num(profile?.trainingDaysPerWeek ?? 0));
  const [goal, setGoal] = useState<string>(profile?.goal ?? '');
  const [context, setContext] = useState(profile?.sportContext ?? '');
  const [local, setLocal] = useState<readonly ApiIssue[]>([]);
  const issues = [...local, ...serverIssues];
  const formRef = useRef<HTMLFormElement>(null);

  // Failed validation (local or server) moves focus to the first invalid field, in form order.
  useEffect(() => {
    if (local.length > 0 || serverIssues.length > 0) {
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
    }
  }, [local, serverIssues]);

  function submit() {
    const draft = {
      sex,
      birthYear: parseDecimal(birthYear) ?? Number.NaN,
      heightCm: parseDecimal(height) ?? Number.NaN,
      dailyActivity: activity,
      trainingDay: sessions.map((s) => ({
        kind: s.kind,
        minutes: parseDecimal(s.minutes) ?? Number.NaN,
        intensity: s.intensity,
      })),
      trainingDaysPerWeek: parseDecimal(days) ?? Number.NaN,
    };
    const r = validateEstimateProfile(draft, today);
    if (!r.ok) {
      setLocal(r.issues ?? []);
      return;
    }
    setLocal([]);
    onSubmit({
      ...r.value,
      trainingDay: [...r.value.trainingDay],
      goal: goal === '' ? null : (goal as EstimateGoal),
      sportContext: context.trim() === '' ? null : context.trim(),
    });
  }

  const update = (i: number, patch: Partial<SessionDraft>) => {
    setSessions((list) => list.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  };
  const groupIssue = issues.find((i) => i.path === 'trainingDay');
  const whole = issues.find((i) => i.path === '');
  const choice = (label: MessageKey, value: string) => <option value={value}>{t(label)}</option>;

  return (
    <form
      ref={formRef}
      noValidate
      aria-label={t('screens.body.estimates.form.title')}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="flex flex-col gap-4"
    >
      <h2 className="text-xl">{t('screens.body.estimates.form.title')}</h2>
      <SelectField
        label={t('screens.body.estimates.form.sex')}
        value={sex}
        onChange={(e) => {
          setSex(e.target.value);
        }}
        error={errorFor(issues, 'sex')}
      >
        <option value="" disabled>
          {''}
        </option>
        {SEXES.map((s) => choice(SEX_KEY[s], s))}
      </SelectField>
      <TextField
        label={t('screens.body.estimates.form.birthYear')}
        inputMode="numeric"
        value={birthYear}
        onChange={(e) => {
          setBirthYear(e.target.value);
        }}
        error={errorFor(issues, 'birthYear')}
      />
      <TextField
        label={t('screens.body.estimates.form.height')}
        hint={`${String(ESTIMATE_BOUNDS.heightCm.min)}–${String(ESTIMATE_BOUNDS.heightCm.max)}`}
        inputMode="decimal"
        value={height}
        onChange={(e) => {
          setHeight(e.target.value);
        }}
        error={errorFor(issues, 'heightCm')}
      />
      <SelectField
        label={t('screens.body.estimates.form.activity')}
        value={activity}
        onChange={(e) => {
          setActivity(e.target.value);
        }}
        error={errorFor(issues, 'dailyActivity')}
      >
        <option value="" disabled>
          {''}
        </option>
        {DAILY_ACTIVITIES.map((a) => choice(ACTIVITY_KEY[a], a))}
      </SelectField>

      <FieldGroup
        legend={t('screens.body.estimates.form.trainingTitle')}
        hint={t('screens.body.estimates.form.trainingHint')}
        error={groupIssue ? issueMessage(groupIssue) : undefined}
      >
        {sessions.map((s, i) => (
          <div
            // Sessions have no id; the list is only ever appended to or cut at an index.
            key={i}
            className="flex flex-col gap-3 rounded-input border border-line p-3"
          >
            <p className="font-semibold">
              {t('screens.body.estimates.form.session', { n: i + 1 })}
            </p>
            <SelectField
              label={t('screens.body.estimates.form.kind')}
              value={s.kind}
              onChange={(e) => {
                update(i, { kind: e.target.value });
              }}
              error={errorFor(issues, `trainingDay[${String(i)}].kind`)}
            >
              {SESSION_KINDS.map((k) => choice(KIND_KEY[k], k))}
            </SelectField>
            <TextField
              label={t('screens.body.estimates.form.minutes')}
              inputMode="numeric"
              value={s.minutes}
              onChange={(e) => {
                update(i, { minutes: e.target.value });
              }}
              error={errorFor(issues, `trainingDay[${String(i)}].minutes`)}
            />
            <SelectField
              label={t('screens.body.estimates.form.intensity')}
              value={s.intensity}
              onChange={(e) => {
                update(i, { intensity: e.target.value });
              }}
              error={errorFor(issues, `trainingDay[${String(i)}].intensity`)}
            >
              {INTENSITIES.map((v) => choice(INTENSITY_KEY[v], v))}
            </SelectField>
            <Button
              aria-label={t('screens.body.estimates.form.removeSession', { n: i + 1 })}
              className={`${nativeNeutralButtonClass} gap-2 self-start`}
              onClick={() => {
                setSessions((list) => list.filter((_, j) => j !== i));
              }}
            >
              <X aria-hidden="true" className="size-4" />
              {t('screens.body.estimates.form.removeSession', { n: i + 1 })}
            </Button>
          </div>
        ))}
        {sessions.length < ESTIMATE_BOUNDS.session.maxSessions ? (
          <Button
            className={`${nativeNeutralButtonClass} gap-2 self-start`}
            onClick={() => {
              setSessions((list) => [
                ...list,
                { kind: 'crossfit', minutes: '60', intensity: 'moderate' },
              ]);
            }}
          >
            <Plus aria-hidden="true" className="size-5" />
            {t('screens.body.estimates.form.addSession')}
          </Button>
        ) : null}
      </FieldGroup>
      <TextField
        label={t('screens.body.estimates.form.daysPerWeek')}
        inputMode="numeric"
        value={days}
        onChange={(e) => {
          setDays(e.target.value);
        }}
        error={errorFor(issues, 'trainingDaysPerWeek')}
      />

      <FieldGroup
        legend={t('screens.body.estimates.form.goalTitle')}
        hint={t('screens.body.estimates.form.goalHint')}
      >
        <SelectField
          label={t('screens.body.estimates.form.goal')}
          value={goal}
          onChange={(e) => {
            setGoal(e.target.value);
          }}
          error={errorFor(issues, 'goal')}
        >
          {choice('screens.body.estimates.form.goalNone', '')}
          {ESTIMATE_GOALS.map((g) => choice(GOAL_KEY[g], g))}
        </SelectField>
        <TextField
          label={t('screens.body.estimates.form.sportContext')}
          maxLength={GOAL_SPORT_CONTEXT_MAX}
          value={context}
          onChange={(e) => {
            setContext(e.target.value);
          }}
          error={errorFor(issues, 'sportContext')}
        />
      </FieldGroup>

      {whole ? (
        <p role="alert" className="font-medium text-danger">
          {issueMessage(whole)}
        </p>
      ) : null}
      <Button type="submit" aria-disabled={saving || undefined} className="self-start">
        {saving ? t('screens.body.estimates.form.saving') : t('screens.body.estimates.form.save')}
      </Button>
    </form>
  );
}
