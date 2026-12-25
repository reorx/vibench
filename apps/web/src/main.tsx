// First of all: zod must be jitless before any schema parses (lib/zod-jitless.ts).
import './lib/zod-jitless.ts';
import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router/dom';
import { appInstall } from './app/install-prompt.ts';
import { router } from './app/router.tsx';
import { queryClient, startRuntime } from './app/runtime.ts';
import { ThemeProvider } from './app/theme.tsx';
import './index.css';

// Before React draws: the browser may offer to install the page at once.
appInstall.listen();

// The Mac's own page: requests go to this origin, which serves the API.
startRuntime({ kind: 'local' });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
);
