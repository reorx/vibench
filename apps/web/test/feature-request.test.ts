import { expect, it } from 'vitest';
import { ideaTemplate, ideaTitle, ideaUrl } from '../src/lib/feature-request.ts';

it('opens the new Issue page of the public repository with exactly the title and the template shown', () => {
  const url = new URL(ideaUrl);
  expect(url.origin + url.pathname).toBe('https://github.com/reorx/vibench/issues/new');
  expect(url.searchParams.get('title')).toBe(ideaTitle);
  expect(url.searchParams.get('body')).toBe(ideaTemplate);
});

it('carries nothing else: a label would be a 404 for people without access to the repository', () => {
  expect([...new URL(ideaUrl).searchParams.keys()]).toEqual(['title', 'body']);
});
