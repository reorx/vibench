import { ROUTER_AGENTS } from '@vibench/coordinator';
import type { DevicePermissionReport, SetupGuide, SetupGuideAction } from '@vibench/http';
import type { AgentId } from '@vibench/protocol';
import { and, count, eq } from 'drizzle-orm';
import { liveProjects } from '../live-projects.ts';
import type { WebEventBus } from '../../bus.ts';
import type { Db } from '../../db/client.ts';
import { passkeys, projects, setupGuide } from '../../db/schema.ts';
import type { PasskeyScope } from '../../auth/service.ts';
import { AppError, notFound } from '../../errors.ts';
import type { DispatcherGateway } from '../../gateway/gateway.ts';
import type { HostPairingState } from '../../relay/host.ts';
import type { CoordinatorService } from '../coordinators.ts';
import type { DeviceService } from '../devices.ts';
import type { FollowUpAgentSettingsService } from '../follow-up-agent-settings.ts';
import { firstRunDelivered } from './first-run.ts';
import { confirmDefaults, globalFile, issueDefault, PREFERENCE_TEXT } from './preference-file.ts';
import { guideState, permissionsGranted, type Facts } from './steps.ts';

type Row = typeof setupGuide.$inferSelect;
type Change = Partial<Omit<Row, 'userId'>>;

/** What a later version's checklist is compared with (the fourth phase); raised when it adds an item. */
const CHECKLIST_REVISION = 1;

/** The guide answers without the device when it takes longer; the step then stays as it was. */
const FILE_CHECK_MS = 2_000;

const AGENTS: readonly AgentId[] = ['claude', 'codex', 'agy'];

interface Options {
  db: Db;
  now: () => Date;
  bus: WebEventBus;
  gateway: DispatcherGateway;
  devices: DeviceService;
  coordinator: CoordinatorService;
  issueAgents: FollowUpAgentSettingsService;
  hostPairing: () => HostPairingState;
  /** The device's stored permission report (null before any check). */
  permissions?: (deviceId: string) => Pick<DevicePermissionReport, 'items'> | null;
  /** The passkeys that can log in through the relay now. */
  passkeyScope: () => PasskeyScope | null;
}

async function answerWithin<T>(ms: number, answer: Promise<T>): Promise<T | 'unknown'> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<'unknown'>((resolve) => {
    timer = setTimeout(() => resolve('unknown'), ms);
  });
  return Promise.race([answer.catch(() => 'unknown' as const), late]).finally(() => clearTimeout(timer));
}

const UNDECIDED = {
  skipped: [],
  defaultsConfirmedAt: null,
  appInstalledAt: null,
  firstCoordinatorId: null,
  closedAt: null,
  cardDismissedAt: null,
  completedAt: null,
  acknowledgedRevision: CHECKLIST_REVISION,
} satisfies Omit<Row, 'userId'>;

/**
 * 设置向导 (kb/plans/2026-12-17-onboarding/setup-guide.md): gathers the facts about the Server's own device,
 * keeps the user's decisions, and writes completedAt the first time everything needed is there.
 */
export class SetupGuideService {
  private readonly options: Options;
  /** The Server's device, remembered while it is offline. */
  private localDevice: string | null = null;

  constructor(options: Options) {
    this.options = options;
  }

  async get(userId: string): Promise<SetupGuide> {
    const device = this.device();
    const preferenceFile = await this.preferenceFile(userId, device);
    const row = this.row(userId);
    const state = guideState(this.facts(row, device?.id ?? null, preferenceFile), row);
    const completedAt = row.completedAt ?? (state.complete ? this.options.now().toISOString() : null);
    if (completedAt !== row.completedAt) this.save(userId, { completedAt });
    return {
      steps: state.steps,
      remaining: state.remaining,
      completedAt,
      // Once the first Coordinator has started, the home page is the user's again: its result is waited for there.
      shouldOpen: !completedAt && !row.closedAt && row.firstCoordinatorId === null,
      showCard: !completedAt && !row.cardDismissedAt,
      device,
      firstCoordinatorId: row.firstCoordinatorId,
      preferenceText: PREFERENCE_TEXT,
    };
  }

  async decide(userId: string, input: SetupGuideAction): Promise<SetupGuide> {
    if (input.action === 'confirm_defaults') await this.confirmDefaults(userId);
    else this.save(userId, this.change(userId, input));
    this.changed(userId);
    return this.get(userId);
  }

  /** Something the guide depends on changed outside it. Coarse: the page reads the guide again. */
  changed(userId?: string): void {
    this.options.bus.publish([{ type: 'setup_guide.updated' }], userId);
  }

  private async confirmDefaults(userId: string): Promise<void> {
    const { coordinator, gateway, issueAgents, now } = this.options;
    const device = this.device();
    if (!device) throw new AppError(503, 'dispatcher_offline', '还没有连上这台 Mac 的后台服务');
    const read = await confirmDefaults({
      preview: () => coordinator.devicePreference(device.id, userId),
      create: (path, content) => gateway.sendCommand(device.id, 'fs.create', { path, content }),
    });
    const selection = issueDefault(read);
    if (selection && !issueAgents.get(userId).execute) issueAgents.save(userId, { kind: 'execute', selection });
    this.save(userId, { defaultsConfirmedAt: now().toISOString() });
  }

  /** Asked of the device only while the answer can change a step: after 就用这些, until the guide is over. */
  private async preferenceFile(userId: string, device: SetupGuide['device']): Promise<Facts['preferenceFile']> {
    const { defaultsConfirmedAt, completedAt } = this.row(userId);
    if (!device?.online || !defaultsConfirmedAt || completedAt) return 'unknown';
    // Only the file: an empty catalog asks nothing of the agents.
    const read = this.options.coordinator.coordinators
      .previewPreference({ deviceId: device.id, createdBy: userId }, {})
      .then((preference) => (globalFile({ preference }).state === 'missing' ? 'missing' : 'present'));
    return answerWithin(FILE_CHECK_MS, read);
  }

  private change(userId: string, input: Exclude<SetupGuideAction, { action: 'confirm_defaults' }>): Change {
    const now = this.options.now().toISOString();
    const { skipped, appInstalledAt } = this.row(userId);
    switch (input.action) {
      case 'skip':
        return { skipped: [...new Set([...skipped, input.step])] };
      case 'unskip':
        return { skipped: skipped.filter((step) => step !== input.step) };
      case 'close':
        return { closedAt: now };
      case 'dismiss_card':
        return { cardDismissedAt: now };
      case 'app_installed':
        return { appInstalledAt: appInstalledAt ?? now };
      case 'start_first_run':
        if (!this.options.coordinator.coordinators.get(input.coordinatorId)) throw notFound('Coordinator');
        return { firstCoordinatorId: input.coordinatorId };
    }
  }

  private row(userId: string): Row {
    return (
      this.options.db.select().from(setupGuide).where(eq(setupGuide.userId, userId)).get() ?? { userId, ...UNDECIDED }
    );
  }

  private save(userId: string, change: Change): void {
    this.options.db
      .insert(setupGuide)
      .values({ userId, ...UNDECIDED, ...change })
      .onConflictDoUpdate({ target: setupGuide.userId, set: change })
      .run();
  }

  /** The device the Server runs on (G4): the one connected from this machine, the first one until then. */
  private device(): SetupGuide['device'] {
    const { gateway, devices } = this.options;
    this.localDevice = gateway.localDeviceId() ?? this.localDevice;
    const known = devices.list();
    const device = known.find(({ id }) => id === this.localDevice) ?? known[0];
    return device ? { id: device.id, name: device.name, online: gateway.isOnline(device.id) } : null;
  }

  private facts(row: Row, deviceId: string | null, preferenceFile: Facts['preferenceFile']): Facts {
    const { db, devices } = this.options;
    const ready = (agent: AgentId) => {
      const stored = deviceId ? devices.storedAgent(deviceId, agent)?.inspection : undefined;
      return stored !== undefined && stored.installed && stored.authenticated;
    };
    return {
      permissionsGranted: deviceId ? permissionsGranted(this.options.permissions?.(deviceId) ?? null) : null,
      agents: AGENTS.map((agent) => ({ agent, ready: ready(agent) })),
      coordinatorAgents: ROUTER_AGENTS,
      preferenceFile,
      phoneLinked: this.phoneLinked(),
      projects: deviceId
        ? db.select({ n: count() }).from(projects).where(and(liveProjects, eq(projects.deviceId, deviceId))).get()!.n
        : 0,
      firstRunDelivered: row.firstCoordinatorId !== null && firstRunDelivered(db, row.firstCoordinatorId),
    };
  }

  private phoneLinked(): boolean {
    const { db, hostPairing, passkeyScope } = this.options;
    const scope = passkeyScope();
    if (!scope || hostPairing().membership !== 'joined') return false;
    const usable = and(eq(passkeys.hostId, scope.hostId), eq(passkeys.rpId, scope.rpId));
    return db.select({ id: passkeys.id }).from(passkeys).where(usable).limit(1).get() !== undefined;
  }
}
