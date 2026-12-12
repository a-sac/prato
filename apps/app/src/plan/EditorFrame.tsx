/**
 * Shared frame of the plan editor screens (spec 023e AC20). It loads the plan, pins the first
 * loaded state (its draft `rev` is the `expect` the edit sends, so a background refetch never
 * silently rebases the form), pre-checks the edit with the domain, sends one `PlanEdit` and, on
 * success, returns to the review screen with a notice. A 409 keeps what was typed (DR-26). Server
 * text is never rendered, only the catalog's.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { applyPlanEdit, EMPTY_PLAN } from '@prato/domain';
import type { PlanEdit, PlanRulesContent } from '@prato/domain';
import { meKey } from '@/auth/session';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button } from '@/components/form';
import { NoticeBox } from '@/components/notice';
import { DelayedLoadingState } from '@/components/states';
import { t } from '@/i18n';
import { useOnline } from '@/lib/use-online';
import { BackLink } from '@/shell/BackLink';
import { Screen } from '@/shell/Screen';
import { PlanLoadError } from './api';
import type { PlanIssueView, PlanState } from './api';
import { setPlanFlash } from './flash';
import { planKey, planQuery } from './query';

export interface EditorContext {
  /** The content the edit applies to: the draft, else the active plan, else an empty plan. */
  base: PlanRulesContent;
  pending: boolean;
  offline: boolean;
  /**
   * Pre-checks and saves the edit. Resolves with the issues that the form must show (empty when
   * nothing more is known), or `null` when the frame handled the outcome.
   */
  save: (edit: PlanEdit) => Promise<PlanIssueView[] | null>;
}

export function EditorFrame({
  title,
  children,
}: {
  title: string;
  children: (ctx: EditorContext) => ReactNode;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { plan } = router.options.context;
  const query = useQuery(planQuery(plan));
  const online = useOnline();
  const [pinned, setPinned] = useState<PlanState | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<'changed' | 'failed' | null>(null);

  if (pinned === undefined && query.data !== undefined) setPinned(query.data);

  const loadStatus = query.error instanceof PlanLoadError ? query.error.status : undefined;
  useEffect(() => {
    if (loadStatus === 401) void queryClient.invalidateQueries({ queryKey: meKey });
  }, [loadStatus, queryClient]);

  async function save(edit: PlanEdit): Promise<PlanIssueView[] | null> {
    if (!pinned || pending) return null;
    setMessage(null);
    const base = pinned.draft?.content ?? pinned.active?.content ?? EMPTY_PLAN;
    const pre = applyPlanEdit(base, edit);
    if (!pre.ok) return pre.issues ? [...pre.issues] : [];
    if (!online) return null;
    setPending(true);
    try {
      const r = await plan.edit({
        expect: pinned.draft ? { version: pinned.draft.version, rev: pinned.draft.rev } : null,
        edit,
      });
      if (r.ok) {
        queryClient.setQueryData(planKey, { ...pinned, draft: r.draft });
        void queryClient.invalidateQueries({ queryKey: planKey });
        setPlanFlash({ tone: 'success', text: t('screens.plan.editor.saved') });
        await router.navigate({ to: '/eu/plano', replace: true });
        return null;
      }
      const f = r.failure;
      if (f.kind === 'rejected') return f.issues;
      if (f.kind === 'changed') {
        setMessage('changed');
        void queryClient.invalidateQueries({ queryKey: planKey });
      } else if (f.kind === 'unauthorized') void queryClient.invalidateQueries({ queryKey: meKey });
      else setMessage('failed');
      return null;
    } finally {
      setPending(false);
    }
  }

  let body: ReactNode;
  if (pinned) {
    const base = pinned.draft?.content ?? pinned.active?.content ?? EMPTY_PLAN;
    body = (
      <>
        {message ? (
          <div role="alert">
            <NoticeBox tone={message === 'changed' ? 'warning' : 'danger'}>
              {t(
                message === 'changed'
                  ? 'screens.plan.editor.changed'
                  : 'screens.plan.editor.failed',
              )}
            </NoticeBox>
          </div>
        ) : null}
        {children({ base, pending, offline: !online, save })}
      </>
    );
  } else if (query.isError) {
    body = (
      <div role="alert" className="flex flex-col gap-3">
        <NoticeBox tone="danger">{t('screens.plan.loadFailed')}</NoticeBox>
        <Button
          onClick={() => {
            void query.refetch();
          }}
          className={`self-start ${nativeNeutralButtonClass}`}
        >
          {t('screens.plan.retry')}
        </Button>
      </div>
    );
  } else {
    body = <DelayedLoadingState />;
  }

  return (
    <>
      <BackLink to="/eu/plano" label={t('screens.plan.editor.back')} />
      <Screen title={title}>
        <div className="mt-4 flex flex-col gap-4">{body}</div>
      </Screen>
    </>
  );
}
