import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { t } from '@/i18n';
import { useFocusOnNavigation } from './navigated';

export function Screen({
  title,
  children,
  focusOnMount = false,
}: {
  title: string;
  children?: ReactNode;
  /** Also focus the `h1` on mount (013a: a screen reached by a server redirect, not by the app). */
  focusOnMount?: boolean;
}) {
  const h1 = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = t('shell.pageTitle', { page: title });
  }, [title]);
  useEffect(() => {
    if (focusOnMount) h1.current?.focus();
  }, [focusOnMount]);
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
