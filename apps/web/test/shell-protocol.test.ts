import { describe, expect, it } from 'vitest';
import { readNoticeMessage } from '../src/lib/notice-intent.ts';
import {
  isShellAsk,
  pageRecordPath,
  readPageRecord,
  readShellAnswer,
  readShellReady,
  readShellUse,
  SHELL_ASK,
  SHELL_NOT_THERE,
  SHELL_READY,
  SHELL_USE,
  SHELL_USED,
} from '../src/lib/shell-protocol.ts';
import { DownloadBroker } from '../sw/download.ts';
import messages from './fixtures/shell-messages.json' with { type: 'json' };
import { build, recordOf, versions } from './support/shell-site.ts';

// What the hosted page's service worker and the page say to each other about the offline shell
// (kb/plans/2026-11-05-hosted-offline-shell.md, kb/plans/2026-12-24-continuous-release/phone-page.md): which
// build the worker serves, the page of the Mac's versions asked for, and the site's record of a page.

describe('外壳的消息', () => {
  it('worker 说它服务哪个构建：只认这个形状，别的消息（下载、通知）不算；旧 worker 不说版本', () => {
    expect(readShellReady({ type: SHELL_READY, build: 'abc', ...versions(3) })).toEqual({ build: 'abc', versions: versions(3) });
    expect(readShellReady({ type: SHELL_READY, build: 'abc' })).toEqual({ build: 'abc' });
    for (const other of [
      { type: SHELL_READY },
      { type: SHELL_READY, build: '' },
      { type: SHELL_READY, build: 1 },
      { type: 'vibench:notice', entry: '/' },
      { type: 'registered' },
      'vibench:shell-ready',
      null,
    ]) {
      expect(readShellReady(other)).toBeUndefined();
    }
  });

  it('页面问 worker 的构建', () => {
    expect(isShellAsk({ type: SHELL_ASK })).toBe(true);
    expect(isShellAsk({ type: 'download', id: 'dl_1' })).toBe(false);
    expect(isShellAsk(undefined)).toBe(false);
  });

  it('页面要 Mac 那一对：两个版本都是正整数才算', () => {
    expect(readShellUse({ type: SHELL_USE, ...versions(3, 2) })).toEqual(versions(3, 2));
    for (const other of [
      { type: SHELL_USE },
      { type: SHELL_USE, ...versions(0) },
      { type: SHELL_USE, apiVersion: '3', tunnelVersion: 1 },
      { type: SHELL_USE, apiVersion: 1.5, tunnelVersion: 1 },
      { type: SHELL_ASK, ...versions(3) },
      null,
    ])
      expect(readShellUse(other)).toBeUndefined();
  });

  it('worker 的回答：认不出的都算没换成，不当成站上没有', () => {
    expect(readShellAnswer({ type: SHELL_USED, build: 'abc' })).toEqual({ type: SHELL_USED, build: 'abc' });
    expect(readShellAnswer({ type: SHELL_NOT_THERE, reason: 'none' })).toEqual({ type: SHELL_NOT_THERE, reason: 'none' });
    for (const other of [{ type: SHELL_NOT_THERE, reason: 'later' }, { type: SHELL_USED }, { type: 'x' }, undefined])
      expect(readShellAnswer(other)).toEqual({ type: SHELL_NOT_THERE, reason: 'offline' });
  });
});

describe('只加不改：旧网页发的，新 worker 都认得；新 worker 发的，旧网页都认得', () => {
  it('网页发给 worker 的样例，各归各的读法', () => {
    const { pageToWorker } = messages;
    for (const { means, message } of pageToWorker) {
      const read = { ask: isShellAsk(message), use: readShellUse(message) !== undefined };
      expect(read, JSON.stringify(message)).toEqual({ ask: means === 'ask', use: means === 'use' });
    }
    expect(new Set(pageToWorker.map(({ means }) => means))).toEqual(new Set(['ask', 'use', 'download']));
  });

  it('旧网页登记的下载照样送完：登记、认领、照样例发内容、结束', async () => {
    for (const { message } of messages.pageToWorker.filter(({ means }) => means === 'download')) {
      const broker = new DownloadBroker({ clients: { get: async () => ({}) }, generation: async () => message.generation });
      const { port1, port2 } = new MessageChannel();
      const said: unknown[] = [];
      port1.onmessage = ({ data }: MessageEvent<{ type: string }>) => {
        said.push(data);
        if (data.type !== 'claimed') return;
        for (const sent of messages.pageOnDownloadPort) {
          const chunk = 'bytes' in sent ? { data: new TextEncoder().encode(sent.bytes).buffer } : {};
          port1.postMessage({ ...sent.message, ...chunk });
        }
      };

      broker.register(message, { id: 'page' }, port2 as never);
      const response = await broker.respond(`/__download/${message.id}`);

      expect(await response.text()).toBe('hello');
      port1.close();
      // Only what the samples have, so what a page before knows.
      const known = messages.workerOnDownloadPort.map(({ message: { type } }) => type);
      for (const each of said) expect(known).toContain((each as { type: string }).type);
    }
  });

  it('worker 发给网页的样例，网页都读得出', () => {
    for (const { means, message } of messages.workerToPage) {
      const name = JSON.stringify(message);
      if (means === 'ready') expect(readShellReady(message), name).toMatchObject({ build: message.build });
      else if (means === 'notice') expect(readNoticeMessage(message), name).toEqual(message);
      else expect(readShellAnswer(message), name).toEqual(message);
    }
  });
});

describe('站上一对版本的网页记录', () => {
  const RECORD = recordOf(build('abc', { 'index.html': '<html></html>', 'assets/a.js': 'a' }));

  it('在 pages/<接口版本>-<隧道版本>.json', () => {
    expect(pageRecordPath(versions(191, 2))).toBe('pages/191-2.json');
  });

  it('照发布脚本写的读；缺一样、不是记录的都不认', () => {
    expect(readPageRecord(JSON.parse(JSON.stringify(RECORD)))).toEqual(RECORD);
    for (const other of [
      { ...RECORD, schema: 2 },
      { ...RECORD, build: '../x' },
      { ...RECORD, cache: 'other' },
      { ...RECORD, csp: '' },
      { ...RECORD, files: { 'assets/a.js': RECORD.files['assets/a.js'] } },
      { ...RECORD, files: { 'index.html': 'not a digest' } },
      '<html></html>',
      null,
    ])
      expect(readPageRecord(other)).toBeUndefined();
  });
});
