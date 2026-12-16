import { Link } from '@tanstack/react-router';
import { ChevronLeft } from 'lucide-react';

const linkClass =
  '-ml-2 inline-flex min-h-11 min-w-11 items-center gap-1 px-2 font-semibold text-primary';

type Props = { label: string } & (
  | { to: '/eu' | '/eu/plano' | '/receitas' | '/receitas/ideias' | '/compras' | '/compras/lojas' }
  | { to: '/receitas/$id'; params: { id: string } }
);

/** 44 px back link from a sub-screen to its parent. */
export function BackLink(props: Props) {
  const content = (
    <>
      <ChevronLeft aria-hidden="true" className="size-5" />
      {props.label}
    </>
  );
  if (props.to === '/receitas/$id') {
    return (
      <Link
        to="/receitas/$id"
        params={props.params}
        activeOptions={{ exact: true }}
        className={linkClass}
      >
        {content}
      </Link>
    );
  }
  return (
    <Link to={props.to} activeOptions={{ exact: true }} className={linkClass}>
      {content}
    </Link>
  );
}
