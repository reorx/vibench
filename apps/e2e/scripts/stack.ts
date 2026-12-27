// The command line of the walkthrough stack (src/stack.ts). Run it in apps/e2e as `pnpm stack <command>`;
// `pnpm stack help` lists the commands. `up` runs the stack in the foreground; every other command
// finds the running stack of this checkout through its state file and asks it over HTTP.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Api } from '../src/api.ts';
import { NOAUTH_DIR } from '../src/artifacts.ts';
import { isAlive } from '../src/processes.ts';
import {
  type Pausable,
  STATE_FILE,
  type ServerKillResult,
  type ServerStartResult,
  type ShutdownResult,
  Stack,
  type StackState,
  type StopResult,
} from '../src/stack.ts';
import { checkTranscripts } from '../src/transcript-check.ts';
import { FAULT_MODES } from '../src/tunnel/proxy.ts';
import { DEFAULT_CLAUDE_DIR } from '../src/transcript.ts';
import { sleep } from '../src/wait.ts';

const FAULTS = [...FAULT_MODES, 'encrypted-version'].join('、');

const HELP = `用法：pnpm stack <命令>（在 apps/e2e 里运行）

  up [--logs <目录>] [--user <用户名>] [--model <模型>] [--codex] [--agy] [--pi] [--pi-agent-dir <目录>] [--hosted] [--herdr-session <名字>] [--linux <x64|arm64>] [--intel-mac] [--background-timeout <分钟>] [--idle-timeout <分钟>] [--coordinator-limits <JSON>] [--no-coordinator-config]
                          启动 Server、Dispatcher 二进制和 Web，就绪后打印地址、用户名、密码。
                          在前台运行，Ctrl-C 或 pnpm stack down 结束。
                          日志默认在 apps/e2e/tmp/<时间>/，--logs 指定别的目录时在 <目录>/<时间>/。
                          用户名默认 e2e；--model 仅设 Claude 进程的回退值，实际会话模型由页面/API 选择。
                          --pi：Pi 用你自己的登录和设置，按量付费。会话记录写到本次目录，不进你的 Pi 历史。
                          --pi-agent-dir：Pi 改用这个目录里的配置，不读你自己的，例如接替身模型，或给一个空目录当作没登录。
                          --hosted：再加隔离的中转（前面是故障代理）、加入它的主机和托管 Web（localhost）。
                          --herdr-session：只接指定命名 session，供隔离验证；默认不接 herdr。
                          --linux <x64|arm64>：再编译这种芯片的 Linux 程序给 Server 分发，供接入一台 Linux 设备。
                          --intel-mac：再编译 Intel 芯片的 Mac 程序给 Server 分发，可以在本机的 Rosetta 下运行。
                          --background-timeout：主回合结束后等后台任务的时限（分钟，正整数），默认 Server 的 20。
                          --idle-timeout：会话等你多久后释放进程（分钟，0 是不释放），默认 Server 的 60。
                          --coordinator-limits：覆盖本次 Server 的 Coordinator 阈值，例如 '{"quietMs":90000}'，时间用毫秒。
  status [--json]         打印正在运行的环境：地址、用户名、密码、各进程。环境还在启动时等它就绪。
  new-repo <名字>         新建一个 git 仓库（main 分支，一个提交），打印路径。
  new-dir <名字>          新建一个不是 git 仓库的目录，打印路径。
  agents                  刷新并显示两种 Agent 的安装、认证和模型目录。
  start-agent <issue-id> <claude|codex|agy> <model> <effort>
                          仅联调使用，指定从未启动的草稿的配置；Codex 要先 up --codex，Antigravity 要先 up --agy。
  agent kill <会话 ID>    强制结束本次 stack 的一条 Agent 会话的进程组（SIGKILL），核对登记后才发送信号。
  dispatcher stop         正常停止 Dispatcher（SIGTERM），等它退出。
  dispatcher kill         强制结束 Dispatcher（SIGKILL）。
  dispatcher start [--logged-out]
                          启动 Dispatcher，等设备在线。--logged-out：让 claude 用一个空的配置目录，相当于没有登录。
  dispatcher restart [--logged-out]
                          stop 之后 start。
  tunnel pause [秒数]     暂停 Web 到 Server 的连接：连接不断，但什么都不通过，像隧道悄悄掉线。
                          Server 和 Dispatcher 照常。命令立即返回，给了秒数就到时自动恢复。
  tunnel resume           恢复 Web 到 Server 的连接。
  server pause [秒数]     暂停整个 Server 进程（SIGSTOP）。Dispatcher 最快 40 秒、最迟 60 秒判定断线。
  server resume           恢复 Server（SIGCONT）。
  server kill             强制结束 Server 进程（SIGKILL），像它崩溃了一样。Dispatcher 和 claude 照常运行，
                          Dispatcher 不断重试连接（间隔从 1 秒翻倍到 30 秒）。
  server start [--installed <版本>]
                          用同一个端口、数据库、密钥和用户再启动 Server，等 Dispatcher 重新在线。
                          --installed：当作装着这个版本的安装版启动，会做只有安装版做的事，例如把旧写法的
                          coordinator.yaml 换成冒号。先核对设备的 HOME 都在这次的运行目录里，不是就拒绝。
  passkey-link            （--hosted）生成托管 Web 的配对链接（<托管 Web>/#offer=…），15 分钟内有效、只能用一次。
  relay kill              （--hosted）强制结束中转进程。主机和设备都断开，本机入口照常。
  relay start             （--hosted）在同一个端口和数据库上再启动中转，等主机重新连上。
  relay fault <模式> [--direction up|down] [--nth <N>] [--delay <毫秒>] [--api <版本>]
                          （--hosted）在设备的连接上注入故障，模式：${FAULTS}。
                          encrypted-version 用 --api 指定的接口版本重启 Server（主机升级或降级）。
  relay clear             （--hosted）结束故障；encrypted-version 时用本身的版本重启 Server。
  check-transcripts --agent <claude|codex> [--issue <标题>] [--expect <文件>]
                          对照所选 Agent 的原生记录，按会话核对；另一种 Agent 明确跳过。
                          --expect：这个 Issue 里所选 Agent 收到的第一条消息应当与文件内容逐字相同
                          （文件内容可以是 JSON 字符串，例如 agent-browser eval 的输出）。必须和 --issue 一起用。
  down                    结束整套环境：停掉所有进程，归档日志和 claude 的会话记录，删除临时目录。
`;

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  switch (command) {
    case 'up':
      return up(rest);
    case 'status':
      return status(rest);
    case 'agents':
      console.log(JSON.stringify(await control('/agents', {}), null, 2));
      return 0;
    case 'start-agent':
      console.log(
        JSON.stringify(
          await control('/start-agent', { issueId: rest[0], agent: rest[1], model: rest[2], effort: rest[3] }),
          null,
          2,
        ),
      );
      return 0;
    case 'new-repo':
    case 'new-dir':
      return create(command, rest);
    case 'agent':
      return agent(rest);
    case 'dispatcher':
      return dispatcher(rest);
    case 'tunnel':
      return pause(command, rest);
    case 'server':
      if (rest[0] === 'kill') return killServer();
      if (rest[0] === 'start') return startServer(rest.slice(1));
      return pause(command, rest);
    case 'relay':
      return relay(rest);
    case 'passkey-link': {
      const link = await control<{ url: string; expiresAt: string }>('/passkey-link');
      console.log(
        `${link.url}\n（${link.expiresAt} 前有效；在没有配对过这个托管 Web 的浏览器里打开：页面从链接读配对，确认主机后添加通行密钥）`,
      );
      return 0;
    }
    case 'check-transcripts':
      return transcripts(rest);
    case 'down':
      return down();
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      console.log(HELP);
      return 0;
    default:
      console.error(`不认识的命令：${command}\n\n${HELP}`);
      return 2;
  }
}

// ---- up ----

async function up(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: {
      logs: { type: 'string' },
      user: { type: 'string' },
      model: { type: 'string' },
      agy: { type: 'boolean' },
      pi: { type: 'boolean' },
      'pi-agent-dir': { type: 'string' },
      codex: { type: 'boolean' },
      hosted: { type: 'boolean' },
      'herdr-session': { type: 'string' },
      linux: { type: 'string' },
      'intel-mac': { type: 'boolean' },
      'background-timeout': { type: 'string' },
      'idle-timeout': { type: 'string' },
      'no-coordinator-config': { type: 'boolean' },
      'coordinator-limits': { type: 'string' },
    },
  });
  const timeout = values['background-timeout'];
  const idle = values['idle-timeout'];
  const running = readState();
  if (running) {
    console.error(`这个 checkout 已经有一个环境在运行（pid ${running.pid}），先 pnpm stack down。`);
    return 1;
  }
  const stack = await Stack.start({
    logsIn: values.logs === undefined ? undefined : resolve(callerDir(), values.logs),
    username: values.user,
    model: values.model,
    codex: values.codex,
    agy: values.agy,
    pi: values.pi,
    piAgentDir: values['pi-agent-dir'] === undefined ? undefined : resolve(callerDir(), values['pi-agent-dir']),
    hosted: values.hosted,
    herdrSession: values['herdr-session'],
    linux: values.linux,
    intelMac: values['intel-mac'],
    backgroundTimeoutMinutes: timeout === undefined ? undefined : Number(timeout),
    idleTimeoutMinutes: idle === undefined ? undefined : Number(idle),
    noCoordinatorConfig: values['no-coordinator-config'],
    coordinatorLimits: values['coordinator-limits'],
  });
  console.log(`\n${describe(stack.state())}\n\n结束：pnpm stack down（或 Ctrl-C）`);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void stack.shutdown(signal));
  // Also when `down` asks through the control server.
  const result = await stack.finished;
  console.log(`\n${describeCleanup(result)}`);
  // Leaves the control server time to send its reply to `down`.
  await sleep(300);
  return result.remaining.length === 0 ? 0 : 1;
}

// ---- the hosted relay ----

async function relay(args: string[]): Promise<number> {
  const [what, ...rest] = args;
  switch (what) {
    case 'kill':
      await control('/relay/kill');
      console.log('中转已结束；主机和托管页面会显示连不上中转，本机入口照常');
      return 0;
    case 'start': {
      const { started } = await control<{ started: { hostMs: number } }>('/relay/start');
      console.log(`中转已启动，主机 ${started.hostMs} ms 后重新连上`);
      return 0;
    }
    case 'fault': {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          direction: { type: 'string' },
          nth: { type: 'string' },
          delay: { type: 'string' },
          api: { type: 'string' },
        },
      });
      const mode = positionals[0];
      if (!mode) throw new UsageError(`relay fault 要一个模式：${FAULTS}`);
      if (values.direction !== undefined && !['up', 'down'].includes(values.direction))
        throw new UsageError('--direction 只能是 up 或 down');
      if (mode === 'encrypted-version' && !values.api)
        throw new UsageError('encrypted-version 要用 --api 指定主机的接口版本');
      const spec = {
        mode,
        ...(values.direction ? { direction: values.direction } : {}),
        ...(values.nth ? { nth: Number(values.nth) } : {}),
        ...(values.delay ? { delayMs: Number(values.delay) } : {}),
        ...(values.api ? { apiVersion: Number(values.api) } : {}),
      };
      const { hosted } = await control<{ hosted: StackState['hosted'] }>('/relay/fault', spec);
      console.log(describeFault(hosted));
      return 0;
    }
    case 'clear': {
      const { hosted } = await control<{ hosted: StackState['hosted'] }>('/relay/clear');
      console.log(describeFault(hosted));
      return 0;
    }
    default:
      throw new UsageError('用法：pnpm stack relay kill|start|fault <模式>|clear');
  }
}

function describeFault(hosted: StackState['hosted']): string {
  const fault = hosted?.fault ? JSON.stringify(hosted.fault) : '没有（一次性的故障发生过就不再生效）';
  const version = hosted?.hostApiVersion ? `，Server 报告接口版本 ${hosted.hostApiVersion}` : '';
  return `故障：${fault}${version}`;
}

// ---- status ----

async function status(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { json: { type: 'boolean' } } });
  // `up` may have been started a moment ago and not have written its state yet.
  const deadline = Date.now() + 3000;
  while (!readState() && Date.now() < deadline) await sleep(200);
  const state = await readyState();
  console.log(values.json ? JSON.stringify(state, null, 2) : describe(state));
  return 0;
}

// ---- the control commands ----

async function create(command: 'new-repo' | 'new-dir', args: string[]): Promise<number> {
  const name = args[0];
  if (!name) throw new UsageError(`用法：pnpm stack ${command} <名字>`);
  const { path } = await control<{ path: string }>(command === 'new-repo' ? '/repo' : '/dir', { name });
  console.log(path);
  return 0;
}

async function agent(args: string[]): Promise<number> {
  const [action, sessionId] = args;
  if (action !== 'kill' || !sessionId?.trim() || sessionId.startsWith('-') || args.length !== 2)
    throw new UsageError('用法：pnpm stack agent kill <会话 ID>');
  const { pid } = await control<{ pid: number }>('/agent/kill', { sessionId });
  console.log(`已向会话 ${sessionId} 的进程组 ${pid} 发送 SIGKILL`);
  return 0;
}

async function dispatcher(args: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { 'logged-out': { type: 'boolean' } },
  });
  const loggedOut = values['logged-out'] ?? false;
  switch (positionals[0]) {
    case 'stop':
      return stopDispatcher('SIGTERM');
    case 'kill':
      return stopDispatcher('SIGKILL');
    case 'start':
      return startDispatcher(loggedOut);
    case 'restart':
      await stopDispatcher('SIGTERM');
      return startDispatcher(loggedOut);
    default:
      throw new UsageError('用法：pnpm stack dispatcher stop | kill | start [--logged-out] | restart [--logged-out]');
  }
}

async function stopDispatcher(signal: 'SIGTERM' | 'SIGKILL'): Promise<number> {
  const { stopped } = await control<{ stopped?: StopResult }>('/dispatcher/stop', { signal });
  if (!stopped) {
    console.log('Dispatcher 本来就没有在运行');
    return 0;
  }
  const exit = stopped.exitSignal ? `被 ${stopped.exitSignal} 结束` : `退出码 ${stopped.code}`;
  const device = stopped.offline ? 'Server 上设备已离线' : 'Server 上设备 10 秒内没有变成离线';
  console.log(`Dispatcher 已停止（${signal}）：用时 ${(stopped.ms / 1000).toFixed(1)} 秒，${exit}；${device}`);
  return 0;
}

async function startDispatcher(loggedOut: boolean): Promise<number> {
  const { dispatcher } = await control<{ dispatcher: StackState['dispatcher'] }>('/dispatcher/start', { loggedOut });
  const how = loggedOut ? 'claude 未登录' : 'claude 用你自己的登录';
  console.log(`Dispatcher 已启动（${how}），pid ${dispatcher!.pid}；Server 上设备已在线`);
  return 0;
}

async function killServer(): Promise<number> {
  const { killed } = await control<{ killed?: ServerKillResult }>('/server/kill');
  if (!killed) {
    console.log('Server 本来就没有在运行');
    return 0;
  }
  const dispatcher = killed.dispatcherRunning
    ? 'Dispatcher 和 claude 照常运行，Dispatcher 会不断重试连接'
    : 'Dispatcher 没有在运行';
  console.log(
    `${clock()} Server 已被强制结束（SIGKILL），pid ${killed.pid}。${dispatcher}。用 pnpm stack server start 再启动。`,
  );
  return 0;
}

async function startServer(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: { installed: { type: 'string' } } });
  const { started } = await control<{ started: ServerStartResult }>('/server/start', values);
  const device =
    started.deviceOnlineMs === undefined
      ? 'Dispatcher 没有在运行'
      : `Dispatcher 在启动后 ${(started.deviceOnlineMs / 1000).toFixed(1)} 秒重新在线`;
  console.log(
    `${clock()} Server 已启动，pid ${started.pid}，用时 ${(started.ms / 1000).toFixed(1)} 秒，地址、数据库、用户都和之前一样；${device}`,
  );
  return 0;
}

const PAUSED: Record<Pausable, { name: string; how: string; resumed: string; note: string }> = {
  tunnel: {
    name: 'Web 到 Server 的连接',
    how: '已暂停：连接不断，但什么都不通过',
    resumed: '已恢复',
    note: 'Server 和 Dispatcher 不受影响。',
  },
  server: {
    name: 'Server',
    how: '已暂停（SIGSTOP）',
    resumed: '已恢复（SIGCONT）',
    note: 'Dispatcher 最快 40 秒、最迟 60 秒判定断线并重连。',
  },
};

async function pause(what: Pausable, args: string[]): Promise<number> {
  const [action, seconds] = args;
  const text = PAUSED[what];
  if (action === 'pause') {
    const resumeAfterSeconds = seconds === undefined ? undefined : Number(seconds);
    if (resumeAfterSeconds !== undefined && !(resumeAfterSeconds > 0)) throw new UsageError('秒数要是正数');
    await control(`/${what}/pause`, { resumeAfterSeconds });
    const when = resumeAfterSeconds ? `${resumeAfterSeconds} 秒后自动恢复` : `用 pnpm stack ${what} resume 恢复`;
    console.log(`${clock()} ${text.name}${text.how}。${when}。${text.note}`);
    return 0;
  }
  if (action === 'resume') {
    await control(`/${what}/resume`);
    console.log(`${clock()} ${text.name}${text.resumed}`);
    return 0;
  }
  throw new UsageError(`用法：pnpm stack ${what} pause [秒数] | resume${what === 'server' ? ' | kill | start' : ''}`);
}

async function transcripts(args: string[]): Promise<number> {
  if (args.some((arg, i) => arg === '--agent' && (!args[i + 1] || args[i + 1]!.startsWith('-'))))
    throw new UsageError('用法：check-transcripts --agent <claude|codex>（可用：claude、codex）');
  const { values } = parseArgs({
    args,
    options: { agent: { type: 'string', default: '' }, issue: { type: 'string' }, expect: { type: 'string' } },
  });
  if (values.agent !== 'claude' && values.agent !== 'codex')
    throw new UsageError('用法：check-transcripts --agent <claude|codex>（可用：claude、codex）');
  if (values.expect !== undefined && values.issue === undefined) throw new UsageError('--expect 要和 --issue 一起用');
  const state = await readyState();
  const api = new Api(state.serverUrl!, state.root);
  await api.login(state.username!, state.password!);
  const report = await checkTranscripts(api, {
    agent: values.agent,
    codexHome: join(state.root, 'codex-home'),
    claudeDirs: [DEFAULT_CLAUDE_DIR, join(state.root, NOAUTH_DIR)],
    runRoot: state.root,
    title: values.issue,
    expected: values.expect === undefined ? undefined : readExpected(resolve(callerDir(), values.expect)),
  });
  const text = report.lines.join('\n');
  const saved = join(state.logDir, `check-transcripts-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`);
  writeFileSync(saved, `${text}\n`);
  console.log(`${text}\n\n（已保存到 ${saved}）`);
  return report.failures === 0 ? 0 : 1;
}

async function down(): Promise<number> {
  const state = readState();
  if (!state) {
    console.log('没有正在运行的环境');
    return 0;
  }
  const result = await control<ShutdownResult>('/down');
  while (isAlive(state.pid)) await sleep(200);
  console.log(describeCleanup(result));
  return result.remaining.length === 0 ? 0 : 1;
}

// ---- the state file and the control server ----

/** The state of the running stack, or undefined when there is none (a dead one's file is removed). */
function readState(): StackState | undefined {
  if (!existsSync(STATE_FILE)) return undefined;
  const state = JSON.parse(readFileSync(STATE_FILE, 'utf8')) as StackState;
  return isAlive(state.pid) ? state : undefined;
}

/** Waits while the stack is starting. */
async function readyState(): Promise<StackState> {
  const deadline = Date.now() + 180_000;
  while (true) {
    const state = readState();
    if (!state) throw new NoStackError();
    if (state.phase === 'ready') return state;
    if (state.phase === 'stopping') throw new UsageError('环境正在结束');
    if (Date.now() > deadline) throw new Error('环境 3 分钟内没有就绪，看它的输出和日志：' + state.logDir);
    await sleep(500);
  }
}

async function control<T = unknown>(path: string, body: unknown = {}): Promise<T> {
  const state = await readyState();
  const response = await fetch(`${state.controlUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const reply = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new UsageError(reply.error ?? `${path} → ${response.status}`);
  return reply;
}

// ---- output ----

function describe(state: StackState): string {
  const claude = state.claude ? `${state.claude.version ?? '版本未知'}（${state.claude.path}）` : '没找到';
  const dispatcher = state.dispatcher
    ? `${state.dispatcher.running ? '运行中' : '已停止'}，pid ${state.dispatcher.pid}${state.dispatcher.mode === 'logged-out' ? '，claude 未登录' : ''}`
    : '没有';
  return [
    `Web        ${state.webUrl}`,
    ...(state.lanUrl ? [`局域网入口 ${state.lanUrl}（明文 HTTP，只在可信网络使用）`] : []),
    `用户名     ${state.username}`,
    `密码       ${state.password}`,
    `模型回退   ${state.model || '（claude 自己的默认模型）'}（会话以页面/API 的选择为准）`,
    `claude     ${claude}`,
    `命令行     ${state.cli ?? '没有'}（会话说明和 Reporter 用的就是它，见 kb/docs/stack.md「Agent 的命令行」）`,
    `根目录     ${state.vibenchHome ?? '没有'}（Dispatcher 的 VIBENCH_HOME：附件、worktree、state_dir、ssh 都在下面）`,
    ...(state.deviceBinaries ? [`设备程序   ${state.deviceBinaries}（Server 按平台分发，换掉里面的文件就分发新的）`] : []),
    `Dispatcher ${dispatcher}`,
    `Server     ${describeServer(state)}`,
    `Web 到 Server 的连接 ${state.tunnel?.paused ? '已暂停' : '正常'}（经过 ${state.tunnel?.url}）`,
    ...(state.hosted
      ? [
          `托管 Web   ${state.hosted.siteUrl}（pnpm stack passkey-link 打印配对链接，在没配对过的浏览器里打开；${state.hosted.pairUrl} 只写入配对、不登录）`,
          `页面沙箱   ${state.hosted.sandboxUrl}（HTML 产物在这里的框中运行，只有 frame.html、frame.js）`,
          `中转       ${state.hosted.relayUrl}（故障代理），${state.hosted.relay.running ? '运行中' : '已结束'}，pid ${state.hosted.relay.pid}；${describeFault(state.hosted)}`,
          `主机       ${state.hosted.hostId}，公钥 ${state.hosted.pinnedKey}`,
        ]
      : []),
    `日志       ${state.logDir}`,
    `临时目录   ${state.root}`,
  ].join('\n');
}

function describeServer(state: StackState): string {
  if (!state.server) return `${state.serverUrl}`;
  if (!state.server.running)
    return `${state.serverUrl}，已停止（上一个进程 pid ${state.server.pid}），用 pnpm stack server start 启动`;
  return `${state.serverUrl}，运行中，pid ${state.server.pid}${state.server.paused ? '，已暂停' : ''}`;
}

function describeCleanup(result: ShutdownResult): string {
  const lines = ['环境已结束。'];
  lines.push(
    result.killed.length === 0
      ? '停掉所有进程后，临时目录里没有残留的进程。'
      : `停掉所有进程后还有 ${result.killed.length} 个进程在临时目录里工作，已强制结束：${result.killed.map((p) => `${p.pid} ${p.command.slice(0, 80)}`).join('；')}`,
  );
  if (result.remaining.length > 0) {
    lines.push(`仍然结束不了的进程：${result.remaining.map((p) => `${p.pid} ${p.command.slice(0, 80)}`).join('；')}`);
  }
  lines.push(
    `claude 的会话记录已从 ~/.claude/projects 移到日志目录：${result.transcriptsMoved.length} 个项目目录`,
    `日志、数据库、会话记录：${result.logDir}`,
    '临时目录已删除。',
  );
  return lines.join('\n');
}

/** A text given as a file: agent-browser eval prints strings as JSON, anything else is taken as it is. */
function readExpected(path: string): string {
  const raw = readFileSync(path, 'utf8');
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'string') return parsed;
  } catch {
    // not JSON: the text itself
  }
  return raw;
}

function clock(): string {
  return new Date().toTimeString().slice(0, 8);
}

/** pnpm runs scripts in the package directory; relative paths are meant from where it was called. */
function callerDir(): string {
  return process.env.INIT_CWD ?? process.cwd();
}

class UsageError extends Error {}

class NoStackError extends UsageError {
  constructor() {
    super('没有正在运行的环境。用 pnpm stack up 启动。');
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof UsageError ? error.message : error);
    process.exitCode = 1;
  },
);
