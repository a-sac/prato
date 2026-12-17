import { localIsoDate } from '@prato/domain';
import type { HouseholdOp } from '@prato/domain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { Lock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { SyntheticEvent } from 'react';
import { currentUserId, meKey, meQuery } from '@/auth/session';
import { Button, TextField } from '@/components/form';
import { Notice } from '@/components/notice';
import { DelayedLoadingState } from '@/components/states';
import type { HouseholdMember } from '@/household/api';
import { t } from '@/i18n';
import type { MessageKey } from '@/i18n';
import { useNowMs } from '@/lib/use-now';
import { ContextLoadError } from './api';
import type { PersonContextAndRev, StoredContext } from './api';
import { personContextQuery, usePersonContextWrite } from './me-query';
import { formatPeriod } from './modes';
import type { ModeFormErrors } from './modes';
import { useHouseholdContextWrite } from './query';
import type { WriteNotice } from './query';
import { SectionStatus } from './SectionStatus';
import { sharedSickOps, sickFormErrors, sickOp, upcomingSick } from './sick';
import type { SickMode } from './sick';

/**
 * Eu → Rotina da casa → Só para ti (spec 029g): the caller's private "Doente" days, read only from
 * `GET /api/me/context`. Ticking the shared option also marks, after the private write succeeded,
 * "em casa, sem cozinhar" in "Fora do habitual" for those dates, with no reason attached (ADR-016).
 */
export function SickSection({
  stored,
  members,
}: {
  stored: StoredContext;
  members: readonly HouseholdMember[];
}) {
  const { context: api, auth } = useRouter().options.context;
  const queryClient = useQueryClient();
  const userId = useQuery({ ...meQuery(auth), select: (m) => m?.userId }).data;
  const me = useQuery(personContextQuery(api, userId));
  const unauthorised = me.error instanceof ContextLoadError && me.error.status === 401;
  useEffect(() => {
    if (unauthorised) void queryClient.invalidateQueries({ queryKey: meKey });
  }, [unauthorised, queryClient]);

  return (
    <section aria-labelledby="rotina-so-para-ti" className="flex flex-col gap-3">
      <h2 id="rotina-so-para-ti" className="text-xl">
        {t('screens.routine.sick.title')}
      </h2>
      <p className="flex items-center gap-2 text-sm text-ink-muted">
        <Lock aria-hidden="true" className="size-4 shrink-0" />
        {t('screens.routine.sick.private')}
      </p>
      <h3 className="text-lg">{t('screens.routine.sick.heading')}</h3>
      <p className="text-ink-muted">{t('screens.routine.sick.hint')}</p>
      {me.data ? (
        <SickBody person={me.data} household={stored} members={members} userId={userId} />
      ) : me.isError ? (
        <div className="flex flex-col items-start gap-2">
          <Notice tone="danger">{t('screens.routine.sick.loadError')}</Notice>
          <Button
            className="border border-line bg-surface text-ink"
            onClick={() => {
              void me.refetch();
            }}
          >
            {t('screens.routine.sick.retry')}
          </Button>
        </div>
      ) : (
        <DelayedLoadingState />
      )}
    </section>
  );
}

const PARTIAL: WriteNotice = {
  kind: 'failed',
  tone: 'danger',
  key: 'screens.routine.sick.partial',
};

/**
 * The partial-share flag lives in the query cache, not component state: the save chain may finish
 * after the section unmounted, and the message must still show on return. The key carries the user
 * id, so another identity never reads it back (ADR-072), and starts with `context`, so the session
 * watch also drops it.
 */
const partialKey = (userId: string | undefined) => ['context', 'sickPartial', userId ?? null];

function SickBody({
  person,
  household,
  members,
  userId: ownerId,
}: {
  person: PersonContextAndRev;
  household: StoredContext;
  members: readonly HouseholdMember[];
  userId: string | undefined;
}) {
  const queryClient = useQueryClient();
  const { context, save, notice, saving } = usePersonContextWrite(person);
  const shared = useHouseholdContextWrite('sick', household);
  const sharedSave = useRef(shared.save);
  useEffect(() => {
    sharedSave.current = shared.save;
  });
  const busy = saving || shared.saving;
  const today = localIsoDate(useNowMs(), 'Europe/Lisbon');
  const modes = upcomingSick(context.modes, today);
  const selfId = members.find((m) => m.isSelf)?.id;

  const [from, setFrom] = useState<string>(today);
  const [to, setTo] = useState<string>(today);
  const [share, setShare] = useState(true);
  const [errors, setErrors] = useState<ModeFormErrors>({});
  const [sectionIssue, setSectionIssue] = useState<MessageKey | null>(null);
  const [removed, setRemoved] = useState<SickMode | null>(null);
  const [partial, setPartialState] = useState(
    () => queryClient.getQueryData(partialKey(ownerId)) === true,
  );
  function setPartial(value: boolean) {
    queryClient.setQueryData(partialKey(ownerId), value);
    setPartialState(value);
  }

  // Keyed by mode id in memory only: the id never goes into the DOM.
  const removeRefs = useRef(new Map<string, HTMLButtonElement>());
  const fromRef = useRef<HTMLInputElement>(null);
  const toRef = useRef<HTMLInputElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const [focusNext, setFocusNext] = useState<'undo' | 'error' | { remove: string } | null>(null);

  useEffect(() => {
    if (focusNext === null) return;
    let el: HTMLElement | null | undefined;
    if (focusNext === 'undo') el = undoRef.current;
    else if (focusNext === 'error') el = errors.from ? fromRef.current : toRef.current;
    else el = removeRefs.current.get(focusNext.remove);
    if (el) {
      el.focus();
      setFocusNext(null);
    }
  }, [focusNext, errors, removed, context]);

  /**
   * One household request at a time, in order; any failure leaves the private write in place.
   * Runs on promises, not observer callbacks, so it completes after the section unmounts. It stops
   * without a message when the identity changed: the next identity must not inherit the share.
   */
  async function shareChunks(userId: string | undefined, chunks: readonly HouseholdOp[][]) {
    for (const chunk of chunks) {
      if (userId === undefined || currentUserId(queryClient) !== userId) return;
      if (!(await sharedSave.current(chunk))) {
        if (currentUserId(queryClient) === userId) setPartial(true);
        return;
      }
    }
  }

  function submit(e: SyntheticEvent) {
    e.preventDefault();
    if (busy) return;
    const op = sickOp(from, to);
    const found = sickFormErrors(context, op);
    const { section, ...fieldErrors } = found;
    setErrors(fieldErrors);
    setSectionIssue(section ?? null);
    if (found.from ?? found.to) {
      setFocusNext('error');
      return;
    }
    if (section) return;
    setRemoved(null);
    setPartial(false);
    const range = { from, to, share };
    const userId = currentUserId(queryClient);
    void save([op]).then((ok) => {
      if (!ok) return;
      setFrom(today);
      setTo(today);
      setShare(true);
      if (!range.share) return;
      if (selfId === undefined) {
        setPartial(true);
        return;
      }
      return shareChunks(userId, sharedSickOps(selfId, range.from, range.to));
    });
  }

  // One write at a time, so the undo and focus follow-ups match the last tap.
  function remove(mode: SickMode) {
    if (busy) return;
    setSectionIssue(null);
    setRemoved(null);
    setPartial(false);
    void save([{ op: 'removePrivateMode', id: mode.id }]).then((ok) => {
      if (!ok) return;
      setRemoved(mode);
      setFocusNext('undo');
    });
  }

  function undo(mode: SickMode) {
    if (busy) return;
    setSectionIssue(null);
    setRemoved(null);
    setPartial(false);
    const { id, kind, from: start, to: end } = mode;
    void save([{ op: 'putPrivateMode', mode: { id, kind, from: start, to: end } }]).then((ok) => {
      if (ok) setFocusNext({ remove: mode.id });
    });
  }

  const shownNotice: WriteNotice = partial
    ? PARTIAL
    : shared.saving && notice.kind !== 'failed'
      ? { kind: 'saving' }
      : notice;

  return (
    <div className="flex flex-col gap-3">
      {modes.length === 0 ? (
        <p>{t('screens.routine.sick.empty')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {modes.map((m) => {
            const period = formatPeriod(m.from, m.to, today);
            return (
              <li
                key={m.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-input border border-line px-3 py-2"
              >
                <span>{period}</span>
                <Button
                  ref={(el) => {
                    if (el) removeRefs.current.set(m.id, el);
                    else removeRefs.current.delete(m.id);
                  }}
                  aria-disabled={busy || undefined}
                  className="border border-line bg-surface text-ink"
                  aria-label={t('screens.routine.removeName', { entrada: period })}
                  onClick={() => {
                    remove(m);
                  }}
                >
                  {t('screens.routine.remove')}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <form noValidate onSubmit={submit} className="flex flex-col gap-4">
        <TextField
          ref={fromRef}
          type="date"
          label={t('screens.routine.sick.from')}
          value={from}
          error={errors.from ? t(errors.from) : undefined}
          onChange={(e) => {
            const v = e.target.value;
            setFrom(v);
            if (v !== '' && v > to) setTo(v);
          }}
        />
        <TextField
          ref={toRef}
          type="date"
          label={t('screens.routine.sick.to')}
          value={to}
          min={from}
          error={errors.to ? t(errors.to) : undefined}
          onChange={(e) => {
            setTo(e.target.value);
          }}
        />
        <label className="flex min-h-11 cursor-pointer items-center gap-3">
          <input
            type="checkbox"
            className="size-5 shrink-0"
            checked={share}
            onChange={(e) => {
              setShare(e.target.checked);
            }}
          />
          <span>{t('screens.routine.sick.share')}</span>
        </label>
        <Button type="submit" className="self-start" aria-disabled={busy || undefined}>
          {t('screens.routine.sick.submit')}
        </Button>
      </form>
      <SectionStatus
        notice={shownNotice}
        error={sectionIssue ? t(sectionIssue) : null}
        undoRef={undoRef}
        undo={
          removed
            ? {
                text: t('screens.routine.sick.removed'),
                onUndo: () => {
                  undo(removed);
                },
              }
            : null
        }
      />
    </div>
  );
}
