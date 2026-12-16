import { Link, getRouteApi } from '@tanstack/react-router';
import {
  CalendarClock,
  ChefHat,
  ClipboardList,
  Salad,
  Gauge,
  Ruler,
  ChevronRight,
  House,
  Pill,
  Plug,
} from 'lucide-react';
import { useSignOut } from '@/auth/use-sign-out';
import { Button } from '@/components/form';
import { Notice } from '@/components/notice';
import { t } from '@/i18n';
import { InstallRow } from '@/install/InstallHint';
import { LeftoversSection } from '@/me/LeftoversSection';
import { PortionSection } from '@/me/PortionSection';
import { Screen } from '@/shell/Screen';

const appRoute = getRouteApi('/_app');

/**
 * Eu (spec 011d, AC6–AC7): the caller's own account and sign-out, and the way to Casa (012e AC9).
 * Only `me` from the `_app` context is read, so nothing about another member can appear here.
 */
export function Eu() {
  const { me } = appRoute.useRouteContext();
  const { pending, failed, onSignOut } = useSignOut();

  return (
    <Screen title={t('nav.me')}>
      <ul className="mt-6 flex flex-col">
        <li>
          <Link
            to="/eu/casa"
            className="flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 font-semibold"
          >
            <House aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {t('screens.household.home.title')}
            </span>
            <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
          </Link>
        </li>
        <li className="mt-2">
          <Link
            to="/eu/rotina"
            className="flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 font-semibold"
          >
            <CalendarClock aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {t('screens.routine.row')}
            </span>
            <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
          </Link>
        </li>
        <li className="mt-2">
          <Link
            to="/eu/preferencias"
            className="flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 font-semibold"
          >
            <Salad aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {t('screens.prefs.row')}
            </span>
            <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
          </Link>
        </li>
        <li className="mt-2">
          <Link
            to="/receitas"
            className="flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 font-semibold"
          >
            <ChefHat aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {t('screens.recipes.row')}
            </span>
            <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
          </Link>
        </li>
        <li className="mt-2">
          <Link
            to="/eu/claude"
            className="flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 font-semibold"
          >
            <Plug aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {t('screens.claude.row')}
            </span>
            <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
          </Link>
        </li>
        <li className="mt-2">
          <Link
            to="/eu/plano"
            className="flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 font-semibold"
          >
            <ClipboardList aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{t('screens.plan.row')}</span>
            <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
          </Link>
        </li>
        <li className="mt-2">
          <Link
            to="/eu/suplementos"
            className="flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 font-semibold"
          >
            <Pill aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {t('screens.supplements.row')}
            </span>
            <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
          </Link>
        </li>
        <li className="mt-2">
          <Link
            to="/eu/medicoes"
            className="flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 font-semibold"
          >
            <Ruler aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {t('screens.body.measurements.row')}
            </span>
            <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
          </Link>
        </li>
        <li className="mt-2">
          <Link
            to="/eu/estimativas"
            className="flex min-h-11 items-center gap-3 rounded-input border border-line bg-surface px-3 py-2 font-semibold"
          >
            <Gauge aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {t('screens.body.estimates.row')}
            </span>
            <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-ink-muted" />
          </Link>
        </li>
        <InstallRow />
      </ul>
      <PortionSection />
      <LeftoversSection />
      <section aria-labelledby="conta" className="mt-6 flex flex-col gap-3">
        <h2 id="conta" className="text-xl">
          {t('screens.me.account.title')}
        </h2>
        <p className="[overflow-wrap:anywhere]">
          {t('screens.me.account.signedInAs', { name: me.name })}
        </p>
        <p className="break-all text-ink-muted">{me.email}</p>
        <Notice tone="danger">{failed ? t('screens.me.account.signOutFailed') : null}</Notice>
        <Button
          aria-disabled={pending || undefined}
          onClick={onSignOut}
          className="self-start border border-line bg-surface font-semibold text-ink"
        >
          {pending ? t('screens.me.account.signingOut') : t('screens.me.account.signOut')}
        </Button>
      </section>
    </Screen>
  );
}
