import type { RequestFailure } from './api/client.ts';
import type { CoordinatorDetail } from './api/types.ts';
import type { VersionPair, VersionState } from './connection/versions.ts';
import type { WorkerView } from './coordinator-view.ts';
import type { StreamState } from './stream.ts';
import type { ConnectionState, ConnectionStatus } from './tunnel/connection.ts';
import { isUp, pushLabel, statusLabel } from './tunnel/connection-notice.ts';

const minute = 60_000;
const windowMs = 10 * minute;
const unknown = '未知';

function word(table: Record<string, string>, key: unknown) {
  return typeof key === 'string' && Object.hasOwn(table, key) ? table[key]! : unknown;
}

function count(n: number, min = 0) {
  return Number.isSafeInteger(n) && n >= min && n <= 999999 ? String(n) : unknown;
}

function ago(ms: number) {
  if (!Number.isFinite(ms) || ms < 0 || ms > 365 * 86400000) return unknown;
  return ms < minute ? '不到 1 分钟前' : `约 ${Math.floor(ms / minute)} 分钟前`;
}

function connectionLabel(status: ConnectionStatus) {
  const label = typeof status === 'string' && statusLabel(status);
  return typeof label === 'string' ? label : unknown;
}

const failures = {
  network: '连接失败',
  unknown: '结果未确认',
  version: '版本检查未通过',
  http: '请求失败',
  invalid: '响应读取失败',
  refused: '检查 Agent 未得到答复 · 未发送',
} satisfies Record<RequestFailure['kind'], string>;

/** One tab. The clock for expiry never comes from the host or the system date. */
export class IncidentHistory {
  private rows: { at: number; text: string; uncertain: boolean }[] = [];
  private generation = 0;
  private signed = false;
  get epoch() {
    return this.generation;
  }
  get active() {
    return this.signed;
  }
  private timer?: ReturnType<typeof setTimeout>;
  private down?: string;
  private pushDown = false;
  private lostAt?: number;
  private reconnects = 0;
  private listeners = new Set<() => void>();

  onReset = (close: () => void) => {
    this.listeners.add(close);
    return () => {
      this.listeners.delete(close);
    };
  };

  reset(signed: boolean) {
    this.generation++;
    this.signed = signed;
    clearTimeout(this.timer);
    this.rows = [];
    this.down = undefined;
    this.pushDown = false;
    this.lostAt = undefined;
    this.reconnects = 0;
    for (const close of this.listeners) close();
  }

  observeFailure = () => {
    if (!this.signed) return;
    const generation = this.generation;
    return ({ write, kind, status }: RequestFailure) => {
      if (generation !== this.generation) return;
      const band = status === '4xx' || status === '5xx' ? ' · HTTP ' + status : '';
      this.add((write ? '写' : '读') + '请求 · ' + word(failures, kind) + band, write && kind === 'unknown');
    };
  };

  connection(status: ConnectionStatus) {
    if (!this.signed) return;
    if (isUp(status)) {
      if (this.down) {
        this.reconnects++;
        this.add('已重新连接');
      }
      this.down = undefined;
    } else {
      const label = connectionLabel(status);
      if (this.down === label || (this.down && (status === 'connecting' || status === 'reconnecting'))) return;
      if (!this.down) this.lostAt = performance.now();
      this.down = label;
      this.add(label);
    }
  }

  push(open: boolean) {
    if (!this.signed || this.pushDown === !open) return;
    this.pushDown = !open;
    this.add(open ? '推送通道已恢复' : '推送通道断开');
  }

  private add(text: string, uncertain = false) {
    this.rows.push({ at: performance.now(), text, uncertain });
    if (this.rows.length > 20) this.rows.shift();
    this.prune();
  }

  prune = () => {
    clearTimeout(this.timer);
    const now = performance.now();
    while (this.rows.length && now - this.rows[0]!.at >= windowMs) this.rows.shift();
    if (this.rows.length) this.timer = setTimeout(this.prune, Math.ceil(windowMs - (now - this.rows[0]!.at)));
  };

  read() {
    if (!this.signed) return;
    this.prune();
    const now = performance.now();
    return {
      events: this.rows.map((row) => ago(now - row.at) + '　' + row.text),
      uncertain: this.rows.filter((row) => row.uncertain).length,
      lost: this.lostAt === undefined ? undefined : ago(now - this.lostAt),
      reconnects: this.reconnects,
    };
  }
}

export const incidents = new IncidentHistory();

interface Base extends VersionPair {
  mode: 'local' | 'hosted';
}
export interface WorkSource {
  life: { state: string };
  router: CoordinatorDetail['router'];
  workers: readonly WorkerView[];
}

const pages = {
  login: '登录未完成',
  unpaired: '还没有配对主机',
  link: '配对链接无效',
  pair: '配对未完成',
  passkey_link_expired: '配对失败 · 链接已失效',
  passkey_link_used: '配对失败 · 链接已使用',
  passkey_link_invalid: '配对链接无效',
  passkey_link_revoked: '配对链接已撤销',
  identity_failed: '身份验证失败',
  storage_failed: '读不到配对资料',
  save_failed: '配对资料保存失败',
  disconnect_failed: '断开没有完成',
  offline: '连不上主机',
  unknown: '添加通行密钥 · 结果未确认',
};

export interface Source extends Base {
  build: string;
  page?: keyof typeof pages;
  version?: VersionState;
  connection?: Pick<ConnectionState, 'status' | 'path' | 'rttMs'>;
  push?: StreamState;
  history?: IncidentHistory;
  work?: WorkSource;
}

function origin(mode: Base['mode']) {
  return word({ local: '本机网页', hosted: '托管网页' }, mode);
}

function versions(pair: VersionPair, tunnel: boolean) {
  return 'API ' + count(pair.apiVersion, 1) + (tunnel ? ' · 隧道 ' + count(pair.tunnelVersion, 1) : '');
}

export function publicTemplate(base: Base) {
  return [
    'Vibench · ' + origin(base.mode) + ' · ' + versions(base, base.mode === 'hosted'),
    '',
    '- 发布版本（不知道可填未知）',
    '- 浏览器与系统大版本',
    '',
    '复现步骤',
    '1. 打开…',
    '2. 点击…',
    '',
    '- 预期结果',
    '- 实际现象',
    '- 出现频率（每次 / 偶尔 / 仅一次）',
  ].join('\n');
}

function buildLabel(value: string) {
  if (value === 'dev') return '开发版';
  return typeof value === 'string' && /^[a-f\d]{40}$/i.test(value) ? value.slice(0, 12) : unknown;
}

function latency(ms: number) {
  if (!Number.isFinite(ms) || ms < 0 || ms > 60000) return unknown;
  return ms < 100 ? '不足 100 ms' : ms < 500 ? '100–499 ms' : '至少 500 ms';
}

function connectionLines(source: Source, history: ReturnType<IncidentHistory['read']>) {
  const { version, connection, page, push } = source;
  const hosted = source.mode === 'hosted';
  const lines = ['网页 ' + versions(source, hosted), '网页构建 ' + buildLabel(source.build)];
  if (version?.status === 'equal' || version?.status === 'mismatch') {
    lines.push(
      '主机 ' +
        versions(version.host, hosted || version.status === 'mismatch') +
        (version.status === 'equal' ? ' · 版本一致' : ' · 版本不一致'),
    );
    if (version.host.build !== undefined) lines.push('主机构建 ' + buildLabel(version.host.build));
  } else lines.push(version?.status === 'unreadable' ? '主机版本无法识别' : '主机版本未取得');
  if (connection) {
    lines.push(word({ direct: '直连', relay: '经中转' }, connection.path) + ' · ' + connectionLabel(connection.status));
    if (isUp(connection.status) && connection.rttMs !== undefined) lines.push('延迟 ' + latency(connection.rttMs));
  } else if (!hosted) lines.push('本机入口');
  if (page) lines.push(word(pages, page));
  const label = history && typeof push === 'string' && pushLabel(push);
  lines.push('推送通道' + (typeof label === 'string' ? label : '状态未取得'));
  if (history?.lost) lines.push(history.lost + '断线 · 重连 ' + count(history.reconnects) + ' 次');
  if (history?.uncertain) lines.push('最近异常中写请求结果未确认 ' + count(history.uncertain) + ' 次');
  return lines;
}

const reasons = {
  usage_limit: '等额度',
  device_offline: '设备离线',
  claude_halted: 'Claude 已暂停',
  turn_error: '回合出错',
  turn_timeout: '回合超时',
  interrupted: '已打断',
  session_lost: '会话丢失',
  session_halted: '会话暂停',
  session_failed: '会话出错',
  session_stopped: '会话停止',
  recovery_failed: '恢复失败',
  start_failed: '启动失败',
  input_failed: '输入失败',
  uncertain: '结果未确认',
  end: '已结束',
};
const agents = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', pi: 'Pi' };
const states = { working: '工作中', idle: '空闲', waiting_system: '等系统', waiting_user: '等你', error: '出错' };

function elapsed(at: string | null | undefined, now: number) {
  return typeof at === 'string' && /^\d{4}-\d\d-\d\dT/.test(at) ? now - Date.parse(at) : NaN;
}

function duration(ms: number) {
  if (!Number.isFinite(ms) || ms < 0 || ms > 365 * 86400000) return unknown;
  return ms < minute ? '不到 1 分钟' : ms < 5 * minute ? '1–5 分钟' : ms < 60 * minute ? '5–60 分钟' : '至少 1 小时';
}

function workLines({ life, router, workers }: WorkSource, now: number) {
  const kinds = new Set<string>();
  if (router.session) kinds.add(word(agents, router.session.choice?.agent));
  const counts = new Map<string, number>();
  let stalled = 0;
  for (const worker of workers) {
    if (worker.status !== 'active') continue;
    kinds.add(word(agents, worker.agent));
    const state = worker.state;
    const label =
      state?.state === 'waiting_system' && state.reason?.kind === 'usage_limit' ? '等额度' : word(states, state?.state);
    counts.set(label, (counts.get(label) ?? 0) + 1);
    if (state?.state === 'working' && worker.stalled?.line === 'silent') stalled++;
  }
  const state = word({ idle: '空闲', processing: '处理中', waiting: '等待中', stopped: '已停下' }, router.state);
  const reason = router.reason ? ' · ' + word(reasons, router.reason.code) : '';
  const parts = Array.from(counts, ([key, n]) => key + ' ' + count(n));
  return [
    'Coordinator ' +
      word({ open: '未结束', ended: '已结束' }, life.state) +
      ' · ' +
      state +
      reason +
      ' ' +
      duration(elapsed(router.since, now)),
    '最近活动' + ago(elapsed(router.session?.lastActivityAt, now)) + ' · 重试 ' + count(router.autoRetries) + ' 次',
    'Worker ' + [...(parts.length ? parts : ['活跃 0']), '停滞 ' + count(stalled)].join(' · '),
    'Agent · ' + (Array.from(kinds).sort().join('、') || '未取得'),
  ];
}

/** Project at the boundary. Only fixed labels and formatted values survive opening the dialog. */
export function freezeSnapshot(source: Source, now: number) {
  const { mode, apiVersion, tunnelVersion } = source;
  const history = !source.page && source.history instanceof IncidentHistory ? source.history.read() : undefined;
  const signed = history !== undefined;
  const prior =
    source.push !== 'open' ||
    !!(source.connection && !isUp(source.connection.status)) ||
    (!!source.version && source.version.status !== 'equal');
  return {
    issue: publicTemplate({ mode, apiVersion, tunnelVersion }),
    at: new Date(now).toISOString().slice(0, 16).replace('T', ' ') + ' UTC · ' + origin(mode),
    connection: connectionLines(source, history),
    signed,
    prior,
    events: history?.events ?? [],
    work: signed && source.work ? workLines(source.work, now) : undefined,
  };
}

export type Snapshot = ReturnType<typeof freezeSnapshot>;
export function privateSummary(snapshot: Snapshot, selected: { base: boolean; work: boolean; events: boolean }) {
  const lines = ['Vibench 诊断 v1 · 网页 · 仅供私下排查', snapshot.at];
  if (selected.work && snapshot.work)
    lines.push('', snapshot.prior ? '[工作状态 · 断线前最后看到]' : '[工作状态 · 当前页面]', ...snapshot.work);
  if (selected.events && snapshot.events.length) lines.push('', '[本标签页 · 最近 10 分钟]', ...snapshot.events);
  if (selected.base) lines.push('', '[连接 · 本次打开以来]', ...snapshot.connection);
  const encoder = new TextEncoder();
  let size = 0;
  for (let i = 0; i < lines.length; i++) {
    size += encoder.encode(lines[i]!).length + (i ? 1 : 0);
    if (size > 8192) {
      const cut = '（内容过长，已截断）';
      while (i && encoder.encode([...lines.slice(0, i), cut].join('\n')).length > 8192) i--;
      return [...lines.slice(0, i), cut].join('\n');
    }
  }
  return lines.join('\n');
}
