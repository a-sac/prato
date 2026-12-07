import { Link } from '@tanstack/react-router';
import { ChevronLeft } from 'lucide-react';

/** 44 px back link from a sub-screen to its parent list. */
export function BackLink({ to, label }: { to: '/eu' | '/receitas'; label: string }) {
  return (
    <Link
      to={to}
      activeOptions={{ exact: true }}
      className="-ml-2 inline-flex min-h-11 min-w-11 items-center gap-1 px-2 font-semibold text-primary"
    >
      <ChevronLeft aria-hidden="true" className="size-5" />
      {label}
    </Link>
  );
}
