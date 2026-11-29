import { QueryClient, onlineManager } from '@tanstack/react-query';

export function createQueryClient(): QueryClient {
  // onlineManager defaults to online; seed it so an app opened offline shows the banner.
  onlineManager.setOnline(navigator.onLine);
  return new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } });
}
