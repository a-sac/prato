import { useContext, useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { t } from '@/i18n';
import { NavigatedContext } from './navigated';

export function Screen({ title, children }: { title: string; children?: ReactNode }) {
  const navigated = useContext(NavigatedContext);
  const h1 = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = t('shell.pageTitle', { page: title });
  }, [title]);
  useEffect(() => {
    if (navigated) h1.current?.focus();
  }, [navigated]);
  return (
    <>
      <h1 ref={h1} tabIndex={-1} className="text-2xl focus:outline-none">
        {title}
      </h1>
      {children}
    </>
  );
}
