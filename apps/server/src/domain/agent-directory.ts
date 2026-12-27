import { ROUTER_AGENTS, type CoordinatorsHost } from '@vibench/coordinator';
import type { AgentEntry, ClaudeProvider } from '@vibench/http';
import type { AgentId, AgentInspection, ProtocolError } from '@vibench/protocol';
import type { AdapterRegistry } from '../agents/registry.ts';
import type { DispatcherGateway } from '../gateway/gateway.ts';
import type { Logger } from '../logger.ts';
import type { DeviceService } from './devices.ts';
import type { ProjectService } from './projects.ts';
import { latestModels } from './latest-model.ts';
import { claudeApiReadiness, resolveClaudeApi, type ClaudeApiCredentialsService } from './claude-api-credentials.ts';
interface Cached {
  inspection: AgentInspection;
  checkedAt: string;
}
type Catalog = ReturnType<NonNullable<CoordinatorsHost['agentCatalog']>>;
/** The models and their efforts, or false when the Agent cannot be used as it is. */
function modelsOf({ installed, authenticated, error, models }: AgentInspection): Catalog[AgentId] {
  if (!installed || !authenticated || error) return false;
  return Object.fromEntries(models.map(({ id, efforts }) => [id, efforts]));
}
const sameModels = (a: AgentInspection, b: AgentInspection) =>
  JSON.stringify(modelsOf(a)) === JSON.stringify(modelsOf(b));

/** The same claude, logged in as the same account: only then do its lists of models compare. */
function sameLogin(a: AgentInspection, b: AgentInspection): boolean {
  const login = ({ authenticated, version, account }: AgentInspection) =>
    JSON.stringify([authenticated, version ?? null, account?.label ?? null, account?.plan ?? null]);
  return login(a) === login(b);
}
const lostModels = (before: AgentInspection, now: AgentInspection) =>
  before.models.some(({ id }) => !now.models.some((model) => model.id === id));
const OFFLINE: ProtocolError = { code: 'dispatcher_offline', message: 'Dispatcher 不在线' };
const RECENT_MS = 60_000;
/** How soon a list of models that may be short (isWhole) is asked for again: claude needs the time to fetch them. */
const SHORT_MS = 5_000;

/**
 * A check that got no answer (timed out, or failed on the device) is not a "no": the last answer decides (KI-119).
 * privacy_pending / privacy_denied are answers: the Agent does not start until someone acts on the device.
 */
export const UNANSWERED: ReadonlySet<string> = new Set(['command_timeout', 'agent_timeout', 'internal_error']);
/** The connection went away under the check: that says nothing of the Agent either. */
const DISCONNECTED: ReadonlySet<string> = new Set(['dispatcher_offline', 'dispatcher_disconnected']);

/**
 * known: an Agent whose last answer was that it can be used is taken at that, however old, and asked again in the
 * background; the others are waited for unless they answered within a minute. live: every one is asked and waited for.
 */
export type AgentCheck = 'known' | 'live';

/** Whether the entry is a "yes" of the device, of now or older. */
export const canBeUsed = ({ error, inspection }: AgentEntry): boolean =>
  !error && !!inspection && modelsOf(inspection) !== false;
/**
 * Whether a start may go by the entry. Stale without an error is an older "yes" that is being asked again; every
 * other stale entry has the error that says why.
 */
export const canGoBy = (entry: AgentEntry): boolean => !entry.stale || canBeUsed(entry);

const keyOf = (deviceId: string, agent: AgentId, apiUserId: string | undefined) =>
  `${deviceId}:${agent}` + (apiUserId === undefined ? '' : `:api:${apiUserId}`);

interface Asked {
  adapter: ReturnType<AdapterRegistry['list']>[number];
  provider: ClaudeProvider | null;
  key: string;
  apiUserId: string | undefined;
}

export class AgentDirectory {
  private readonly cache = new Map<string, Cached>();
  private readonly pending = new Map<string, Promise<Cached>>();
  private readonly answers = new Map<string, AgentInspection>();
  /** The last answer where it was a "yes" with every model, kept across hellos: what a start goes by (AgentCheck). */
  private readonly good = new Map<string, Cached>();
  /** When each was last asked, also without an answer. */
  private readonly askedAt = new Map<string, number>();
  private readonly gateway: DispatcherGateway;
  private readonly devices: DeviceService;
  private readonly projects: ProjectService;
  private readonly registry: AdapterRegistry;
  private readonly now: () => Date;
  private readonly logger: Logger;
  private readonly credentials?: ClaudeApiCredentialsService;
  /**
   * An answer whose usable models or efforts differ from the last one's, or the first since the Server started
   * (for an API key, since the device's hello). Whatever asked for the check. Called once the answer is kept.
   */
  onCatalogChange?: (deviceId: string, agent: AgentId) => void;
  constructor(
    gateway: DispatcherGateway,
    devices: DeviceService,
    projects: ProjectService,
    registry: AdapterRegistry,
    now: () => Date,
    logger: Logger,
    credentials?: ClaudeApiCredentialsService,
  ) {
    this.gateway = gateway;
    this.devices = devices;
    this.projects = projects;
    this.registry = registry;
    this.now = now;
    this.logger = logger;
    this.credentials = credentials;
  }
  /** A hello starts a new directory lifetime, including probes already awaiting a reply. */
  invalidate(deviceId: string, agent?: AgentId): void {
    for (const adapter of this.registry.list().filter((adapter) => !agent || adapter.agent === agent)) {
      this.forget(`${deviceId}:${adapter.agent}`);
    }
    if (!agent || agent === 'claude') {
      this.invalidateApiKeys((key) => key.startsWith(`${deviceId}:claude:api:`));
    }
  }
  /** Another key: what the one before could do says nothing of it. */
  invalidateCredential(userId: string): void {
    const own = (key: string) => key.split(':').at(-1) === userId;
    this.invalidateApiKeys(own);
    for (const key of this.good.keys()) if (key.includes(':claude:api:') && own(key)) this.good.delete(key);
  }
  private invalidateApiKeys(match: (key: string) => boolean): void {
    for (const key of [...this.cache.keys(), ...this.pending.keys(), ...this.askedAt.keys()])
      if (key.includes(':claude:api:') && match(key)) this.forget(key);
  }
  private forget(key: string): void {
    this.cache.delete(key);
    this.pending.delete(key);
    this.askedAt.delete(key);
  }
  /**
   * What a start falls back on when the check gets no answer (KI-119): the agent's last full answer
   * since the server started, kept across hellos (the stored one has no models).
   */
  lastAnswer(deviceId: string, agent: AgentId): AgentInspection | undefined {
    return this.answers.get(`${deviceId}:${agent}`);
  }
  /** Missing answers are unknown per Agent, even when another Agent on the device has answered. */
  agentCatalog(deviceId: string, userId?: string, provider?: ClaudeProvider | null): Catalog {
    const catalog: Catalog = {};
    for (const { agent } of this.registry.list()) {
      const answer =
        agent === 'claude' && provider === 'api'
          ? this.cache.get(`${deviceId}:claude:api:${userId ?? ''}`)?.inspection
          : this.lastAnswer(deviceId, agent);
      if (answer) catalog[agent] = modelsOf(answer);
    }
    return catalog;
  }
  /**
   * After the Agent on the device was updated: every list of its models for this user, asked again. A check that
   * began before may have run the old command line, so it is waited for and not joined.
   */
  async recheck(deviceId: string, agent: AgentId, userId: string): Promise<void> {
    const begun = [...this.pending].filter(([key]) => `${key}:`.startsWith(`${deviceId}:${agent}:`));
    await Promise.allSettled(begun.map(([, check]) => check));
    await this.list(deviceId, 'live', undefined, agent, { userId, everyProvider: true });
  }
  /** Whether the device may have a model that the entry, a "yes", does not: it is older, or may be short (isWhole). */
  mayHaveMore(deviceId: string, { agent, provider, stale }: AgentEntry, userId?: string): boolean {
    return stale || !this.good.has(keyOf(deviceId, agent, provider === 'api' ? (userId ?? '') : undefined));
  }
  apiReadiness(deviceId: string, userId?: string | null): ProtocolError | undefined {
    return claudeApiReadiness(this.gateway, deviceId, this.credentials, userId);
  }

  /**
   * Asked where the check calls for it, and waited for by nobody: what it says is in agentCatalog then, and goes to
   * onCatalogChange. For an Agent that is not to hold up a reader of the others.
   */
  askAside(deviceId: string, agent: AgentId, check: AgentCheck = 'known'): void {
    const key = keyOf(deviceId, agent, undefined);
    if (!this.gateway.isOnline(deviceId) || (check === 'known' && this.isRecent(this.askedAt.get(key)))) return;
    void this.askBehind(deviceId, agent, key);
  }

  /** agent: that agent's entry alone, or those, so that a start does not wait for the others' checks. */
  async list(
    deviceId: string,
    check: AgentCheck = 'known',
    projectId?: string,
    agent?: AgentId | readonly AgentId[],
    /** everyProvider: Claude's API entry too when it is the one asked about. */
    choice?: { provider?: ClaudeProvider | null; userId?: string; everyProvider?: boolean },
  ): Promise<{ agents: AgentEntry[] }> {
    this.devices.pick(deviceId);
    if (projectId) this.projects.assertRunnableOn(projectId, deviceId);
    const only = agent && new Set([agent].flat());
    const adapters = this.registry.list().filter((adapter) => !only || only.has(adapter.agent));
    const all = adapters.flatMap((adapter): Asked[] => {
      const providers: (ClaudeProvider | null)[] =
        adapter.agent !== 'claude'
          ? [null]
          : choice?.provider
            ? [choice.provider]
            : choice?.userId && (!agent || choice.everyProvider)
              ? ['subscription', 'api']
              : ['subscription'];
      return providers.map((provider) => {
        const apiUserId = provider === 'api' ? (choice?.userId ?? '') : undefined;
        return { adapter, provider, key: keyOf(deviceId, adapter.agent, apiUserId), apiUserId };
      });
    });
    const errors = await Promise.all(all.map((asked) => this.look(deviceId, asked, check)));
    // Read after the last of them has answered: another check may have brought newer models meanwhile, and whoever
    // was made from the older ones would never hear of them (onCatalogChange says each change once).
    return { agents: all.map((asked, i) => this.entry(deviceId, asked, errors[i])) };
  }

  /** Why the device is not asked at all. */
  private unavailable(deviceId: string, { adapter, apiUserId }: Asked): ProtocolError | undefined {
    const guard = this.devices.pick(deviceId).claudeGuard;
    if (adapter.agent === 'claude' && guard && guard.state !== 'clear')
      return { code: 'claude_halted', message: 'Claude 已暂停，等待保护解除后手动恢复', detail: guard.reason };
    return apiUserId === undefined ? undefined : this.apiReadiness(deviceId, apiUserId);
  }

  /** Asks the device where the check calls for it. Resolves at once when nobody has to wait, to what went wrong else. */
  private async look(deviceId: string, asked: Asked, check: AgentCheck): Promise<ProtocolError | undefined> {
    const { adapter, key, apiUserId } = asked;
    if (!this.gateway.isOnline(deviceId) || this.unavailable(deviceId, asked)) return undefined;
    const cached = this.cache.get(key);
    const recent = this.isRecent(cached?.checkedAt);
    if (check === 'known' && (recent || this.good.has(key))) {
      const short = !!cached && recent && !this.good.has(key) && modelsOf(cached.inspection) !== false;
      if ((short || !recent) && !this.isRecent(this.askedAt.get(key), short ? SHORT_MS : RECENT_MS))
        void this.askBehind(deviceId, adapter.agent, key, apiUserId);
      return undefined;
    }
    // HTTP boundary: preserve the last directory on transient failure, and expose the cause.
    try {
      await this.query(deviceId, adapter.agent, key, apiUserId);
      return undefined;
    } catch (failure) {
      return failure as ProtocolError;
    }
  }

  /** Nobody waits for it: what it brings goes to the directory and onCatalogChange, a failure to the log (query). */
  private async askBehind(deviceId: string, agent: AgentId, key: string, apiUserId?: string): Promise<void> {
    try {
      await this.query(deviceId, agent, key, apiUserId);
    } catch (failure) {
      if (failure instanceof Error)
        this.logger.error('agent check threw', { deviceId, agent, error: String(failure) });
    }
  }

  private isRecent(at: string | number | undefined, within = RECENT_MS): boolean {
    if (at === undefined) return false;
    return this.now().getTime() - (typeof at === 'string' ? Date.parse(at) : at) <= within;
  }

  private entry(deviceId: string, asked: Asked, failure: ProtocolError | undefined): AgentEntry {
    const { adapter, provider, key, apiUserId } = asked;
    const unavailable = this.unavailable(deviceId, asked);
    // Stale says the directory may be old; the error says why, the device being offline included.
    const error = unavailable ?? (this.gateway.isOnline(deviceId) ? failure : OFFLINE);
    const persisted = apiUserId === undefined ? this.devices.storedAgent(deviceId, adapter.agent) : undefined;
    // An API key that cannot be used has nothing to show; a halted Claude keeps what was known before.
    const kept =
      unavailable && unavailable.code !== 'claude_halted'
        ? undefined
        : (this.cache.get(key) ?? this.good.get(key) ?? persisted);
    const latest = latestModels(adapter.agent, kept?.inspection.models ?? []);
    return {
      agent: adapter.agent,
      provider,
      canRunCoordinator: ROUTER_AGENTS.includes(adapter.agent),
      capabilities: adapter.capabilities,
      inspection: kept?.inspection ?? null,
      checkedAt: kept?.checkedAt ?? null,
      stale: Boolean(error) || !this.isRecent(this.cache.get(key)?.checkedAt),
      ...(latest && { latest }),
      ...(error ? { error } : {}),
    };
  }

  private query(deviceId: string, agent: AgentId, key: string, apiUserId?: string): Promise<Cached> {
    const existing = this.pending.get(key);
    if (existing) return existing;
    this.askedAt.set(key, this.now().getTime());
    const last = apiUserId === undefined ? this.answers.get(key) : this.cache.get(key)?.inspection;
    const before = last ?? this.good.get(key)?.inspection;
    const promise = this.inspect(deviceId, agent, apiUserId, before)
      .then((result) => {
        if (this.pending.get(key) !== promise)
          throw { code: 'agent_directory_changed', message: '设备已重新连接，请重试' };
        if (!result.ok) {
          this.logger.warn('agent check failed', { deviceId, agent, ...result.error });
          const { code } = result.error;
          if (!UNANSWERED.has(code) && !DISCONNECTED.has(code)) this.good.delete(key);
          throw result.error;
        }
        const cached = { inspection: result.payload, checkedAt: this.now().toISOString() };
        const stored = apiUserId === undefined ? this.devices.storedAgent(deviceId, agent)?.inspection : undefined;
        this.cache.set(key, cached);
        if (modelsOf(result.payload) && this.isWhole(result.payload, before ?? stored)) this.good.set(key, cached);
        else this.good.delete(key);
        if (apiUserId === undefined) {
          this.answers.set(key, result.payload);
          this.devices.recordAgent(deviceId, result.payload, cached.checkedAt);
        }
        if (!last || !sameModels(last, result.payload)) this.onCatalogChange?.(deviceId, agent);
        return cached;
      })
      .finally(() => {
        if (this.pending.get(key) === promise) this.pending.delete(key);
      });
    this.pending.set(key, promise);
    return promise;
  }

  /**
   * claude that has not fetched its model catalog yet offers only the few models built into it. It has fetched it by
   * the time its process ends, so the check after that has them all (kb/docs/claude-code-behavior.md A19). The first
   * list of a login is therefore not one to go by later, and one that lost models has to be asked for twice.
   */
  private isWhole(now: AgentInspection, before: AgentInspection | undefined): boolean {
    return now.agent !== 'claude' || (!!before && sameLogin(before, now) && !lostModels(before, now));
  }

  /** The device compares as well, but only with the checks since it started. The second answer counts. */
  private async inspect(
    deviceId: string,
    agent: AgentId,
    apiUserId: string | undefined,
    before: AgentInspection | undefined,
  ) {
    const first = await this.sendInspection(deviceId, agent, apiUserId);
    if (!first.ok || !before || !sameLogin(before, first.payload) || this.isWhole(first.payload, before)) return first;
    this.logger.info('claude offers fewer models than before, asking again', {
      deviceId,
      before: before.models.length,
      models: first.payload.models.length,
    });
    return this.sendInspection(deviceId, agent, apiUserId);
  }

  private sendInspection(deviceId: string, agent: AgentId, apiUserId: string | undefined) {
    const auth =
      apiUserId !== undefined ? resolveClaudeApi(this.gateway, deviceId, this.credentials, apiUserId) : undefined;
    if (auth && !auth.ok) return Promise.resolve(auth);
    return this.gateway.sendCommand(deviceId, 'agent.inspect', { agent, ...(auth && { claudeAuth: auth.claudeAuth }) });
  }
}
