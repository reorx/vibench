import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { OFFER_LIMIT, offerFragment, offerInAddress, offerProblemText, parseOffer } from '../src/lib/pairing/offer.ts';

// The pairing link (kb/plans/2026-10-29-hosted-pwa-relay/pairing-login.md「配对信封与本地解析」):
// `<web origin>/#offer=<canonical base64url of the UTF-8 JSON>`, the JSON exactly
// {format:1, relayUrl, hostId, hostPublicKey, token}. Whatever the page reads that is not exactly
// that is refused, and the page never goes where a link points.

const BUILD = { origin: 'https://app.vibench.dev', relayUrl: 'wss://relay.vibench.dev/ws' };
const HOST_ID = `rh_${'A'.repeat(43)}`;
const KEY = 'q83vEjRWeJq83vEjRWeJq83vEjRWeJq83vEjRWeJq80';
const TOKEN = 'dG9rZW4tdG9rZW4tdG9rZW4tdG9rZW4tdG9rZW4tMDE';

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64url');
const offerJson = (fields: Record<string, unknown> = {}) =>
  JSON.stringify({ format: 1, relayUrl: BUILD.relayUrl, hostId: HOST_ID, hostPublicKey: KEY, token: TOKEN, ...fields });
const link = (json = offerJson(), origin = BUILD.origin) => `${origin}/#offer=${b64(json)}`;

describe('解析配对链接', () => {
  it('Server 生成的链接：读出五项，原样', () => {
    expect(parseOffer(link(), BUILD)).toEqual({
      ok: true,
      offer: { format: 1, relayUrl: BUILD.relayUrl, hostId: HOST_ID, hostPublicKey: KEY, token: TOKEN },
    });
  });

  it('粘贴时首尾的空白和换行不算；中间的不行', () => {
    expect(parseOffer(`  \n${link()}\t \n`, BUILD).ok).toBe(true);
    const [head, tail] = [link().slice(0, 30), link().slice(30)];
    expect(parseOffer(`${head} ${tail}`, BUILD)).toEqual({ ok: false, problem: 'not_link' });
  });

  it('整个输入超过 8192 字节（按 UTF-8 算）：太长，不往下解析', () => {
    expect(OFFER_LIMIT).toBe(8192);
    const padded = link() + ' '.repeat(OFFER_LIMIT - link().length + 1);
    expect(parseOffer(padded, BUILD)).toEqual({ ok: false, problem: 'too_long' });
    // Two bytes each: the limit is bytes, not characters.
    expect(parseOffer('é'.repeat(OFFER_LIMIT / 2 + 1), BUILD)).toEqual({ ok: false, problem: 'too_long' });
  });

  it('不是网址、只有 token、旧的 /passkeys/new#token：不是配对链接', () => {
    expect(parseOffer('', BUILD)).toEqual({ ok: false, problem: 'not_link' });
    expect(parseOffer('随便一段话', BUILD)).toEqual({ ok: false, problem: 'not_link' });
    expect(parseOffer(TOKEN, BUILD)).toEqual({ ok: false, problem: 'not_link' });
    expect(parseOffer(`${BUILD.origin}/passkeys/new#${TOKEN}`, BUILD)).toEqual({ ok: false, problem: 'other_site' });
  });

  it('别的网址、http、带 query、带用户名、路径不是 /：不是这个网页的链接，不会去那里', () => {
    const payload = b64(offerJson());
    for (const text of [
      `https://evil.example/#offer=${payload}`,
      `http://app.vibench.dev/#offer=${payload}`,
      `https://app.vibench.dev/?x=1#offer=${payload}`,
      `https://me@app.vibench.dev/#offer=${payload}`,
      `https://app.vibench.dev/pair#offer=${payload}`,
      `https://app.vibench.dev.evil.example/#offer=${payload}`,
    ])
      expect(parseOffer(text, BUILD), text).toEqual({ ok: false, problem: 'other_site' });
  });

  it('本机构建（没有托管网址）：任何链接都不认', () => {
    expect(parseOffer(link(), { origin: null, relayUrl: null })).toEqual({ ok: false, problem: 'other_site' });
  });

  it('fragment 不是恰好一个 offer：没有配对信息', () => {
    const payload = b64(offerJson());
    expect(parseOffer(`${BUILD.origin}/`, BUILD)).toEqual({ ok: false, problem: 'no_offer' });
    expect(parseOffer(`${BUILD.origin}/#offer=`, BUILD)).toEqual({ ok: false, problem: 'no_offer' });
    expect(parseOffer(`${BUILD.origin}/#token=${payload}`, BUILD)).toEqual({ ok: false, problem: 'no_offer' });
    expect(parseOffer(`${BUILD.origin}/#offer=${payload}&offer=${payload}`, BUILD)).toEqual({
      ok: false,
      problem: 'no_offer',
    });
  });

  it('base64url 不规范（带 =、标准字母表的 + /、末位多余的比特）：配对信息坏了', () => {
    const payload = b64(offerJson());
    const standard = Buffer.from(offerJson(), 'utf8').toString('base64');
    expect(standard).toMatch(/[+/=]/);
    expect(parseOffer(`${BUILD.origin}/#offer=${standard}`, BUILD)).toMatchObject({ ok: false });
    expect(parseOffer(`${BUILD.origin}/#offer=${payload}==`, BUILD)).toMatchObject({ ok: false });
    // The same bytes with the unused bits of the last character set: not canonical.
    let json = offerJson();
    while (Buffer.byteLength(json) % 3 === 0) json += ' ';
    expect(parseOffer(link(json), BUILD).ok).toBe(true);
    const canonical = b64(json);
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const bumped = canonical.slice(0, -1) + alphabet[alphabet.indexOf(canonical.at(-1)!) + 1];
    expect(Buffer.from(bumped, 'base64url').toString('utf8')).toBe(json);
    expect(parseOffer(`${BUILD.origin}/#offer=${bumped}`, BUILD)).toEqual({ ok: false, problem: 'bad_offer' });
  });

  it('不是 UTF-8、不是 JSON、不是对象：配对信息坏了', () => {
    const raw = (bytes: number[]) => `${BUILD.origin}/#offer=${Buffer.from(bytes).toString('base64url')}`;
    expect(parseOffer(raw([0x7b, 0xff, 0xfe, 0x7d]), BUILD)).toEqual({ ok: false, problem: 'bad_offer' });
    expect(parseOffer(link('{format:1}'), BUILD)).toEqual({ ok: false, problem: 'bad_offer' });
    expect(parseOffer(link('[1,2]'), BUILD)).toEqual({ ok: false, problem: 'bad_offer' });
    expect(parseOffer(link('null'), BUILD)).toEqual({ ok: false, problem: 'bad_offer' });
    // A byte order mark is not JSON.
    expect(parseOffer(link(`﻿${offerJson()}`), BUILD)).toEqual({ ok: false, problem: 'bad_offer' });
  });

  it('重复的键（后一个会盖住前一个）、多出或少了键：配对信息坏了', () => {
    const json = offerJson();
    expect(parseOffer(link(`${json.slice(0, -1)},"token":"${TOKEN}"}`), BUILD)).toEqual({
      ok: false,
      problem: 'bad_offer',
    });
    // The same key written with an escape is still the same key.
    expect(parseOffer(link(`${json.slice(0, -1)},"t\\u006fken":"${TOKEN}"}`), BUILD)).toEqual({
      ok: false,
      problem: 'bad_offer',
    });
    expect(parseOffer(link(offerJson({ hostName: 'Atlas' })), BUILD)).toEqual({ ok: false, problem: 'bad_offer' });
    const { token: _token, ...short } = JSON.parse(json) as Record<string, unknown>;
    expect(parseOffer(link(JSON.stringify(short)), BUILD)).toEqual({ ok: false, problem: 'bad_offer' });
  });

  it('format 不是数字 1、hostId 不对、公钥或 token 不是 32 字节：配对信息坏了', () => {
    for (const fields of [
      { format: 2 },
      { format: '1' },
      { hostId: 'rh_short' },
      { hostId: `rx_${'A'.repeat(43)}` },
      { hostPublicKey: KEY.slice(0, -2) },
      { hostPublicKey: 42 },
      { token: TOKEN.slice(0, -1) },
      { token: `${TOKEN}A` },
    ])
      expect(parseOffer(link(offerJson(fields)), BUILD), JSON.stringify(fields)).toEqual({
        ok: false,
        problem: 'bad_offer',
      });
  });

  it('中转地址不是这个构建的：不连', () => {
    for (const relayUrl of [
      'wss://relay.evil.example/ws',
      'wss://relay.vibench.dev/ws?x=1',
      'wss://relay.vibench.dev/other',
      'ws://relay.vibench.dev/ws',
      'wss://u@relay.vibench.dev/ws',
    ])
      expect(parseOffer(link(offerJson({ relayUrl })), BUILD), relayUrl).toEqual({
        ok: false,
        problem: 'other_relay',
      });
  });

  it('测试构建的环回中转（构建里写明的）可以；生产构建不认环回', () => {
    const local = { origin: 'http://127.0.0.1:4623', relayUrl: 'ws://127.0.0.1:4790/ws' };
    expect(parseOffer(link(offerJson({ relayUrl: local.relayUrl }), local.origin), local).ok).toBe(true);
    expect(parseOffer(link(offerJson({ relayUrl: local.relayUrl })), BUILD)).toEqual({
      ok: false,
      problem: 'other_relay',
    });
  });

  it('每种问题都有说法；格式问题都说「不是配对链接」那一类', () => {
    expect(offerProblemText('not_link')).toContain('不是配对链接');
    expect(offerProblemText('too_long')).toContain('不是配对链接');
    for (const problem of ['other_site', 'no_offer', 'bad_offer', 'other_relay'] as const)
      expect(offerProblemText(problem)).not.toBe('');
  });
});

describe('地址栏里的配对链接', () => {
  it('换网页时把配对信息写回地址：刷新后的网页读出一样的五项', () => {
    const bytes = (length: number) =>
      fc.uint8Array({ minLength: length, maxLength: length }).map((value) => Buffer.from(value).toString('base64url'));
    const offers = fc.record({
      format: fc.constant(1 as const),
      relayUrl: fc.constant(BUILD.relayUrl),
      hostId: bytes(32).map((id) => `rh_${id}`),
      hostPublicKey: bytes(32),
      token: bytes(32),
    });
    fc.assert(
      fc.property(offers, (offer) => {
        const opened = offerInAddress(`${BUILD.origin}/${offerFragment(offer)}`)!;
        expect(opened.cleaned).toBe('/');
        expect(parseOffer(opened.link, BUILD)).toEqual({ ok: true, offer });
      }),
    );
  });

  it('带 #offer= 的地址：记下原链接，清掉 fragment 后的地址只剩路径和 query', () => {
    expect(offerInAddress(link())).toEqual({ link: link(), cleaned: '/' });
    expect(offerInAddress(`${BUILD.origin}/issues/x?y=1#offer=abc`)).toEqual({
      link: `${BUILD.origin}/issues/x?y=1#offer=abc`,
      cleaned: '/issues/x?y=1',
    });
  });

  it('格式不对、空的、和别的 fragment 混在一起的 offer 一样清掉', () => {
    expect(offerInAddress(`${BUILD.origin}/#offer=`)?.cleaned).toBe('/');
    expect(offerInAddress(`${BUILD.origin}/#a=1&offer=zz`)?.cleaned).toBe('/');
  });

  it('没有 offer 的地址不动', () => {
    expect(offerInAddress(`${BUILD.origin}/`)).toBeUndefined();
    expect(offerInAddress(`${BUILD.origin}/issues/x#section`)).toBeUndefined();
    expect(offerInAddress(`${BUILD.origin}/#offers`)).toBeUndefined();
  });
});
