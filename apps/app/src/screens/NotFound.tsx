import { Link } from '@tanstack/react-router';
import { t } from '@/i18n';
import { Screen } from '@/shell/Screen';

export function NotFound() {
  return (
    <main
      id="conteudo"
      tabIndex={-1}
      className="mx-auto flex max-w-xl flex-col items-start gap-3 p-4 focus:outline-none"
    >
      <Screen title={t('notFound.title')}>
        <p className="text-ink-muted">{t('notFound.body')}</p>
        <Link
          to="/hoje"
          className="flex min-h-11 min-w-11 items-center rounded-input bg-primary px-4 text-on-primary"
        >
          {t('notFound.back')}
        </Link>
      </Screen>
    </main>
  );
}
