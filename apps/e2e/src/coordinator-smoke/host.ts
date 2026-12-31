import { BUILTIN_PREFERENCE_YAML, modelText } from '@vibench/prompts';
import { type SmokeChoice } from './model.ts';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium, type Browser, type Page } from 'playwright';
import type { AgentEntry } from '../../../../packages/http/src/agent-directory.ts';
import type { DeviceDetail } from '../../../../packages/http/src/common.ts';
import type { CoordinatorLifecycleResponse } from '../../../../packages/http/src/coordinators.ts';
import { Api, ApiRequestError } from '../api.ts';
import { claudeProxy } from '../claude-proxy.ts';
import { readStackState, stackApi } from '../coordinator-stack.ts';
import { isAlive } from '../processes.ts';
import { STACK_DEVICE, type ShutdownResult, type StackState } from '../stack.ts';
import { routerQuietSince } from './evidence.ts';
import { requireEvidence, SmokeFailure, waitForEvidence } from './run.ts';

const exec = promisify(execFile);
const stackScript = fileURLToPath(new URL('../../scripts/stack.ts', import.meta.url));
const packageDir = fileURLToPath(new URL('../../', import.meta.url));
const requestTimeout = 15_000;

export const worker = 'notes';

export function saveJson(dir: string, file: string, value: unknown): void {
  writeFileSync(join(dir, file), JSON.stringify(value, null, 2) + '\n');
}

export async function git(repo: string, ...args: string[]): Promise<string> {
  return (await exec('git', ['-C', repo, ...args], { timeout: 10_000 })).stdout.trimEnd();
}

function readCleanup(dir: string): ShutdownResult | undefined {
  const path = join(dir, 'cleanup.json');
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as ShutdownResult) : undefined;
}

/** Owns only the stack whose state path and child pid were allocated by this run. */
export class SmokeHost {
  readonly dir: string;
  readonly signal: AbortSignal;
  readonly stateFile: string;
  readonly logsIn: string;
  private stackProcess?: ChildProcess;
  private exited?: Promise<number | null>;
  private exitCode?: number | null;
  private browser?: Browser;
  private page?: Page;
  private state?: StackState;
  api?: Api;
  coordinator?: string;

  readonly choice: SmokeChoice;
  constructor(dir: string, signal: AbortSignal, choice: SmokeChoice) {
    this.choice = choice;
    this.dir = dir;
    this.signal = signal;
    this.stateFile = join(dir, 'stack-state.json');
    this.logsIn = join(dir, 'stack');
    mkdirSync(this.logsIn);
    mkdirSync(join(dir, 'screenshots'));
  }

  requestSignal = (): AbortSignal => AbortSignal.any([this.signal, AbortSignal.timeout(requestTimeout)]);

  private stackEnv(proxy: string) {
    return { ...process.env, VIBENCH_STACK_STATE: this.stateFile, VIBENCH_CLAUDE_PROXY: proxy };
  }

  async start(): Promise<string> {
    let proxy: string;
    try {
      proxy = claudeProxy();
      const { agent, model } = this.choice;
      if (agent === 'claude') {
        requireEvidence(proxy !== 'none', 'environment', 'Claude 需要配置 HTTP(S) 代理');
        // No API credentials. A response through the CONNECT tunnel proves transport reachability.
        const result = await exec(
          'curl',
          [
            '--silent',
            '--head',
            '--max-time',
            '10',
            '--connect-timeout',
            '5',
            '--noproxy',
            '',
            '--output',
            '/dev/null',
            '--write-out',
            '%{http_code}',
            'https://api.anthropic.com/',
          ],
          { signal: this.signal, env: { ...process.env, HTTPS_PROXY: proxy, https_proxy: proxy } },
        ).catch(() => undefined);
        requireEvidence(
          result && /^[2345][0-9]{2}$/.test(result.stdout),
          'environment',
          'Claude 代理无法连到 Anthropic',
        );
      }
      const env = this.stackEnv(proxy);
      // The stack CLI prints temporary credentials to stdout. Its own per-process logs suffice here.
      this.stackProcess = spawn(
        process.execPath,
        [stackScript, 'up', '--logs', this.logsIn, ...(agent === 'claude' ? ['--model', model] : ['--' + agent])],
        {
          cwd: packageDir,
          env,
          stdio: 'ignore',
          detached: true,
        },
      );
      this.exited = new Promise((resolve) => {
        this.stackProcess!.once('exit', (code) => {
          this.exitCode = code;
          resolve(code);
        });
        this.stackProcess!.once('error', () => {
          this.exitCode = null;
          resolve(null);
        });
      });
      const state = await waitForEvidence('stack 180 秒内没有就绪', 180_000, async () => {
        this.signal.throwIfAborted();
        requireEvidence(this.exitCode === undefined, 'environment', 'stack 启动进程提前结束');
        const state = this.ownedState();
        return state?.phase === 'ready' ? state : undefined;
      });
      this.api = await stackApi(this.stateFile, this.requestSignal);
      const device = (await this.api.ok<{ device: DeviceDetail }>('GET', `/api/devices/${STACK_DEVICE}`)).device;
      requireEvidence(device?.online, 'environment', '隔离设备未在线');
      if (agent === 'claude') {
        requireEvidence(device.claude, 'environment', '隔离设备未在线或未找到 Claude');
        requireEvidence(
          device.claudeProxy === new URL(proxy).origin,
          'environment',
          '设备实际使用的 Claude 代理与预检不符',
        );
      }
      const { agents } = await this.api.ok<{ agents: AgentEntry[] }>(
        'GET',
        `/api/devices/${STACK_DEVICE}/agents?refresh=1`,
      );
      const entry = agents.find((a) => a.agent === agent && a.provider !== 'api');
      requireEvidence(
        entry?.inspection?.installed &&
          entry.inspection.authenticated &&
          !entry.stale &&
          !entry.error &&
          !entry.inspection.error,
        'environment',
        agent +
          ' 未安装、未登录或检查失败（' +
          (entry?.error?.code ?? entry?.inspection?.error?.code ?? 'unknown') +
          '）',
      );
      saveJson(this.dir, 'preflight.json', {
        device: device.id,
        agent,
        version: entry.inspection.version,
        ...(agent === 'claude' ? { proxy: 'reachable' } : {}),
        authenticated: true,
      });

      // A bare "sonnet" can match a newer model than the one under test.
      const spec = modelText(this.choice);
      writeFileSync(
        join(state.root, 'agent-home', '.agents', 'coordinator.yaml'),
        BUILTIN_PREFERENCE_YAML.replace(
          'roles:\n',
          'roles:\n  - { name: reader, description: Read project notes, read_only: true, full_context: true, models: [sonnet] }\n',
        ).replace(/models: \[[^\n]*?\]/g, 'models: [' + spec + ']'),
      );
      const { stdout } = await exec(process.execPath, [stackScript, 'new-repo', 'coordinator-smoke'], {
        cwd: packageDir,
        env,
        signal: this.signal,
        timeout: requestTimeout,
      });
      const repo = stdout.trim();
      requireEvidence(
        repo === join(state.root, 'repos', 'coordinator-smoke'),
        'script',
        'stack 返回了本次目录以外的仓库路径',
      );
      return repo;
    } catch (error) {
      if (this.signal.aborted) throw this.signal.reason;
      if (error instanceof SmokeFailure && error.kind !== 'unverified') throw error;
      throw new SmokeFailure('environment', error instanceof Error ? error.message : String(error));
    }
  }

  private ownedState(): StackState | undefined {
    const state = readStackState(this.stateFile);
    if (state && state.pid === this.stackProcess?.pid) this.state = state;
    return state?.pid === this.stackProcess?.pid ? state : undefined;
  }

  routerQuietSince(id: string): string | undefined {
    const owned = this.ownedState();
    requireEvidence(owned?.phase === 'ready', 'environment', '无法读取本次 stack 的 Router 会话副本');
    const db = new DatabaseSync(join(owned.root, 'server.sqlite'), { readOnly: true });
    try {
      return routerQuietSince(db, id);
    } finally {
      db.close();
    }
  }

  async openWorker(): Promise<void> {
    const state = this.state!;
    requireEvidence(state.webUrl && this.api?.cookie && this.coordinator, 'script', 'Worker 页面缺少本次地址和登录');
    try {
      this.browser = await chromium.launch({ timeout: 10_000 });
      const context = await this.browser.newContext({ viewport: { width: 1440, height: 960 }, colorScheme: 'light' });
      const name = 'vibench_session';
      await context.addCookies([
        { name, value: this.api.cookie.slice(name.length + 1), url: state.webUrl, httpOnly: true },
      ]);
      this.page = await context.newPage();
      this.page.setDefaultTimeout(8_000);
      await this.page.goto(new URL(`/coordinators/${this.coordinator}?worker=${worker}`, state.webUrl).href, {
        timeout: 12_000,
        waitUntil: 'domcontentloaded',
      });
      await this.page.getByRole('textbox', { name: `对 ${worker} 说`, exact: true }).waitFor();
    } catch (error) {
      const kind = this.browser ? 'unverified' : 'environment';
      throw new SmokeFailure(kind, `桌面 Worker 页面打开失败，${error instanceof Error ? error.message : error}`);
    }
  }

  async captureControl(file: string, name: string, draft?: string): Promise<string> {
    this.signal.throwIfAborted();
    const page = this.page!;
    const control = page.getByRole('button', { name, exact: true });
    try {
      if (draft !== undefined) {
        const input = page.getByPlaceholder(`${worker} 已归档。在这里说话会重新启用它`, { exact: true });
        await input.fill(draft);
        await input.press('Enter'); // An archived Worker only opens the confirmation.
      }
      await control.waitFor({ state: 'visible' });
      await control.scrollIntoViewIfNeeded();
      requireEvidence(await control.isEnabled(), 'product', `桌面「${name}」不可用`);
    } catch (error) {
      await page.screenshot({ path: join(this.dir, 'screenshots', file), timeout: 3_000 }).catch(() => undefined);
      throw new SmokeFailure(
        'unverified',
        `未看到可用的桌面「${name}」。${error instanceof Error ? error.message : error}`,
      );
    }
    const screenshot = `screenshots/${file}`;
    await page.screenshot({ path: join(this.dir, screenshot), timeout: 3_000 });
    writeFileSync(join(this.dir, screenshot.replace(/\.png$/, '.txt')), await control.ariaSnapshot({ timeout: 3_000 }));
    return screenshot;
  }

  async cleanup() {
    const errors: string[] = [];
    let coordinatorEnded: boolean | null = null;
    const state = this.ownedState() ?? this.state;
    if (this.coordinator && this.api && state?.phase === 'ready') {
      const api = new Api(this.api.baseUrl, undefined, () => AbortSignal.timeout(10_000));
      api.cookie = this.api.cookie;
      try {
        const ended = await api.ok<CoordinatorLifecycleResponse>('POST', `/api/coordinators/${this.coordinator}/end`);
        coordinatorEnded = ended.summary.state === 'ended';
        if (!coordinatorEnded) errors.push('结束 Coordinator 的回执未确认结束');
      } catch (error) {
        coordinatorEnded = false;
        errors.push(
          error instanceof ApiRequestError ? `结束 Coordinator 返回 HTTP ${error.status}` : '结束 Coordinator 失败',
        );
      }
    }
    if (this.browser)
      await this.browser.close().catch(() => {
        errors.push('关闭浏览器失败');
      });

    const pid = this.stackProcess?.pid;
    // During startup the stack CLI has yet to install its handlers. Give it time to reach
    // ready or run its startup cleanup so the ordinary shutdown can produce cleanup.json.
    if (pid && this.exitCode === undefined) {
      await waitForEvidence('stack 启动尚未收尾', 30_000, async () =>
        this.exitCode !== undefined || this.ownedState()?.phase === 'ready' ? true : undefined,
      ).catch(() => undefined);
      if (this.ownedState()?.phase === 'ready') {
        await exec(process.execPath, [stackScript, 'down'], {
          cwd: packageDir,
          timeout: 50_000,
          env: { ...process.env, VIBENCH_STACK_STATE: this.stateFile },
        }).catch(() => {
          errors.push('stack down 失败');
        });
      }
      if (this.exitCode === undefined) this.stackProcess?.kill('SIGTERM');
      await Promise.race([this.exited, sleep(10_000, undefined, { ref: false })]);
      if (this.exitCode === undefined) {
        this.stackProcess?.kill('SIGKILL');
        await this.exited;
      }
    }
    const dirs = readdirSync(this.logsIn, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    const logs = dirs.map(({ name }) => join(this.logsIn, name));
    const cleanup = logs.map((dir) => {
      // stack mirrors its private state in the log directory. Keep only the cleanup
      // manifest and run logs, without the state file that included the login.
      rmSync(join(dir, 'state.json'), { force: true });
      return { logDir: `stack/${basename(dir)}`, result: readCleanup(dir) ?? null };
    });
    const alive = pid !== undefined && isAlive(pid);
    const stateRemoved = !existsSync(this.stateFile);
    if (!alive && !stateRemoved) rmSync(this.stateFile, { force: true });
    const clean =
      !alive &&
      (!pid || (stateRemoved && cleanup.length === 1 && cleanup[0]?.result?.remaining.length === 0)) &&
      errors.length === 0;
    const result = { clean, coordinatorEnded, pid, alive, stateRemoved, exitCode: this.exitCode, cleanup, errors };
    saveJson(this.dir, 'cleanup.json', result);
    return result;
  }
}
