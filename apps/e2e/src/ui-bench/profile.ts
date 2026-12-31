// Only the renders step and its little test page. Use the checkout's own Vite, as hosted/build-web.ts does.
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const web = resolve(import.meta.dirname, '../../../web');

async function build(root: string, options: object, buildOptions: object) {
  const vite = createRequire(join(root, 'package.json')).resolve('vite');
  const { build } = await import(vite);
  return build({
    root,
    logLevel: 'warn',
    resolve: {
      alias: [{ find: /^react-dom\/client$/, replacement: 'react-dom/profiling' }],
      dedupe: ['react', 'react-dom'],
    },
    ...options,
    build: { rolldownOptions: { output: { keepNames: true } }, ...buildOptions },
  });
}

export async function profileScript(entry = join(import.meta.dirname, 'renders.ts')): Promise<string> {
  const result = await build(
    web,
    { configFile: false, envDir: false, define: { 'process.env.NODE_ENV': '"production"' } },
    { write: false, lib: { entry, formats: ['iife'], name: 'RenderProbe' } },
  );
  const [{ output }] = Array.isArray(result) ? result : [result];
  return output[0].code;
}

// Spawned with apps/web as cwd so its config and relative paths are the same as in a normal build.
if (import.meta.main) {
  await build(process.cwd(), {}, { outDir: process.argv[2], emptyOutDir: true });
}
