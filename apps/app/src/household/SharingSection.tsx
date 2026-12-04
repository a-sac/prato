import { MEASUREMENT_LEVELS } from '@prato/domain';
import type { MeasurementLevel, SharingPrefs } from '@prato/domain';
import { focusManager, onlineManager, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState } from 'react';
import { SwitchField } from '@/components/form';
import { Notice, NoticeBox } from '@/components/notice';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { householdKey, updateHousehold } from './query.ts';

type SwitchKey = Exclude<keyof SharingPrefs, 'measurements'>;

const MEAL_SWITCHES = ['personalMeals', 'portions'] as const satisfies readonly SwitchKey[];
const DIET_SWITCHES = [
  'plan',
  'goals',
  'logs',
  'supplements',
  'training',
] as const satisfies readonly SwitchKey[];

const SWITCH_COPY: Record<SwitchKey, { label: MessageKey; description: MessageKey }> = {
  personalMeals: {
    label: 'screens.household.sharing.personalMeals.label',
    description: 'screens.household.sharing.personalMeals.description',
  },
  portions: {
    label: 'screens.household.sharing.portions.label',
    description: 'screens.household.sharing.portions.description',
  },
  plan: {
    label: 'screens.household.sharing.plan.label',
    description: 'screens.household.sharing.plan.description',
  },
  goals: {
    label: 'screens.household.sharing.goals.label',
    description: 'screens.household.sharing.goals.description',
  },
  logs: {
    label: 'screens.household.sharing.logs.label',
    description: 'screens.household.sharing.logs.description',
  },
  supplements: {
    label: 'screens.household.sharing.supplements.label',
    description: 'screens.household.sharing.supplements.description',
  },
  training: {
    label: 'screens.household.sharing.training.label',
    description: 'screens.household.sharing.training.description',
  },
};

const LEVEL_COPY: Record<MeasurementLevel, { label: MessageKey; description?: MessageKey }> = {
  off: { label: 'screens.household.sharing.measurements.off' },
  trend: {
    label: 'screens.household.sharing.measurements.trend',
    description: 'screens.household.sharing.measurements.trendDescription',
  },
  full: {
    label: 'screens.household.sharing.measurements.full',
    description: 'screens.household.sharing.measurements.fullDescription',
  },
};

const NOTES: readonly MessageKey[] = [
  'screens.household.sharing.notes.readOnly',
  'screens.household.sharing.notes.noUnsee',
  'screens.household.sharing.notes.shopping',
  'screens.household.sharing.notes.claude',
];

type Feedback = { tone: 'success' | 'warning' | 'danger'; key: MessageKey } | null;

/**
 * "O que partilho" (spec 012f AC16–AC19): the caller's own switches, saved on change with no
 * confirmation (DR-30, ADR-063). What is shown is the cached server value (`sharing`, the caller's
 * own `isSelf` row) overlaid by the in-flight values. Success merges only the key that was sent
 * (an older response must never overwrite a newer one's key). Any in-flight `GET /api/household` is
 * cancelled before a PATCH, and once no PATCH is in flight the view is re-read, so the final state
 * always comes from the server. A failure may still have been applied (lost response), so the
 * control stays `aria-disabled` until a re-read succeeds and then shows the server value. If that
 * re-read fails too, the control stays held with an "could not confirm" notice and the re-read is
 * retried on reconnect or focus. Writes go only through `PATCH /api/me/sharing` with the one changed
 * key (never a person id).
 */
export function SharingSection({ sharing }: { sharing: SharingPrefs }) {
  const queryClient = useQueryClient();
  const { household } = useRouter().options.context;
  const titleId = useId();
  const radioName = useId();
  const [inFlight, setInFlight] = useState<Partial<SharingPrefs>>({});
  const [feedback, setFeedback] = useState<Feedback>(null);
  // Keys whose save failed: held until the re-read settles, since the change may have been applied.
  const [awaitingServer, setAwaitingServer] = useState<ReadonlySet<keyof SharingPrefs>>(new Set());
  const requests = useRef(0);
  // Mirrors "a failed save is not yet confirmed by a re-read", for unmount (state is gone by then).
  const unconfirmed = useRef(false);
  const mounted = useRef(true);
  const shown: SharingPrefs = { ...sharing, ...inFlight };
  const pending = (k: keyof SharingPrefs) => Object.hasOwn(inFlight, k) || awaitingServer.has(k);

  function rereadWhenIdle() {
    if (requests.current > 0) return;
    queryClient.refetchQueries({ queryKey: householdKey }, { throwOnError: true }).then(
      () => {
        // A PATCH started meanwhile cancels this read; its own completion re-reads again.
        if (requests.current > 0) return;
        unconfirmed.current = false;
        setAwaitingServer(new Set());
        setFeedback((f) => (f?.key === 'screens.household.sharing.unconfirmed' ? null : f));
      },
      () => {
        if (requests.current > 0) return;
        // Unmounted: the hold is gone, so drop the stale cached row (a remount must reload).
        if (!mounted.current && unconfirmed.current) {
          queryClient.removeQueries({ queryKey: householdKey });
          return;
        }
        // The server value is unknown: keep the failed controls held (never show a stale value).
        setFeedback({ tone: 'danger', key: 'screens.household.sharing.unconfirmed' });
      },
    );
  }

  const reread = useRef(rereadWhenIdle);
  useEffect(() => {
    reread.current = rereadWhenIdle;
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // Fail closed (ADR-063): leaving while a save is unconfirmed must not leave the stale own
      // row in the cache, or a remount would show an enabled switch on an unconfirmed value.
      if (unconfirmed.current) queryClient.removeQueries({ queryKey: householdKey });
    };
  }, [queryClient]);
  const holding = awaitingServer.size > 0;
  useEffect(() => {
    if (!holding) return;
    const retry = () => {
      if (onlineManager.isOnline() && focusManager.isFocused()) reread.current();
    };
    const offOnline = onlineManager.subscribe(retry);
    const offFocus = focusManager.subscribe(retry);
    return () => {
      offOnline();
      offFocus();
    };
  }, [holding]);

  function failed(key: keyof SharingPrefs) {
    unconfirmed.current = true;
    setAwaitingServer((s) => new Set(s).add(key));
    setFeedback({ tone: 'danger', key: 'screens.household.sharing.failed' });
  }

  function settle(key: keyof SharingPrefs) {
    setInFlight((o) => {
      const next = { ...o };
      Reflect.deleteProperty(next, key);
      return next;
    });
  }

  function change<K extends keyof SharingPrefs>(key: K, value: SharingPrefs[K]) {
    if (pending(key)) return;
    if (!onlineManager.isOnline()) {
      setFeedback({ tone: 'warning', key: 'screens.household.sharing.offline' });
      return;
    }
    const patch: Partial<SharingPrefs> = {};
    patch[key] = value;
    setInFlight((o) => ({ ...o, ...patch }));
    setFeedback(null);
    requests.current += 1;
    // A GET that started before this PATCH must not land after it with older values.
    void queryClient.cancelQueries({ queryKey: householdKey });
    household
      .setSharing(patch)
      .then((res) => {
        if (res.ok) {
          const saved = res.sharing[key];
          updateHousehold(queryClient, (v) => ({
            ...v,
            members: v.members.map((m) =>
              m.isSelf ? { ...m, sharing: { ...m.sharing, [key]: saved } } : m,
            ),
          }));
          setFeedback({ tone: 'success', key: 'screens.household.sharing.saved' });
        } else {
          failed(key);
        }
      })
      .catch(() => {
        failed(key);
      })
      .finally(() => {
        requests.current -= 1;
        settle(key);
        rereadWhenIdle();
      });
  }

  const switches = (keys: readonly SwitchKey[]) =>
    keys.map((k) => (
      <SwitchField
        key={k}
        label={t(SWITCH_COPY[k].label)}
        description={t(SWITCH_COPY[k].description)}
        checked={shown[k]}
        pending={pending(k)}
        onCheckedChange={(on) => {
          change(k, on);
        }}
      />
    ));

  const measurementsPending = pending('measurements');

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <h2 id={titleId} className="text-xl">
        {t('screens.household.sharing.title')}
      </h2>
      <p>{t('screens.household.sharing.intro')}</p>
      <p className="text-sm text-ink-muted">{t('screens.household.sharing.privateByDefault')}</p>

      <h3 className="mt-2 font-semibold text-ink-muted">
        {t('screens.household.sharing.groups.meals')}
      </h3>
      <div className="flex flex-col divide-y divide-line">{switches(MEAL_SWITCHES)}</div>

      <h3 className="mt-2 font-semibold text-ink-muted">
        {t('screens.household.sharing.groups.diet')}
      </h3>
      <div className="flex flex-col divide-y divide-line">
        {switches(DIET_SWITCHES)}
        <fieldset className="flex flex-col py-2">
          <legend className="font-semibold">
            {t('screens.household.sharing.measurements.legend')}
          </legend>
          {MEASUREMENT_LEVELS.map((level) => {
            const copy = LEVEL_COPY[level];
            const id = `${radioName}-${level}`;
            return (
              <label
                key={level}
                htmlFor={id}
                className="flex min-h-11 cursor-pointer items-start gap-3 py-2"
              >
                <input
                  id={id}
                  type="radio"
                  name={radioName}
                  value={level}
                  checked={shown.measurements === level}
                  aria-labelledby={`${id}-nome`}
                  aria-describedby={copy.description ? `${id}-dica` : undefined}
                  aria-disabled={measurementsPending || undefined}
                  onChange={() => {
                    if (!measurementsPending) change('measurements', level);
                  }}
                  className="mt-1 size-6 shrink-0 accent-primary aria-disabled:opacity-70"
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span id={`${id}-nome`}>{t(copy.label)}</span>
                  {copy.description ? (
                    <span id={`${id}-dica`} className="text-sm text-ink-muted">
                      {t(copy.description)}
                    </span>
                  ) : null}
                </span>
              </label>
            );
          })}
        </fieldset>
      </div>

      <Notice tone="danger">{feedback?.tone === 'danger' ? t(feedback.key) : null}</Notice>
      <div role="status">
        {feedback && feedback.tone !== 'danger' ? (
          <NoticeBox tone={feedback.tone}>{t(feedback.key)}</NoticeBox>
        ) : null}
      </div>

      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-ink-muted">
        {NOTES.map((k) => (
          <li key={k}>{t(k)}</li>
        ))}
      </ul>
    </section>
  );
}
