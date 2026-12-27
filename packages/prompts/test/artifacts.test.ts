import { describe, expect, it } from '@vibench/test-kit';
import {
  artifactRefusalText,
  artifactSubmitted,
  pageKind,
  planIncluded,
  renderWithAttachments,
  submitArtifactText,
} from '../src/index.ts';

// submit_artifact's words and the user's words with attachments (kb/plans/coordinator/artifacts.md,
// coordinator-interactions.md 9b).

describe('submit_artifact', () => {
  it('explains report types, page links and the three refusals', () => {
    expect(submitArtifactText).toContain('follows');
    expect(artifactRefusalText({ kind: 'missing_kind' })).toBe('Set kind to plan, result or other and submit again.');
    expect(artifactRefusalText({ kind: 'page_kind' })).toBe(
      'Omit kind for a plan page or an acceptance page. The filename determines it.',
    );
    expect(artifactRefusalText({ kind: 'invalid_follows' })).toBe(
      'follows must name a version of a plan page in this Coordinator (for example A5-1).',
    );
  });
  it('appends the count and skipped files after the version information', () => {
    expect(artifactSubmitted('A3-2', 'A3-1', 1, [{ path: 'one.png', reason: 'changed' }])).toBe(
      'A3-2. Updates A3-1. Refer to it by this ID in your reply.\n' +
        'Included 1 referenced file.\nSkipped:\n- "one.png" (changed while reading)',
    );
  });
  it('returns the ID to refer to', () => {
    expect(artifactSubmitted('A3')).toBe('A3. Refer to it by this ID in your reply.');
    expect(submitArtifactText).toContain('Changed source code is not an Artifact');
    expect(submitArtifactText).not.toMatch(/such as|screenshot/i);
  });
  it('shows the format of either kind of page by one that is accepted as it stands', () => {
    expect(submitArtifactText).toMatch(/方案.*plan field.*Markdown spec/);
    expect(submitArtifactText).toContain('"after": {"image": "flow.png"}');
    const pages = [...submitArtifactText.matchAll(/^\{"format"[^]*?\]\}$/gm)].map(
      ([json]) => JSON.parse(json) as { plan?: string; items: unknown[] },
    );
    for (const page of pages) expect(page).toMatchObject({ format: 1, summary: expect.any(String) });
    expect(pages.map((page) => [pageKind(page), page.items.length])).toEqual([
      ['acceptance', 3],
      ['plan', 4],
    ]);
  });
  it('says what went along with a plan page apart from its pictures', () => {
    expect(planIncluded(0, [])).toEqual('Included the spec.');
    expect(planIncluded(2, [{ path: '../a.md', reason: 'outside' }])).toBe(
      'Included the spec and 2 referenced files.\nSkipped:\n- "../a.md" (outside the spec’s directory)',
    );
  });

  it('a refusal that waiting might fix allows one more try and no scheduled retry (rl-att-mcp)', () => {
    for (const kind of ['timeout', 'unreachable'] as const) {
      const text = artifactRefusalText({ kind });
      expect(text).toContain('Try once more at most');
      expect(text).toContain('say so in your reply');
      expect(text).toContain('Do not schedule a retry');
      expect(text).not.toMatch(/in a (while|moment)/);
    }
    expect(artifactRefusalText({ kind: 'too_large', maxBytes: 16 * 1024 * 1024 })).toContain('16 MiB');
  });
});

describe('renderWithAttachments', () => {
  const shot = { itemId: 'cfl_1', name: 'shot.png', mime: 'image/png', size: 3, path: '/att/c/cfl_1/shot.png' };
  const notes = { itemId: 'cfl_2', name: 'notes.md', mime: 'text/markdown', size: 3, path: '/att/c/cfl_2/notes.md' };

  it('each placeholder becomes the path; those not mentioned follow the words; the rest unchanged', () => {
    const text = renderWithAttachments('  See ![[shot.png]]  \n', [shot, notes]);
    expect(text.startsWith('  See [Image: /att/c/cfl_1/shot.png]  \n')).toBe(true);
    expect(text).toContain('[File: /att/c/cfl_2/notes.md]');
    expect(text).not.toContain('![[shot.png]]');
  });

  it('no attachments delivered: the words as they are', () => {
    expect(renderWithAttachments('See ![[shot.png]]', [])).toBe('See ![[shot.png]]');
  });
});
