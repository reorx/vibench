// An agent's own login on the hosted page of a real host (kb/docs/live-browser.md): a passkey held by
// Chromium's virtual authenticator. Added with a pairing link and revoked on the account page, as any
// passkey; nothing here writes to the host or uses a route of its own.
//
//   pnpm live-browser setup            add the passkey (once)
//   pnpm live-browser open             a logged-in browser until Ctrl-C, driven through its CDP port
//   pnpm live-browser forget           delete what this Mac keeps (after the passkey was deleted)
import { agentCheckKey } from '@vibench/connection/usage';
import { markAgentCheck } from './live-browser-usage.ts';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { type BrowserContext, type CDPSession, type Page, chromium } from 'playwright';
import { loggedIn, logIn, LONG } from './live-browser-login.ts';
import { freshCredential, pairLinkIn } from './live-browser-parts.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    /** Where the passkey and the browser profile are kept. Outside the repository, this user only. */
    dir: { type: 'string', default: join(homedir(), '.config', 'vibench-live-browser') },
    /** The passkey's name on the account page. */
    name: { type: 'string', default: 'Agent 走查' },
    /** `-`: read the pairing link from standard input instead of asking the live host for one. */
    link: { type: 'string' },
    port: { type: 'string', default: '9333' },
    headed: { type: 'boolean', default: false },
  },
});

const dir = resolve(values.dir);
const profile = join(dir, 'profile');
const saved = join(dir, 'passkey.json');

interface Credential {
  credentialId: string;
  signCount: number;
  [field: string]: unknown;
}
interface Saved {
  origin: string;
  name: string;
  createdAt: string;
  credential: Credential;
}

async function launch(port?: string): Promise<BrowserContext> {
  await mkdir(profile, { recursive: true });
  await chmod(dir, 0o700);
  return chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: !values.headed,
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
    args: port ? [`--remote-debugging-port=${port}`] : [],
  });
}

/** A user-verifying authenticator with resident keys on one page; it lasts as long as the CDP session. */
async function authenticator(page: Page): Promise<{ cdp: CDPSession; id: string }> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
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
  return { cdp, id: authenticatorId };
}

function pairingLink(): Promise<string> {
  if (values.link === '-') return text(process.stdin).then(pairLinkIn);
  const vibench = join(homedir(), '.vibench', 'bin', 'vibench');
  return Promise.resolve(pairLinkIn(execFileSync(vibench, ['pair-link'], { encoding: 'utf8' })));
}

async function setup(): Promise<void> {
  if (existsSync(saved)) throw new Error(`已经建过（${saved}）。重建前先在账号页删掉它，再 pnpm live-browser forget。`);
  const link = await pairingLink();
  await rm(profile, { recursive: true, force: true });
  const context = await launch();
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    const { cdp, id } = await authenticator(page);
    await page.goto(link);
    await page.getByLabel('这台设备的名字').fill(values.name, { timeout: LONG });
    await page.getByRole('button', { name: '添加通行密钥并连接' }).click();
    await loggedIn(page).waitFor({ timeout: LONG });
    const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId: id });
    const credential = credentials[0] as Credential | undefined;
    if (!credential) throw new Error(`没有拿到通行密钥的私钥。账号页里多出来的「${values.name}」请删掉。`);
    const record: Saved = {
      origin: new URL(link).origin,
      name: values.name,
      createdAt: new Date().toISOString(),
      credential,
    };
    await writeFile(saved, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    console.log(`建好了：账号页「通行密钥」里的「${values.name}」，${record.origin}。本机资料在 ${dir}`);
  } finally {
    await context.close();
  }
}

async function open(): Promise<void> {
  if (!existsSync(saved)) throw new Error(`还没有建过（没有 ${saved}）：pnpm live-browser setup`);
  const record = JSON.parse(readFileSync(saved, 'utf8')) as Saved;
  const context = await launch(values.port);
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    const { cdp, id } = await authenticator(page);
    await cdp.send('WebAuthn.addCredential', {
      authenticatorId: id,
      credential: freshCredential(record.credential, Date.now()) as never,
    });
    await page.addInitScript(markAgentCheck, { origin: record.origin, key: agentCheckKey });
    await page.goto(record.origin);
    await logIn(page);
  } catch (error) {
    await context.close();
    throw error;
  }
  console.log(`已登录 ${record.origin}。操作它：agent-browser --cdp ${values.port} snapshot`);
  console.log('Ctrl-C（或结束这个进程）关掉浏览器。');
  const close = () => void context.close();
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  await new Promise<void>((done) => context.once('close', () => done()));
}

async function forget(): Promise<void> {
  await rm(profile, { recursive: true, force: true });
  await rm(saved, { force: true });
  console.log(`删掉了本机的通行密钥和浏览器资料（${dir}）。主机上的那一条要在账号页删。`);
}

const commands: Record<string, () => Promise<void>> = { setup, open, forget };
const command = commands[positionals[0] ?? ''];
if (!command) {
  console.error('用法：pnpm live-browser setup | open [--port 9333] [--headed] | forget   [--dir <目录>]');
  process.exit(2);
}
try {
  await command();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
