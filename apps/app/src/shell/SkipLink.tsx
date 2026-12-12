import { t } from '@/i18n';

export function SkipLink() {
  return (
    <a
      href="#conteudo"
      onClick={(e) => {
        e.preventDefault();
        document.getElementById('conteudo')?.focus();
      }}
      className="sr-only focus:not-sr-only focus:fixed focus:left-[max(0.5rem,env(safe-area-inset-left))] focus:top-2 focus:z-50 focus:flex focus:min-h-11 focus:items-center focus:rounded-input focus:bg-primary focus:px-4 focus:text-on-primary"
    >
      {t('shell.skipToContent')}
    </a>
  );
}
