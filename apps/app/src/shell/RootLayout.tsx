import { Outlet } from '@tanstack/react-router';
import { OfflineBanner } from '@/components/states';
import { SkipLink } from './SkipLink';

export function RootLayout() {
  return (
    <>
      <SkipLink />
      <OfflineBanner />
      <Outlet />
    </>
  );
}
