import { fileURLToPath } from 'node:url';

// The script in the pages the viewer shows (page/marks.ts), as one text: the Server, the page and the sandbox put the
// same into a page. Generated and committed; test/page-marks.test.ts tells when it is behind its sources.

/** As much of it as is used: the package has no types of Bun's. */
declare const Bun: {
  build(options: object): Promise<{ outputs: { text(): Promise<string> }[] }>;
};

export const PAGE_MARKS_FILE = fileURLToPath(new URL('../src/page-marks-script.gen.ts', import.meta.url));

export async function builtPageMarks(): Promise<string> {
  const entry = fileURLToPath(new URL('../page/marks.ts', import.meta.url));
  const { outputs } = await Bun.build({ entrypoints: [entry], target: 'browser', format: 'iife', minify: true });
  const text = (await outputs[0]!.text()).trim();
  if (/<\/script|<!--/i.test(text)) throw new Error('the marking script would end its own <script>');
  return `// Generated from page/ by \`pnpm gen:page-marks\`. Do not edit.\nexport const PAGE_MARKS_BUNDLE = ${JSON.stringify(text)};\n`;
}
