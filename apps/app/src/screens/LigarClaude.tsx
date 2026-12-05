import { useRef, useState } from 'react';
import { connectorUrl } from '@/claude/api';
import { ConnectionList } from '@/claude/ConnectionList';
import { Button } from '@/components/form';
import { Notice } from '@/components/notice';
import { t } from '@/i18n';
import { writeClipboard } from '@/lib/clipboard';
import { BackToEu } from '@/shell/BackToEu';
import { Screen } from '@/shell/Screen';

/**
 * Eu → Ligar ao Claude (spec 014). The guide renders at once and needs no request: the URL is the
 * page origin plus `/mcp`. Only the list below reads data (the caller's own connections).
 */
export function LigarClaude() {
  const url = connectorUrl(window.location.origin);
  const codeRef = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  async function copy() {
    setCopied(false);
    setCopyFailed(false);
    if (await writeClipboard(url)) {
      setCopied(true);
      return;
    }
    const el = codeRef.current;
    if (el) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
    setCopyFailed(true);
  }

  return (
    <>
      <BackToEu />
      <Screen title={t('screens.claude.title')}>
        <div className="mt-4 flex flex-col gap-8">
          <p>{t('screens.claude.intro')}</p>
          <section aria-labelledby="claude-url" className="flex flex-col gap-3">
            <h2 id="claude-url" className="text-xl">
              {t('screens.claude.url.title')}
            </h2>
            <code
              ref={codeRef}
              className="break-all rounded-input border border-line bg-surface px-3 py-2"
            >
              {url}
            </code>
            <Button onClick={() => void copy()} className="self-start">
              {t('screens.claude.url.copy')}
            </Button>
            <Notice tone="success">{copied ? t('screens.claude.url.copied') : null}</Notice>
            <Notice tone="warning">{copyFailed ? t('screens.claude.url.copyFailed') : null}</Notice>
          </section>
          <section aria-labelledby="claude-passos" className="flex flex-col gap-3">
            <h2 id="claude-passos" className="text-xl">
              {t('screens.claude.steps.title')}
            </h2>
            <p>{t('screens.claude.steps.where')}</p>
            <ol className="flex list-decimal flex-col gap-3 pl-6">
              <li>
                {t('screens.claude.steps.one')}{' '}
                <a
                  href="https://claude.ai/customize/connectors"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center font-semibold text-primary underline"
                >
                  {t('screens.claude.steps.oneLink')}
                </a>
              </li>
              <li>{t('screens.claude.steps.two')}</li>
              <li>{t('screens.claude.steps.three')}</li>
              <li>{t('screens.claude.steps.four')}</li>
            </ol>
            <p className="text-ink-muted">{t('screens.claude.steps.freePlan')}</p>
          </section>
          <Notice tone="info">{t('screens.claude.privacy')}</Notice>
          <ConnectionList />
        </div>
      </Screen>
    </>
  );
}
