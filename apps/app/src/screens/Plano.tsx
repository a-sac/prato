import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { diffPlanRules, toDigestLine, validatePlanRules } from '@prato/domain';
import type { PlanRulesContent } from '@prato/domain';
import { meKey } from '@/auth/session';
import { nativeNeutralButtonClass } from '@/components/button-classes';
import { Button } from '@/components/form';
import { NoticeBox } from '@/components/notice';
import { DelayedLoadingState, EmptyState } from '@/components/states';
import { t } from '@/i18n';
import { useOnline } from '@/lib/use-online';
import { ActivateSection, DiscardSection } from '@/plan/ActivateSection';
import type { PlanNotice, SectionProps } from '@/plan/ActivateSection';
import { PlanLoadError } from '@/plan/api';
import type { PlanVersionView } from '@/plan/api';
import { countEstimates, formatDay, formatInstant, sourceLabel } from '@/plan/format';
import { takePlanFlash } from '@/plan/flash';
import { PlanDiffView } from '@/plan/PlanDiffView';
import { planQuery } from '@/plan/query';
import { BackToEu } from '@/shell/BackToEu';
import { Screen } from '@/shell/Screen';

const linkClass =
  'flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 font-semibold';

function ItemLinks({
  title,
  items,
  addLabel,
  addTo,
}: {
  title: string;
  items: { key: string; to: string; label: string }[];
  addLabel: string;
  addTo: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-lg">{title}</h3>
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <li key={item.key}>
            <Link
              to={item.to}
              aria-label={t('screens.plan.edit.itemName', { nome: item.label })}
              className={linkClass}
            >
              <span className="line-clamp-2 flex-1">{item.label}</span>
              <span className="text-primary underline">{t('screens.plan.edit.item')}</span>
              <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
            </Link>
          </li>
        ))}
        <li>
          <Link to={addTo} className={linkClass}>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{addLabel}</span>
            <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
          </Link>
        </li>
      </ul>
    </div>
  );
}

function EditLinks({ title, content }: { title: string; content: PlanRulesContent }) {
  return (
    <section aria-label={title} className="flex flex-col gap-4">
      <h2 className="text-xl">{title}</h2>
      <ul className="flex flex-col gap-2">
        <li>
          <Link to="/eu/plano/editar/metas" className={linkClass}>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {t('screens.plan.edit.daily')}
            </span>
            <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
          </Link>
        </li>
        <li>
          <Link to="/eu/plano/editar/geral" className={linkClass}>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {t('screens.plan.edit.general')}
            </span>
            <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
          </Link>
        </li>
      </ul>
      <ItemLinks
        title={t('screens.plan.edit.groups')}
        items={content.groups.map((g, i) => ({
          key: g.id,
          to: `/eu/plano/editar/grupo/${String(i)}`,
          label: g.name,
        }))}
        addLabel={t('screens.plan.edit.addGroup')}
        addTo="/eu/plano/editar/grupo/nova"
      />
      <ItemLinks
        title={t('screens.plan.edit.rules')}
        items={content.rules.map((r, i) => ({
          key: r.id,
          to: `/eu/plano/editar/regra/${String(i)}`,
          label: toDigestLine(r.text),
        }))}
        addLabel={t('screens.plan.edit.addRule')}
        addTo="/eu/plano/editar/regra/nova"
      />
    </section>
  );
}

function ActiveView({ active }: { active: PlanVersionView }) {
  const diff = useMemo(() => diffPlanRules(null, active.content), [active]);
  const since = active.effectiveFrom ? formatDay(active.effectiveFrom) : '';
  return (
    <section aria-label={t('screens.plan.title')} className="flex flex-col gap-4">
      <h2 className="text-xl">{t('screens.plan.activeTitle')}</h2>
      {since ? <p>{t('screens.plan.inForce', { date: since })}</p> : null}
      <PlanDiffView diff={diff} base={null} next={active.content} badges={false} />
      <EditLinks title={t('screens.plan.edit.planTitle')} content={active.content} />
    </section>
  );
}

function DraftView({
  draft,
  active,
  actions,
}: {
  draft: PlanVersionView;
  active: PlanVersionView | null;
  actions: Omit<SectionProps, 'draft' | 'active'>;
}) {
  const base = active?.content ?? null;
  const diff = useMemo(() => diffPlanRules(base, draft.content), [base, draft]);
  const checked = useMemo(() => validatePlanRules(draft.content), [draft]);
  const estimates = countEstimates(draft.content);
  const problems = checked.errors.length;
  const warnings = [...new Set(checked.warnings.map((w) => w.code))];
  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h2 className="text-xl">{t('screens.plan.draft.title')}</h2>
        <p className="text-ink-muted">
          {t('screens.plan.draft.meta', {
            n: draft.version,
            origem: sourceLabel(draft.source),
            date: formatInstant(draft.updatedAt),
          })}
        </p>
      </header>
      {estimates > 0 ? (
        <NoticeBox tone="info">
          {estimates === 1
            ? t('screens.plan.draft.estimatesOne')
            : t('screens.plan.draft.estimates', { n: estimates })}
        </NoticeBox>
      ) : null}
      {warnings.map((code) => (
        <NoticeBox key={code} tone="info">
          {t(`screens.plan.warnings.${code}`)}
        </NoticeBox>
      ))}
      {problems > 0 ? (
        <NoticeBox tone="danger">
          {problems === 1
            ? t('screens.plan.draft.problemsOne')
            : t('screens.plan.draft.problems', { n: problems })}
        </NoticeBox>
      ) : null}
      <h2 className="text-xl">
        {active ? t('screens.plan.diff.titleChange') : t('screens.plan.diff.titleFirst')}
      </h2>
      <PlanDiffView diff={diff} base={base} next={draft.content} badges />
      <EditLinks title={t('screens.plan.edit.draftTitle')} content={draft.content} />
      <ActivateSection {...actions} draft={draft} active={active} problems={problems} />
      <DiscardSection {...actions} draft={draft} active={active} />
    </div>
  );
}

/**
 * Plano alimentar (spec 023c): the caller's own plan, read-only. A draft shows what it changes
 * against the plan in force; the diff runs here through the domain (no diff route). Server text is
 * never rendered, only the catalog's.
 */
export function Plano() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { plan } = router.options.context;
  const query = useQuery(planQuery(plan));
  const online = useOnline();
  // The editor hands over its "saved" notice when it returns here.
  const [notice, setNotice] = useState<PlanNotice | null>(() => takePlanFlash());
  const noticeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The activate and discard buttons leave with the draft: focus moves to what happened.
    if (notice) noticeRef.current?.focus();
  }, [notice]);

  const loadStatus = query.error instanceof PlanLoadError ? query.error.status : undefined;
  useEffect(() => {
    // 011b's session watch takes the person to Entrar once `me` is null.
    if (loadStatus === 401) void queryClient.invalidateQueries({ queryKey: meKey });
  }, [loadStatus, queryClient]);

  const { isError, refetch } = query;
  const wasOnline = useRef(online);
  useEffect(() => {
    // An errored load has no data, so Query's own reconnect refetch skips it: once per reconnect.
    if (online && !wasOnline.current && isError) void refetch();
    wasOnline.current = online;
  }, [online, isError, refetch]);

  const state = query.data;
  let body;
  if (state) {
    if (state.draft) {
      body = (
        <DraftView
          draft={state.draft}
          active={state.active}
          actions={{
            plan,
            today: state.today,
            reload: () => query.refetch().then((r) => !r.isError),
            announce: setNotice,
          }}
        />
      );
    } else if (state.active) body = <ActiveView active={state.active} />;
    else {
      body = (
        <EmptyState
          title={t('screens.plan.empty.title')}
          body={t('screens.plan.empty.body')}
          action={
            <div className="flex flex-col items-start">
              <Link
                to="/eu/claude"
                className="inline-flex min-h-11 items-center font-semibold text-primary underline"
              >
                {t('screens.plan.empty.connect')}
              </Link>
              <Link
                to="/eu/plano/editar/metas"
                className="inline-flex min-h-11 items-center font-semibold text-primary underline"
              >
                {t('screens.plan.edit.writeByHand')}
              </Link>
            </div>
          }
        />
      );
    }
  } else if (query.isError) {
    body = (
      <div role="alert" className="flex flex-col gap-3">
        <NoticeBox tone="danger">{t('screens.plan.loadFailed')}</NoticeBox>
        <Button
          onClick={() => {
            void refetch();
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
      <BackToEu />
      <Screen title={t('screens.plan.title')}>
        <div ref={noticeRef} role="status" tabIndex={-1} className="mt-4 focus:outline-none">
          {notice ? <NoticeBox tone={notice.tone}>{notice.text}</NoticeBox> : null}
        </div>
        <div className="mt-4 flex flex-col gap-4">{body}</div>
      </Screen>
    </>
  );
}
