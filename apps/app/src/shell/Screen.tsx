import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { t } from '@/i18n';
import { useFocusOnNavigation } from './navigated';

export function Screen({ title, children }: { title: string; children?: ReactNode }) {
  const h1 = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = t('shell.pageTitle', { page: title });
  }, [title]);
  useFocusOnNavigation(h1);
  return (
    <>
      <h1 ref={h1} tabIndex={-1} className="text-2xl focus:outline-none">
        {title}
      </h1>
      {children}
    </>
  );
}
