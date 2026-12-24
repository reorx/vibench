// The hosted Web against the real relay and Server, no Dispatcher, no Agent: the tunnel harness
// (relay, recording proxy, Server joined by invite) with the hosted Web built for this run's relay
// address and served on localhost:<port>, which is the Server's VIBENCH_WEB_ORIGIN and so the
// passkeys' RP; its page sandbox (where HTML artifacts run) on another port, as the release builds
// it. Browsers are Playwright's Chromium and WebKit; the pairing a pairing link gives the page is
// written into IndexedDB by the harness. One check file builds the hosted Web once, for one fixed set
// of ports (ports.ts), serves it for all its tests and keeps one browser of each kind; every test gets
// its own relay, Server and proxy on those ports, and its own browser contexts (closeHostedFile ends
// what the file shares, suite.ts does it after the last test).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Browser, type BrowserContext, type CDPSession, type Page, chromium, webkit } from 'playwright';
import { Api } from '../api.ts';
import { buildCli } from '../cli.ts';
import { buildDispatcher, startDispatcher } from '../dispatcher.ts';
import { type Child, E2E_DIR, Run } from '../run.ts';
import { freePort, startServer } from '../server.ts';
import { type TestDevice, versions } from '../tunnel/device.ts';
import { TunnelHarness, hostCli, hostConnected, hostPublicKey } from '../tunnel/harness.ts';
import { parseOffer } from '../tunnel/offer.ts';
import { SoftAuthenticator } from '../tunnel/soft-authenticator.ts';
import { waitFor } from '../wait.ts';
import { type HostedPorts, freeSlot } from './ports.ts';
import { type BrowserPush, browserPush } from './push-browser.ts';
import { PushSink } from './push-sink.ts';
import {
  type HostedBuild,
  type HostedSite,
  type Pairing,
  type ReleaseSite,
  buildHostedWeb,
  readPairing,
  serveHostedWeb,
  serveSandbox,
  writePairing,
} from './web.ts';

export const HOST_NAME = 'Atlas';
export const HOSTED_DEVICE = 'dsp_hosted';
const LOOPBACK_DIRECT_ORIGINS = 'ws://127.0.0.1:*';

/**
 * The relay's rate for new device pairs from one address (five at once, then one every six seconds)
 * raised, for checks that are not about it: a test opens pages, tabs, reference devices and
 * reconnects from one loopback address, and spent most of its time waiting for the refill. The
 * anonymous limits, the ones the pages run into on purpose, stay as in production.
 */
export const DEVICE_RATE_RAISED = { deviceBurst: 100, devicePerMinute: 6000 };

export interface HostedOptions {
  /** Another API version for the host than this checkout's (src/hosted/version-hook.ts). */
  hostApiVersion?: number;
  /** Logins that last this many milliseconds (src/hosted/login-ttl-hook.ts), not days. */
  loginTtlMs?: number;
  /** A passkey login's user verification counts this many milliseconds (src/hosted/verify-window-hook.ts), not five minutes. */
  verifyWindowMs?: number;
  /** Open streams are pinged and their logins checked again this often (src/hosted/server-timing-hook.ts), not every 15 seconds. */
  recheckMs?: number;
  /**
   * Web Push for real in the page and its service worker: the Server sends to `harness.push`
   * (src/hosted/push-hook.ts, push-sink.ts), browsers are full Chromium with notifications allowed
   * and a push subscription the check holds (src/hosted/push-browser.ts). `retryMs`: the one retry
   * after a failed push waits this long instead of 30 seconds.
   */
  push?: { retryMs?: number };
  /** Relay limits other than its defaults (src/hosted/relay-limits-hook.ts). */
  relayLimits?: Record<string, number>;
  /** The host's Server records every request that reaches it: `harness.tunnel.hostRequests()`. */
  recordHostRequests?: boolean;
  /** Allow loopback direct URLs in the file's hosted build and give each host a direct port. */
  direct?: boolean;
  /** Close an anonymous direct connection this soon instead of after one minute. */
  directAnonymousMs?: number;
  /** Server and hosted Web of another checkout (its root), on a build of its own. */
  checkout?: string;
  /** A database the Server starts on, and more environment for it; `keepNothing`: no logs left (TunnelOptions). */
  database?: string;
  serverEnv?: Record<string, string>;
  keepNothing?: boolean;
}

export interface HostedPage {
  context: BrowserContext;
  page: Page;
  /** Uncaught errors and console errors, CSP violations included. */
  errors: string[];
  /** Every document load of the page, reloads included, in order. */
  navigations: string[];
}

export type Session = { value: string; expiresAt: number };

/** A passkey registered by the harness: the login, and what the relay must never see of the registration. */
export interface Enrolment {
  session: Session;
  token: string;
  userHandle: string;
  /** Holds the passkey: logs in again with it (HostedHarness.login), as another device of a synced key. */
  authenticator: SoftAuthenticator;
  /** The channel it registered on, bound to `session`; only when asked to keep it open. */
  device?: TestDevice;
}

/** Chromium's virtual authenticator on one page (CDP): user-verifying, with resident keys. */
export interface VirtualAuthenticator {
  cdp: CDPSession;
  /** Undefined until one is added: a ceremony started before waits for it. */
  id?: string;
  add(): Promise<string>;
  /** false: the next ceremony fails the way a cancelled system panel does (NotAllowedError). */
  verified(yes: boolean): Promise<void>;
  /** The credentials it holds now (CDP's form: credentialId, rpId, userHandle, privateKey, …). */
  credentials(): Promise<VirtualCredential[]>;
  /** Takes one out, as a person passing it over in the system picker; put() gives it back. */
  take(credentialId: string): Promise<VirtualCredential>;
  put(credential: VirtualCredential): Promise<void>;
}

/** A credential in CDP's form (WebAuthn.Credential): credentialId, rpId, userHandle, privateKey, signCount, … */
type VirtualCredential = { credentialId: string; rpId?: string; userHandle?: string };

/** Another host on the same relay and hosted origin: its own Server, database, relay state and user. */
export interface OtherHost {
  name: string;
  hostId: string;
  pairingLink(): Promise<string>;
  passkeys(): Promise<{ id: string; name: string; usable: boolean }[]>;
}

/** What one check file shares: the build for its ports, its static site and page sandbox. */
interface HostedFile {
  ports: HostedPorts;
  dir: string;
  web: HostedBuild;
  site: ReleaseSite;
  sandbox: HostedSite;
  /** Builds of the same ports with another API version, made when a test first wants one. */
  releases: Map<number, HostedBuild>;
}

let hostedFile: Promise<HostedFile> | undefined;
/** The file's browsers: Chromium's headless shell, the full Chromium (push), WebKit. */
const browsers = new Map<string, Promise<Browser>>();

/** The build and its two sites, once per file: the first free slot of ports whose sites can listen. */
async function shared(directOrigins: string | undefined): Promise<HostedFile> {
  hostedFile ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vibench-hosted-web-'));
    for (let from = 0; ; ) {
      const { index, ports } = await freeSlot(from);
      const web = buildHostedWeb(dir, {
        origin: `http://localhost:${ports.site}`,
        relayUrl: `ws://127.0.0.1:${ports.proxy}/ws`,
        sandboxOrigin: `http://localhost:${ports.sandbox}`,
        directOrigins,
      });
      const site = await serveHostedWeb(web, ports.site).catch(() => undefined);
      const sandbox = site && (await serveSandbox(web, ports.sandbox).catch(() => undefined));
      if (site && sandbox) return { ports, dir, web, site, sandbox, releases: new Map() };
      // Taken since freeSlot looked: the next slot, built again for its ports.
      await site?.close();
      from = index + 1;
    }
  })();
  return hostedFile;
}

/** Ends what the check file shared: its browsers, its sites and its build. */
export async function closeHostedFile(): Promise<void> {
  const file = hostedFile;
  hostedFile = undefined;
  const open = [...browsers.values()];
  browsers.clear();
  for (const browser of open) await (await browser.catch(() => undefined))?.close().catch(() => {});
  // A build that failed has nothing to close (its directory is in the system's temporary files).
  const made = await file?.catch(() => undefined);
  if (!made) return;
  await made.site.close();
  await made.sandbox.close();
  for (const { dir } of [made, ...made.releases.values()]) rmSync(dir, { recursive: true, force: true });
}

export class HostedHarness {
  readonly tunnel: TunnelHarness;
  readonly origin: string;
  /** Where the Server's Web Push goes, with `push`. */
  readonly push?: PushSink;
  web!: HostedBuild;
  site!: ReleaseSite;
  /** The page sandbox, http://localhost:<another port>: the build's sandbox/ only, with its sandbox CSP. */
  sandbox!: HostedSite;
  private readonly port: number;
  /** Its own build and sites (another checkout's), closed with it; otherwise the file's. */
  private own = false;
  private readonly contexts = new Set<BrowserContext>();
  private readonly pages: Page[] = [];
  private readonly others: Run[] = [];
  private readonly pushes = new Map<BrowserContext, BrowserPush>();

  private constructor(port: number, options: HostedOptions, push?: PushSink, proxyPort?: number) {
    this.port = port;
    this.origin = `http://localhost:${port}`;
    this.push = push;
    this.tunnel = new TunnelHarness({
      webOrigin: this.origin,
      hostName: HOST_NAME,
      hostApiVersion: options.hostApiVersion,
      loginTtlMs: options.loginTtlMs,
      verifyWindowMs: options.verifyWindowMs,
      recheckMs: options.recheckMs,
      push: push ? { sink: push.url, retryMs: options.push?.retryMs } : undefined,
      relayLimits: options.relayLimits,
      recordRequests: options.recordHostRequests,
      proxyPort,
      direct: options.direct,
      directAnonymousMs: options.directAnonymousMs,
      logsIn: join(E2E_DIR, 'tmp', 'hosted'),
      checkout: options.checkout,
      database: options.database,
      serverEnv: options.serverEnv,
      keepNothing: options.keepNothing,
    });
  }

  /**
   * A relay, a Server joined to it and the proxy, with the file's hosted Web (or, of another checkout,
   * a build of its own on ports of its own). The previous test's harness must be closed:
   * the ports are the same.
   */
  static async start(options: HostedOptions = {}): Promise<HostedHarness> {
    const push = options.push ? await new PushSink().start() : undefined;
    const directOrigins = options.direct ? LOOPBACK_DIRECT_ORIGINS : undefined;
    const file = options.checkout ? undefined : await shared(directOrigins);
    const harness = file
      ? new HostedHarness(file.ports.site, options, push, file.ports.proxy)
      : new HostedHarness(await freePort(), options, push);
    try {
      await harness.tunnel.start();
      if (file) {
        // What the sites were asked is this test's.
        file.site.reset(file.web);
        file.site.asked.length = 0;
        file.sandbox.asked.length = 0;
        Object.assign(harness, { web: file.web, site: file.site, sandbox: file.sandbox });
        return harness;
      }
      harness.own = true;
      const sandboxPort = await freePort();
      harness.web = buildHostedWeb(join(harness.tunnel.run.root, 'web'), {
        origin: harness.origin,
        relayUrl: harness.tunnel.url,
        sandboxOrigin: `http://localhost:${sandboxPort}`,
        directOrigins,
        webDir: options.checkout && join(options.checkout, 'apps', 'web'),
      });
      harness.site = await serveHostedWeb(harness.web, harness.port);
      harness.sandbox = await serveSandbox(harness.web, sandboxPort);
      return harness;
    } catch (error) {
      await harness.close().catch(() => {});
      throw error;
    }
  }

  /** Another release of the file's hosted Web, with this API version; not on the site until `site.publish`. */
  async release(apiVersion: number): Promise<HostedBuild> {
    const { web, releases } = await shared(undefined);
    let release = releases.get(apiVersion);
    if (!release) {
      const { origin, relayUrl, sandboxOrigin } = web;
      const build = `e2e-${apiVersion}`;
      release = buildHostedWeb(mkdtempSync(join(tmpdir(), 'vibench-hosted-web-')), {
        origin, relayUrl, sandboxOrigin, build, apiVersion,
      });
      releases.set(apiVersion, release);
    }
    return release;
  }

  setDirect(): Promise<string> {
    return this.tunnel.setDirect();
  }

  clearDirect(): Promise<void> {
    return this.tunnel.clearDirect();
  }

  get proxy() {
    return this.tunnel.proxy;
  }

  /** What a device paired with this host holds; with a session, it is logged in too. */
  pairing(session?: Session): Pairing {
    return {
      relayUrl: this.tunnel.url,
      hostId: this.tunnel.hostId,
      pinnedKey: hostPublicKey(this.tunnel.stateDir),
      hostName: HOST_NAME,
      ...(session ? { session } : {}),
    };
  }

  /** The login of a passkey registered by enrolment(), for a browser to be given. */
  async enrol(name = 'harness passkey'): Promise<Session> {
    return (await this.enrolment(name)).session;
  }

  /** A new pairing link from the local entry (account page / `relay pair-link`); it supersedes the last one. */
  async pairingLink(): Promise<string> {
    const link = await this.tunnel.localApi('POST', '/api/passkey-links');
    if (link.status !== 200) throw new Error(`no pairing link: ${link.status} ${JSON.stringify(link.json)}`);
    return link.json.url as string;
  }

  /** The host's passkeys, as the local account page lists them. */
  async passkeys(): Promise<{ id: string; name: string; usable: boolean }[]> {
    return (await this.tunnel.localApi('GET', '/api/passkeys')).json.passkeys;
  }

  /**
   * A passkey registered through the tunnel by the reference device (src/tunnel/device.ts) with the
   * soft authenticator, signed for this hosted origin, from a pairing link made on the local entry.
   * With `keep`, the channel it registered on stays open, idle, bound to the login.
   */
  async enrolment(name = 'harness passkey', { keep = false }: { keep?: boolean } = {}): Promise<Enrolment> {
    const { token } = parseOffer(await this.pairingLink(), this.origin);
    // A device of the host's own versions: the host may be playing an older or newer one.
    const device = await this.tunnel.device(this.tunnel.pin, { ...versions, apiVersion: this.tunnel.hostApiVersion });
    const options = await device.request('/api/auth/passkey/register/options', 'POST', { token });
    const authenticator = new SoftAuthenticator();
    const response = authenticator.register({
      challenge: options.json.challenge,
      origin: this.origin,
      rpId: 'localhost',
      userId: options.json.user.id,
    });
    const registered = await device.request('/api/auth/passkey/register', 'POST', { token, name, response });
    if (registered.status !== 200) throw new Error(`enrol failed: ${registered.status} ${registered.text}`);
    if (!keep) device.close();
    return {
      session: sessionOf(registered.headers),
      token,
      userHandle: authenticator.userHandle!,
      authenticator,
      ...(keep ? { device } : {}),
    };
  }

  /**
   * Another login with an enrolled passkey, on a channel of its own (another device of a synced key).
   * With `keep`, that channel stays open, idle, bound to the login.
   */
  async login(authenticator: SoftAuthenticator, { keep = false }: { keep?: boolean } = {}): Promise<{ session: Session; device?: TestDevice }> {
    const device = await this.tunnel.device(this.tunnel.pin, { ...versions, apiVersion: this.tunnel.hostApiVersion });
    const options = await device.request('/api/auth/passkey/login/options', 'POST');
    const login = await device.request(
      '/api/auth/passkey/login',
      'POST',
      authenticator.login({ challenge: options.json.challenge, origin: this.origin, rpId: 'localhost' }),
    );
    if (login.status !== 200) throw new Error(`login failed: ${login.status} ${login.text}`);
    if (!keep) device.close();
    return { session: sessionOf(login.headers), ...(keep ? { device } : {}) };
  }

  /**
   * With `push`, Chromium is the full browser in its new headless mode (Playwright's `chromium`
   * channel): the headless shell refuses notification permission, so it could show none.
   */
  async browser(kind: 'chromium' | 'webkit' = 'chromium'): Promise<Browser> {
    const key = kind === 'chromium' && this.push ? 'chromium-full' : kind;
    let browser = browsers.get(key);
    if (!browser) {
      browser =
        kind === 'chromium'
          ? chromium.launch({ headless: true, ...(this.push ? { channel: 'chromium' } : {}) })
          : webkit.launch({ headless: true });
      browsers.set(key, browser);
    }
    return browser;
  }

  /** The push subscription this context's browser holds (with `push`), set up by open(). */
  browserPush(context: BrowserContext): BrowserPush {
    const push = this.pushes.get(context);
    if (!push) throw new Error('no push in this context: start the harness with push and open a page in it');
    return push;
  }

  /**
   * A new browser context on the hosted site, paired with this host (and logged in when `session` is
   * given), at `path`. With `pair: false` it stays at「连接你的 Mac」.
   */
  async open({
    session,
    path = '/',
    pair = true,
    kind = 'chromium',
    context,
  }: {
    session?: Session;
    path?: string;
    pair?: boolean;
    kind?: 'chromium' | 'webkit';
    context?: BrowserContext;
  } = {}): Promise<HostedPage> {
    context ??= await (await this.browser(kind)).newContext({ viewport: { width: 1280, height: 860 } });
    // The browser outlives this test; its contexts (cookies, storage, service workers) do not.
    this.contexts.add(context);
    if (this.push && kind === 'chromium' && !this.pushes.has(context)) {
      await context.grantPermissions(['notifications'], { origin: this.site.url });
      this.pushes.set(context, await browserPush(context));
    }
    const page = await context.newPage();
    this.pages.push(page);
    const seen: HostedPage = { context, page, errors: [], navigations: [] };
    page.on('pageerror', (error) => seen.errors.push(String(error)));
    page.on('console', (message) => {
      if (message.type() === 'error') seen.errors.push(message.text());
    });
    // Document loads only: the app's own route changes are navigations too, but not reloads.
    page.on('load', () => seen.navigations.push(page.url()));
    await page.goto(`${this.site.url}/`);
    await page.getByRole('heading', { name: '连接你的 Mac' }).waitFor();
    if (pair) {
      await page.evaluate(writePairing, this.pairing(session));
      await page.goto(`${this.site.url}${path}`);
    }
    return seen;
  }

  /** The pairing slot of the page's origin, as IndexedDB holds it now. */
  async stored(page: Page): Promise<Record<string, unknown> | undefined> {
    return page.evaluate(readPairing);
  }

  /**
   * A WebAuthn authenticator in Chromium (CDP), with user verification, for a real registration and
   * login. With `add: false` the page has none yet: a ceremony waits until add() (or times out).
   */
  async authenticator(page: Page, { add = true }: { add?: boolean } = {}): Promise<VirtualAuthenticator> {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    const handle: VirtualAuthenticator = {
      cdp,
      add: async () => {
        const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
          options: {
            protocol: 'ctap2',
            transport: 'internal',
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
          },
        });
        handle.id = authenticatorId;
        return authenticatorId;
      },
      verified: async (yes) => {
        await cdp.send('WebAuthn.setUserVerified', { authenticatorId: handle.id!, isUserVerified: yes });
      },
      credentials: async () =>
        ((await cdp.send('WebAuthn.getCredentials', { authenticatorId: handle.id! })) as { credentials: VirtualCredential[] })
          .credentials,
      take: async (credentialId) => {
        const { credential } = (await cdp.send('WebAuthn.getCredential', { authenticatorId: handle.id!, credentialId })) as {
          credential: VirtualCredential;
        };
        await cdp.send('WebAuthn.removeCredential', { authenticatorId: handle.id!, credentialId });
        return credential;
      },
      put: async (credential) => {
        await cdp.send('WebAuthn.addCredential', { authenticatorId: handle.id!, credential: credential as never });
      },
    };
    if (add) await handle.add();
    return handle;
  }

  /**
   * A Dispatcher for this host (device `dsp_hosted`, Mac mini), online when this returns, and the
   * local entry's Api logged in. Without `agents` the real Agents are disabled. `codexStub` can supply a local model-process
   * fixture. With `agents` the real claude runs and the command line is compiled into the run directory.
   */
  async dispatcher({ agents = false, codexStub }: { agents?: boolean; codexStub?: string } = {}): Promise<{ api: Api; child: Child; cli?: string }> {
    const run = this.tunnel.run;
    const binary = buildDispatcher(run);
    const cli = agents ? buildCli(run) : undefined;
    const child = startDispatcher(run, binary, {
      id: HOSTED_DEVICE,
      name: 'Mac mini',
      serverUrl: this.tunnel.local,
      token: this.tunnel.server.secret,
      env: agents ? {} : { VIBENCH_CLAUDE_PATH: join(run.root, 'claude-disabled'), VIBENCH_CODEX_PATH: codexStub ?? join(run.root, 'codex-disabled') },
    });
    const api = new Api(this.tunnel.local);
    await api.login(this.tunnel.server.username, this.tunnel.server.password);
    await api.waitForDevice(HOSTED_DEVICE, true);
    return { api, child, cli };
  }

  /** Waits until the relay has (or no longer has) device pairs through the proxy. */
  async devices(predicate: (count: number) => boolean, what: string, timeoutMs = 15000): Promise<void> {
    await waitFor(what, () => predicate(this.proxy.devices), { timeoutMs, everyMs: 50 });
  }

  /** A screenshot of every page still open, into the run's log directory. */
  async shoot(name: string): Promise<void> {
    for (const [index, page] of this.pages.entries())
      if (!page.isClosed()) await page.screenshot({ path: join(this.tunnel.run.logDir, `${name}-${index}.png`) });
  }

  /**
   * Another host joined to this relay with this hosted origin as its Web origin: the same RP, as every
   * host has app.vibench.dev. Ends with the harness.
   */
  async otherHost(name: string): Promise<OtherHost> {
    const run = new Run({ prefix: 'vibench-other-host-', logsIn: join(E2E_DIR, 'tmp', 'hosted') });
    this.others.push(run);
    const stateDir = join(run.root, 'host');
    const server = await startServer(run, 'e2e', undefined, {
      VIBENCH_WEB_ORIGIN: this.origin,
      VIBENCH_HOST_NAME: name,
      VIBENCH_RELAY_STATE_DIR: stateDir,
    });
    const { invite } = (await this.tunnel.relayAdmin('invite', 'create', '--note', name)) as { invite: string };
    const { hostId } = await hostCli(run, stateDir, ['join', '--url', this.tunnel.url, '--invite-stdin'], `${invite}\n`);
    await hostConnected(run, stateDir);
    const versions = this.tunnel.localVersions;
    const login = await fetch(`${server.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...versions },
      body: JSON.stringify({ username: server.username, password: server.password }),
    });
    const cookie = login.headers.getSetCookie()[0]!.split(';')[0]!;
    const call = async (method: string, path: string) =>
      (await (await fetch(server.url + path, { method, headers: { cookie, ...versions } })).json()) as any;
    return {
      name,
      hostId: hostId!,
      pairingLink: async () => (await call('POST', '/api/passkey-links')).url,
      passkeys: async () => (await call('GET', '/api/passkeys')).passkeys,
    };
  }

  async close(): Promise<void> {
    for (const context of this.contexts) await context.close().catch(() => {});
    if (this.own) {
      await this.site?.close();
      await this.sandbox?.close();
    }
    await this.push?.close();
    for (const run of this.others.splice(0)) {
      await run.stopAll();
      run.remove();
    }
    await this.tunnel.close();
  }
}

/** The login a tunnel response set (its vibench_session Set-Cookie). */
function sessionOf(headers: [string, string][]): Session {
  const cookie = headers.find(([header, value]) => header === 'set-cookie' && value.startsWith('vibench_session='));
  if (!cookie) throw new Error('no vibench_session cookie in the response');
  return sessionFrom(cookie[1]);
}

/** The IndexedDB form of a vibench_session Set-Cookie: the value, and when Max-Age runs out. */
function sessionFrom(setCookie: string): Session {
  const [pair, ...attributes] = setCookie.split(';').map((part) => part.trim());
  const maxAge = attributes.find((attribute) => attribute.toLowerCase().startsWith('max-age='));
  if (!pair || !maxAge) throw new Error(`not a session cookie: ${setCookie}`);
  return { value: pair.slice(pair.indexOf('=') + 1), expiresAt: Date.now() + Number(maxAge.split('=')[1]) * 1000 };
}
