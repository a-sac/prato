import './index.css';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createAuthApi } from './auth/api.ts';
import { authClient } from './auth/client.ts';
import { registerInstallListeners } from './install/install-hint.ts';
import { createQueryClient } from './lib/query-client.ts';
import { PwaUpdate } from './pwa/PwaUpdate.tsx';
import { createAppRouter } from './router.tsx';

registerInstallListeners();
const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
const queryClient = createQueryClient();
const router = createAppRouter({ queryClient, auth: createAuthApi(authClient) });
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
    <PwaUpdate />
  </StrictMode>,
);
