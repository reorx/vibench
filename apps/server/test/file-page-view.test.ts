import { EMBED_LIMIT, embedDocument, PAGE_MEASURE_SCRIPT, PAGE_SKELETON, PAGE_SNIFF_BYTES } from '@vibench/connection/artifact-page';
import { MARK_LIMIT, PAGE_MARKS_SCRIPT } from '@vibench/connection/mark-document';
import { API_VERSION, TUNNEL_VERSION } from '@vibench/connection/version';
import { FS_READ_BYTES_MAX } from '@vibench/protocol';
import { eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from '@vibench/test-kit';
import { sessions } from '../src/db/schema.ts';
import { appliedReport, turnEnded } from './support/applied-report.ts';
import { startSession, startTestServer } from './support/harness.ts';

// GET /api/issues/:issueId/files/:fileId?view=page (kb/plans/2026-11-10-design-session-artifact-pages.md
// A 期): the Mac's own page shows an HTML artifact, in its frame and in a new tab, through this address.
// A page fragment (the design skill's format: no <!doctype>, no <html>) comes after PAGE_SKELETON,
// whole, without ranges; a complete document, and any other type, is the file exactly as without it.
//
// …?view=embed (kb/plans/2026-11-14-plan-artifact-links/inline-preview.md「逻辑变动」Server): an HTML
// file as an embedded preview in a plan shows it, embedDocument's text: read whole, at most EMBED_LIMIT
// (413 past it), a fragment after its skeleton, the page's own CSP and refresh metas out, the
// measuring script at the end; whole, without ranges. Any other type is the file as without it.

const MiB = 1024 * 1024;
const MODIFIED = '2026-11-10T00:00:00.000Z';
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const utf8 = (text: string) => new TextEncoder().encode(text);
const concat = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
const SKELETON = utf8(PAGE_SKELETON);
const FRAGMENT = '<title>方案 A</title>\n<style>:root{--ink:#1f2a2c}</style>\n<main>设计稿</main>\n';
const DOCUMENT = '<!doctype html>\n<html lang="zh-CN"><head><title>报告</title></head><body>报告</body></html>\n';

/** The issue's session submitted these as one batch of artifacts; over 1 MiB, only its device has the bytes. */
async function submitted(files: Array<{ name: string; bytes: Uint8Array }>) {
  const server = await startTestServer();
  const run = await startSession(server);
  const cwd = server.runtime.db.select().from(sessions).where(eq(sessions.id, run.sessionId)).get()!.cwd!;
  const artifacts = files.map(({ name, bytes }) => {
    const path = `${cwd}/tmp/${name}`;
    if (bytes.length > MiB) run.dispatcher.files.set(path, { bytes, modifiedAt: MODIFIED });
    return { path, name, size: bytes.length, sha256: sha256(bytes), modifiedAt: MODIFIED, bytes: bytes.length > MiB ? null : bytes };
  });
  await turnEnded(server, run.sessionId, run.dispatcher);
  appliedReport(server, run.sessionId, { development: 'none', verification: 'none', conclusion: '设计稿', title: '设计稿', artifacts });
  const submissions = (await server.api.get(`/api/issues/${run.issue.id}/submissions`)).body.submissions;
  const refs: Array<{ id: string; name: string; stored: boolean }> = submissions.find((each: any) => each.kind === 'artifacts').files;
  const path = (name: string) => `/api/issues/${run.issue.id}/files/${refs.find((ref) => ref.name === name)!.id}`;
  const read = (name: string, query = '?view=page', headers: Record<string, string> = {}) =>
    fetch(`${server.url}${path(name)}${query}`, { headers: { ...server.api.headers(), ...headers } });
  return { server, run, refs, path, read };
}

const bodyOf = async (response: Response) => new Uint8Array(await response.arrayBuffer());
/** The body is exactly these bytes. toEqual walks a MiB element by element (about a second each); Buffer.equals does not. */
async function expectBody(response: Response, expected: Uint8Array) {
  const body = Buffer.from(await response.arrayBuffer());
  expect(body.length).toBe(expected.length);
  expect(body.equals(expected), 'body bytes').toBe(true);
}

describe('片段（存了字节的）', () => {
  it('外壳在前、原文件在后，整个回 200；类型、隔离的响应头和不带参数时一样；不带参数仍是原文件', async () => {
    const t = await submitted([{ name: 'a.html', bytes: utf8(FRAGMENT) }]);
    const page = await t.read('a.html');
    expect(page.status).toBe(200);
    await expectBody(page, concat(SKELETON, utf8(FRAGMENT)));
    expect(page.headers.get('content-length')).toBe(String(SKELETON.length + utf8(FRAGMENT).length));
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('content-security-policy')).toBe("sandbox allow-scripts; frame-ancestors 'self'");
    expect(page.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    expect(page.headers.get('content-disposition')).toBe('inline; filename="a.html"');
    expect(page.headers.get('x-vibench-api-version')).toBe(String(API_VERSION));
    expect(page.headers.get('x-vibench-tunnel-version')).toBe(String(TUNNEL_VERSION));
    // Not a range of the file any more: no ranges, and asked again each time (the skeleton may change).
    expect(page.headers.get('accept-ranges')).toBe('none');
    expect(page.headers.get('cache-control')).toBe('private, no-cache');
    const tag = page.headers.get('etag')!;
    expect(tag).toMatch(/^"[a-f0-9]{64}"$/);
    expect(tag).not.toBe(`"${sha256(utf8(FRAGMENT))}"`);

    const raw = await t.read('a.html', '');
    await expectBody(raw, utf8(FRAGMENT));
    expect(raw.headers.get('etag')).toBe(`"${sha256(utf8(FRAGMENT))}"`);
    expect(raw.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    expect(raw.headers.get('accept-ranges')).toBe('bytes');
  });

  it('带 Range 也回 200 和整个页面，不回 206 或 416；If-None-Match 对上补过的 ETag 回 304', async () => {
    const t = await submitted([{ name: 'a.html', bytes: utf8(FRAGMENT) }]);
    const whole = concat(SKELETON, utf8(FRAGMENT));
    for (const range of ['bytes=0-9', 'bytes=-5', 'bytes=99999999-', 'bytes=0-1,3-4', 'nonsense']) {
      const page = await t.read('a.html', '?view=page', { Range: range });
      expect(page.status, range).toBe(200);
      expect(page.headers.get('content-range'), range).toBeNull();
      expect(await bodyOf(page), range).toEqual(whole);
    }
    const tag = (await t.read('a.html')).headers.get('etag')!;
    const cached = await t.read('a.html', '?view=page', { 'If-None-Match': tag });
    expect(cached.status).toBe(304);
    expect(cached.headers.get('etag')).toBe(tag);
    // The raw file's tag is another representation's.
    expect((await t.read('a.html', '?view=page', { 'If-None-Match': `"${sha256(utf8(FRAGMENT))}"` })).status).toBe(200);
  });

  it('注释和空白在前面的片段、空文件都补外壳；开头的 BOM 去掉（放在外壳后面就成了正文里的字符）；版本也可以放在 query 里（新标签页）', async () => {
    const bom = concat(new Uint8Array([0xef, 0xbb, 0xbf]), utf8(FRAGMENT));
    const commented = utf8(`<!-- 方案 B -->\n  ${FRAGMENT}`);
    const t = await submitted([
      { name: 'bom.html', bytes: bom },
      { name: 'commented.html', bytes: commented },
      { name: 'empty.html', bytes: new Uint8Array() },
    ]);
    const unmarked = await t.read('bom.html');
    await expectBody(unmarked, concat(SKELETON, utf8(FRAGMENT)));
    expect(unmarked.headers.get('content-length')).toBe(String(SKELETON.length + utf8(FRAGMENT).length));
    expect(await bodyOf(await t.read('commented.html'))).toEqual(concat(SKELETON, commented));
    expect(await bodyOf(await t.read('empty.html'))).toEqual(SKELETON);
    const byQuery = await fetch(`${t.server.url}${t.path('bom.html')}?view=page&apiVersion=${API_VERSION}&tunnelVersion=${TUNNEL_VERSION}`, {
      headers: { cookie: t.server.api.headers().cookie ?? '' },
    });
    expect(byQuery.status).toBe(200);
    await expectBody(byQuery, concat(SKELETON, utf8(FRAGMENT)));
  });
});

describe('完整的文档和别的类型：和不带参数时一样', () => {
  it.each([
    ['doctype.html', DOCUMENT],
    ['upper.html', '<!DOCTYPE HTML><p>x</p>'],
    ['html.html', '<html><body>x</body></html>'],
    ['commented.html', `<!-- 报告 -->\n${DOCUMENT}`],
    ['bom.html', `﻿${DOCUMENT}`],
    ['notes.md', '<title>not html</title>'],
    ['chart.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
    ['page.txt', '<title>text</title>'],
  ])('%s：原样的字节、ETag 和缓存，支持 Range', async (name, text) => {
    const bytes = utf8(text);
    const t = await submitted([{ name, bytes }]);
    const raw = await t.read(name, '');
    const page = await t.read(name);
    expect(page.status).toBe(200);
    await expectBody(page, bytes);
    for (const header of ['content-type', 'content-length', 'etag', 'cache-control', 'accept-ranges', 'content-security-policy'])
      expect(page.headers.get(header), header).toBe(raw.headers.get(header));
    const partial = await t.read(name, '?view=page', { Range: 'bytes=0-3' });
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe(`bytes 0-3/${bytes.length}`);
    await expectBody(partial, bytes.slice(0, 4));
    expect((await t.read(name, '?view=page', { 'If-None-Match': raw.headers.get('etag')! })).status).toBe(304);
  });
});

describe('超过 1 MiB、从设备读的文件', () => {
  /** A fragment of 1 MiB and more: its bytes only on the device. */
  const bigFragment = () => concat(utf8(FRAGMENT), utf8('<p>行</p>\n'.repeat(Math.ceil(MiB / 10))));

  it('片段：先读开头一小块判断，再按块读完；外壳在前，长度按补过的算，Range 不管', async () => {
    const bytes = bigFragment();
    expect(bytes.length).toBeGreaterThan(MiB);
    const t = await submitted([{ name: 'big.html', bytes }]);
    expect(t.refs[0]!.stored).toBe(false);
    const page = await t.read('big.html', '?view=page', { Range: 'bytes=0-9' });
    expect(page.status).toBe(200);
    expect(page.headers.get('content-length')).toBe(String(SKELETON.length + bytes.length));
    expect(page.headers.get('cache-control')).toBe('private, no-cache');
    expect(page.headers.get('accept-ranges')).toBe('none');
    expect(page.headers.get('content-range')).toBeNull();
    await expectBody(page, concat(SKELETON, bytes));
    const reads = t.run.dispatcher.commandsNamed('fs.readBytes').map((command: any) => [command.payload.offset, command.payload.length]);
    expect(reads).toEqual([
      [0, PAGE_SNIFF_BYTES],
      [PAGE_SNIFF_BYTES, bytes.length - PAGE_SNIFF_BYTES],
    ]);
  });

  it('ETag 对上回 304，只读了判断用的那一小块；文件改过带 X-File-Changed，按现在的内容补', async () => {
    const bytes = bigFragment();
    const t = await submitted([{ name: 'big.html', bytes }]);
    const tag = (await t.read('big.html')).headers.get('etag')!;
    const before = t.run.dispatcher.commandsNamed('fs.readBytes').length;
    const cached = await t.read('big.html', '?view=page', { 'If-None-Match': tag });
    expect(cached.status).toBe(304);
    expect(t.run.dispatcher.commandsNamed('fs.readBytes').map((command: any) => command.payload.length).slice(before)).toEqual([PAGE_SNIFF_BYTES]);

    const changed = concat(utf8('<title>改过</title>'), bytes);
    t.run.dispatcher.files.set([...t.run.dispatcher.files.keys()][0]!, { bytes: changed, modifiedAt: '2026-11-10T01:00:00.000Z' });
    const page = await t.read('big.html', '?view=page', { 'If-None-Match': tag });
    expect(page.status).toBe(200);
    expect(page.headers.get('x-file-changed')).toBe('1');
    expect(page.headers.get('etag')).not.toBe(tag);
    await expectBody(page, concat(SKELETON, changed));
  });

  it('完整的文档：和不带参数时一样，Range 回 206', async () => {
    const bytes = concat(utf8(DOCUMENT), new Uint8Array(MiB).fill(0x20));
    const t = await submitted([{ name: 'big.html', bytes }]);
    const page = await t.read('big.html');
    expect(page.status).toBe(200);
    expect(page.headers.get('etag')).toBe(`"${sha256(bytes)}"`);
    expect(page.headers.get('accept-ranges')).toBe('bytes');
    await expectBody(page, bytes);
    const partial = await t.read('big.html', '?view=page', { Range: 'bytes=3-9' });
    expect(partial.status).toBe(206);
    await expectBody(partial, bytes.slice(3, 10));
  });

  it('开头有 BOM 的去掉 BOM；读不到时和不带参数一样：不在原处 410，设备离线 503', async () => {
    const t = await submitted([{ name: 'big.html', bytes: bigFragment() }]);
    const path = [...t.run.dispatcher.files.keys()][0]!;
    // With a byte order mark: dropped from the first chunk, the rest as read.
    const marked = concat(new Uint8Array([0xef, 0xbb, 0xbf]), bigFragment());
    t.run.dispatcher.files.set(path, { bytes: marked, modifiedAt: MODIFIED });
    const page = await t.read('big.html');
    expect(page.headers.get('content-length')).toBe(String(SKELETON.length + marked.length - 3));
    await expectBody(page, concat(SKELETON, marked.subarray(3)));
    t.run.dispatcher.files.clear();
    const gone = await t.read('big.html');
    expect([gone.status, ((await gone.json()) as { error: { code: string } }).error.code]).toEqual([410, 'file_gone']);
    await t.run.dispatcher.close();
    expect((await t.read('big.html')).status).toBe(503);
  });
});

describe('参数', () => {
  it('view 只认 page、embed 和 mark，别的值 400；文件不属于这个 Issue 仍是 404', async () => {
    const t = await submitted([{ name: 'a.html', bytes: utf8(FRAGMENT) }]);
    const wrong = await t.read('a.html', '?view=raw');
    expect([wrong.status, ((await wrong.json()) as { error: { code: string } }).error.code]).toEqual([400, 'invalid_request']);
    for (const view of ['page', 'embed', 'mark'])
      expect((await t.server.api.get(`${t.path('a.html').replace(/iss_[^/]+/, 'iss_wrong')}?view=${view}`)).status, view).toBe(404);
  });
});

const errorOf = async (response: Response) => [response.status, ((await response.json()) as { error: { code: string } }).error.code];
const SCRIPT = utf8(PAGE_MEASURE_SCRIPT);

describe('?view=embed：存了字节的', () => {
  it('片段：外壳、文件、量尺寸的脚本，整个回 200；响应头和 ?view=page 一样，ETag 是另一个', async () => {
    const t = await submitted([{ name: 'a.html', bytes: utf8(FRAGMENT) }]);
    const embed = await t.read('a.html', '?view=embed');
    expect(embed.status).toBe(200);
    await expectBody(embed, concat(SKELETON, utf8(FRAGMENT), SCRIPT));
    expect(embed.headers.get('content-length')).toBe(String(SKELETON.length + utf8(FRAGMENT).length + SCRIPT.length));
    const page = await t.read('a.html');
    for (const header of [
      'content-type',
      'content-security-policy',
      'x-frame-options',
      'x-content-type-options',
      'content-disposition',
      'accept-ranges',
      'cache-control',
      'x-vibench-api-version',
      'x-vibench-tunnel-version',
    ])
      expect(embed.headers.get(header), header).toBe(page.headers.get(header));
    expect(embed.headers.get('content-security-policy')).toBe("sandbox allow-scripts; frame-ancestors 'self'");
    expect(embed.headers.get('accept-ranges')).toBe('none');
    expect(embed.headers.get('cache-control')).toBe('private, no-cache');
    const tag = embed.headers.get('etag')!;
    expect(tag).toMatch(/^"[a-f0-9]{64}"$/);
    expect(tag).not.toBe(page.headers.get('etag'));
    expect(tag).not.toBe(`"${sha256(utf8(FRAGMENT))}"`);
  });

  it('完整文档：去掉自带的 CSP 和 refresh meta，不补外壳，脚本在最后；开头的 BOM 都去掉', async () => {
    const head = '<meta http-equiv="Content-Security-Policy" content="script-src \'none\'"><meta http-equiv="refresh" content="0;url=https://example.com">';
    const doc = (meta: string) => `<!doctype html><html><head>${meta}<title>报告</title></head><body>报告</body></html>`;
    const bom = new Uint8Array([0xef, 0xbb, 0xbf]);
    const t = await submitted([
      { name: 'doc.html', bytes: concat(bom, utf8(doc(head))) },
      { name: 'fragment.html', bytes: concat(bom, utf8(FRAGMENT)) },
      { name: 'empty.html', bytes: new Uint8Array() },
    ]);
    await expectBody(await t.read('doc.html', '?view=embed'), concat(utf8(doc('')), SCRIPT));
    await expectBody(await t.read('fragment.html', '?view=embed'), concat(SKELETON, utf8(FRAGMENT), SCRIPT));
    await expectBody(await t.read('empty.html', '?view=embed'), concat(SKELETON, SCRIPT));
    // The same text the hosted page makes from the file's bytes.
    expect(new TextDecoder().decode(await bodyOf(await t.read('doc.html', '?view=embed')))).toBe(embedDocument(`\uFEFF${doc(head)}`));
  });

  it('带 Range 也回 200 和全文；If-None-Match 对上回 304，对上 ?view=page 的或原文件的不算', async () => {
    const t = await submitted([{ name: 'a.html', bytes: utf8(FRAGMENT) }]);
    const whole = concat(SKELETON, utf8(FRAGMENT), SCRIPT);
    for (const range of ['bytes=0-9', 'bytes=-5', 'bytes=99999999-', 'nonsense']) {
      const embed = await t.read('a.html', '?view=embed', { Range: range });
      expect(embed.status, range).toBe(200);
      expect(embed.headers.get('content-range'), range).toBeNull();
      expect(await bodyOf(embed), range).toEqual(whole);
    }
    const tag = (await t.read('a.html', '?view=embed')).headers.get('etag')!;
    const cached = await t.read('a.html', '?view=embed', { 'If-None-Match': tag });
    expect(cached.status).toBe(304);
    expect(cached.headers.get('etag')).toBe(tag);
    for (const other of [(await t.read('a.html')).headers.get('etag')!, `"${sha256(utf8(FRAGMENT))}"`])
      expect((await t.read('a.html', '?view=embed', { 'If-None-Match': other })).status).toBe(200);
  });
});

// …?view=mark (kb/plans/2026-12-23-viewer-annotation/index.md): the page of the viewer that can be marked, markDocument's
// text; one too large for that is the page as without the script.
describe('?view=mark：带标注脚本的网页', () => {
  const MARK = utf8(PAGE_MARKS_SCRIPT);

  it('片段补外壳、去掉自带的 CSP，末尾是脚本；ETag 和别的视图都不同，对上回 304；别的类型还是原文件', async () => {
    const own = '<!doctype html><meta http-equiv="Content-Security-Policy" content="script-src none"><p>1</p>';
    const t = await submitted([
      { name: 'a.html', bytes: utf8(FRAGMENT) },
      { name: 'own.html', bytes: utf8(own) },
      { name: 'a.md', bytes: utf8('# 1') },
    ]);
    const mark = await t.read('a.html', '?view=mark', { Range: 'bytes=0-3' });
    expect(mark.status).toBe(200);
    expect(mark.headers.get('content-security-policy')).toBe("sandbox allow-scripts; frame-ancestors 'self'");
    expect(mark.headers.get('cache-control')).toBe('private, no-cache');
    const tag = mark.headers.get('etag')!;
    await expectBody(mark, concat(SKELETON, utf8(FRAGMENT), MARK));
    for (const view of ['', '?view=page', '?view=embed'])
      expect((await t.read('a.html', view)).headers.get('etag')).not.toBe(tag);
    expect((await t.read('a.html', '?view=mark', { 'If-None-Match': tag })).status).toBe(304);
    await expectBody(await t.read('own.html', '?view=mark'), concat(utf8('<!doctype html><p>1</p>'), MARK));
    await expectBody(await t.read('a.md', '?view=mark'), utf8('# 1'));
  });

  it('超过 10 MiB：没有脚本，和 ?view=page 一样', async () => {
    const bytes = new Uint8Array(MARK_LIMIT + 1).fill(32);
    bytes.set(utf8(FRAGMENT));
    const t = await submitted([{ name: 'big.html', bytes }]);
    const mark = await t.read('big.html', '?view=mark');
    expect(mark.headers.get('etag')).toBe((await t.read('big.html', '?view=page')).headers.get('etag'));
    await expectBody(mark, concat(SKELETON, bytes));
  });
});

describe('?view=embed：别的类型和不带参数时一样', () => {
  it.each([
    ['notes.md', '<title>not html</title>'],
    ['chart.svg', '<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
    ['page.txt', '<title>text</title>'],
  ])('%s：原样的字节、ETag 和缓存，支持 Range', async (name, text) => {
    const bytes = utf8(text);
    const t = await submitted([{ name, bytes }]);
    const raw = await t.read(name, '');
    const embed = await t.read(name, '?view=embed');
    expect(embed.status).toBe(200);
    await expectBody(embed, bytes);
    for (const header of ['content-type', 'content-length', 'etag', 'cache-control', 'accept-ranges', 'content-security-policy'])
      expect(embed.headers.get(header), header).toBe(raw.headers.get(header));
    const partial = await t.read(name, '?view=embed', { Range: 'bytes=0-3' });
    expect(partial.status).toBe(206);
    await expectBody(partial, bytes.slice(0, 4));
  });
});

describe('?view=embed：从设备读的文件', () => {
  /** A fragment of more than one read: its bytes only on the device. */
  const bigFragment = () => concat(utf8(FRAGMENT), utf8('<p>行</p>\n'.repeat(Math.ceil((FS_READ_BYTES_MAX + MiB) / 10))));

  it('按块读完整个文件再拼，不先读判断用的开头；Range 不管；ETag 对上回 304，一块也不读', async () => {
    const bytes = bigFragment();
    expect(bytes.length).toBeGreaterThan(FS_READ_BYTES_MAX);
    const t = await submitted([{ name: 'big.html', bytes }]);
    expect(t.refs[0]!.stored).toBe(false);
    const embed = await t.read('big.html', '?view=embed', { Range: 'bytes=0-9' });
    expect(embed.status).toBe(200);
    expect(embed.headers.get('accept-ranges')).toBe('none');
    expect(embed.headers.get('cache-control')).toBe('private, no-cache');
    expect(embed.headers.get('content-length')).toBe(String(SKELETON.length + bytes.length + SCRIPT.length));
    await expectBody(embed, concat(SKELETON, bytes, SCRIPT));
    const reads = () => t.run.dispatcher.commandsNamed('fs.readBytes').map((command: any) => [command.payload.offset, command.payload.length]);
    expect(reads()).toEqual([
      [0, FS_READ_BYTES_MAX],
      [FS_READ_BYTES_MAX, bytes.length - FS_READ_BYTES_MAX],
    ]);
    const cached = await t.read('big.html', '?view=embed', { 'If-None-Match': embed.headers.get('etag')! });
    expect(cached.status).toBe(304);
    expect(reads()).toHaveLength(2);
  });

  it(`超过 EMBED_LIMIT（${EMBED_LIMIT} 字节）回 413 file_too_large，一块也不读；?view=page 照常`, async () => {
    const bytes = concat(utf8(FRAGMENT), new Uint8Array(EMBED_LIMIT + 1 - utf8(FRAGMENT).length).fill(0x20));
    const t = await submitted([{ name: 'huge.html', bytes }]);
    expect(await errorOf(await t.read('huge.html', '?view=embed'))).toEqual([413, 'file_too_large']);
    expect(t.run.dispatcher.commandsNamed('fs.readBytes')).toHaveLength(0);
    // A page is read as it is sent: no limit there.
    const page = await t.read('huge.html', '?view=page');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-length')).toBe(String(SKELETON.length + bytes.length));
    await page.body!.cancel();
  });

  it('文件改过带 X-File-Changed，按现在的内容拼；读的过程中又变了 502；不在原处 410，设备离线 503', async () => {
    const t = await submitted([{ name: 'big.html', bytes: bigFragment() }]);
    const path = [...t.run.dispatcher.files.keys()][0]!;
    const changed = concat(utf8('<!doctype html><title>改过</title>'), bigFragment());
    t.run.dispatcher.files.set(path, { bytes: changed, modifiedAt: '2026-11-10T01:00:00.000Z' });
    const embed = await t.read('big.html', '?view=embed');
    expect(embed.status).toBe(200);
    expect(embed.headers.get('x-file-changed')).toBe('1');
    await expectBody(embed, concat(changed, SCRIPT));

    // Changed again between the first chunk and the second.
    const release = t.run.dispatcher.hold('fs.readBytes');
    const before = t.run.dispatcher.commandsNamed('fs.readBytes').length;
    const pending = t.read('big.html', '?view=embed');
    await vi.waitFor(() => expect(t.run.dispatcher.commandsNamed('fs.readBytes')).toHaveLength(before + 1));
    t.run.dispatcher.files.set(path, { bytes: bigFragment(), modifiedAt: '2026-11-10T02:00:00.000Z' });
    release();
    expect(await errorOf(await pending)).toEqual([502, 'file_unreadable']);

    t.run.dispatcher.files.clear();
    expect(await errorOf(await t.read('big.html', '?view=embed'))).toEqual([410, 'file_gone']);
    await t.run.dispatcher.close();
    expect(await errorOf(await t.read('big.html', '?view=embed'))).toEqual([503, 'device_offline']);
  });
});
