import { readFileSync } from 'node:fs';
import { markDocument } from '@vibench/connection/mark-document';
import type { Plugin } from 'vite';

/**
 * test/fixtures/steps.html as the host gives a page to the viewer, at an address of its own: with the marking script,
 * or without for `?plain`. For test/coordinator-viewer-back.test.tsx.
 */
export function stepsPage(): Plugin {
  const html = readFileSync(new URL('../fixtures/steps.html', import.meta.url), 'utf8');
  return {
    name: 'vibench:steps-page',
    configureServer(server) {
      server.middlewares.use('/__steps.html', (request, response) => {
        response.setHeader('content-type', 'text/html; charset=utf-8');
        response.end(request.url?.includes('plain') ? html : markDocument(html));
      });
    },
  };
}
