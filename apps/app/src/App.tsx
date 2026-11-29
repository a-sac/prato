import { t } from '@/i18n';

export function App() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-2 p-6">
      <h1 className="text-3xl">{t('app.name')}</h1>
      <p className="text-ink-muted">{t('app.tagline')}</p>
    </main>
  );
}
