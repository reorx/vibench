import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { removeWorkHours, parsePreference, PREFERENCE_MAX_BYTES, preferencePath } from '@vibench/coordinator';
import { rewriteModels } from '@vibench/coordinator/rewrite-models';
import { toColon } from '@vibench/prompts';
import type { CommandName, CommandPayload } from '@vibench/protocol';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client.ts';
import { coordinatorConfigRewrite, devices, projects } from '../db/schema.ts';
import type { CommandOutcome, DispatcherGateway } from '../gateway/gateway.ts';
import type { Logger } from '../logger.ts';
import { liveProjects } from './live-projects.ts';

// After the update to the version that reads an effort after a colon, the coordinator.yaml files of this Mac are turned
// once: opus/high → opus:high (kb/plans/2026-12-25-pi-support/notation.md「什么时候换」). The global one and that of every
// Project here. Only by an installed version: the others on this Mac read the same global file, and the installed one
// may be from before the colon. Only after the update is confirmed: until then it may go back, with files it can read.

/** How long a reader of the files waits for this. */
const WAIT_MS = 10_000;
/** Projects looked at together: one that waits for a permission takes seconds to say so. */
const AT_ONCE = 4;
/** Someone else writes the file at the same moment. */
const TRIES = 3;
const NOTHING_THERE = ['path_not_found', 'not_a_file'];
/** The system or its disk does not let the device in: a read would hang as well. */
const CLOSED = ['privacy_pending', 'privacy_denied', 'command_timeout'];
const OFFLINE = ['dispatcher_offline', 'dispatcher_disconnected'];

type Job = { path: string; project?: string; models: boolean; hours: boolean };
type Left = { path: string; error: string };

class DeviceGone extends Error {}

export interface ConfigNotationOptions {
  db: Db;
  importWorkHours(hours: string[]): void;
  gateway: DispatcherGateway;
  /** Of the installed package; undefined: not installed, nothing is ever done. */
  version: string | undefined;
  logger: Logger;
  waitMs?: number;
}

export class ConfigNotation {
  private readonly options: ConfigNotationOptions;
  private open = false;
  /** Done in this process, or there was nothing to do. What could not be written waits for the next one. */
  private done: boolean;
  private running: Promise<void> | undefined;

  constructor(options: ConfigNotationOptions) {
    this.options = options;
    this.done = options.version === undefined;
  }

  /** The Server is open: the version stays, so the files may be changed. */
  start(): void {
    this.open = true;
    this.begin();
  }

  /** A device can be sent commands. */
  onReady(): void {
    this.begin();
  }

  close(): void {
    this.done = true;
  }

  /** For who reads the files: resolves when they are turned, when there is nothing to wait for, or after WAIT_MS. */
  async ready(): Promise<void> {
    this.begin();
    if (!this.running) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, this.options.waitMs ?? WAIT_MS)));
    await Promise.race([this.running, late]);
    clearTimeout(timer);
  }

  private begin(): void {
    if (this.done || !this.open || this.running) return;
    const deviceId = this.options.gateway.localDeviceId();
    if (!deviceId) return;
    this.running = this.turnAll(deviceId)
      .catch((error) => {
        // Not kept: all of it again when the device is back, and what is turned already stays as it is.
        if (!this.done) this.options.logger.warn('coordinator.yaml updates not finished yet', { error: String(error) });
      })
      .finally(() => (this.running = undefined));
  }

  private async turnAll(deviceId: string): Promise<void> {
    const { db, logger } = this.options;
    const held = db.select().from(coordinatorConfigRewrite).get();
    const pending = (path: string, list?: Left[] | null) => !list || list.some((left) => left.path === path);
    if (held?.remaining?.length !== 0 || held?.hoursRemaining?.length !== 0) {
      const files = this.files(deviceId)
        .map((file) => ({
          ...file,
          models: pending(file.path, held?.remaining),
          hours: pending(file.path, held?.hoursRemaining),
        }))
        .filter((job) => job.models || job.hours);
      const failed = await this.turnEach(deviceId, files);
      if (this.done) return;
      const remaining = failed.filter(({ path }) => pending(path, held?.remaining));
      const hoursRemaining = failed.filter(({ path }) => pending(path, held?.hoursRemaining));
      const changes = { remaining, hoursRemaining };
      db.insert(coordinatorConfigRewrite)
        .values({ id: 1, ...changes })
        .onConflictDoUpdate({ target: coordinatorConfigRewrite.id, set: changes })
        .run();
      logger.info('coordinator.yaml updates checked', { files: files.length, remaining: failed });
    }
    this.done = true;
  }

  /** The global file first, then those of the Projects, each with the directory to ask for before it is read. */
  private files(deviceId: string): { path: string; project?: string }[] {
    const { db } = this.options;
    const device = db.select({ home: devices.home }).from(devices).where(eq(devices.id, deviceId)).get();
    const own = db
      .select({ path: projects.path })
      .from(projects)
      .where(and(eq(projects.deviceId, deviceId), liveProjects))
      .all();
    const files = new Map<string, { path: string; project?: string }>();
    if (device?.home) files.set(preferencePath(device.home), { path: preferencePath(device.home) });
    for (const { path: project } of own) {
      const path = preferencePath(project);
      if (!files.has(path)) files.set(path, { path, project });
    }
    return [...files.values()];
  }

  private async turnEach(deviceId: string, files: Job[]): Promise<Left[]> {
    const left: Left[] = [];
    const waiting = [...files];
    const next = async (): Promise<void> => {
      for (let file = waiting.shift(); file; file = waiting.shift()) {
        const error = await this.turnFile(deviceId, file);
        if (!error) continue;
        left.push({ path: file.path, error });
        this.options.logger.warn('a coordinator.yaml could not be updated', { path: file.path, error });
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
    return left;
  }

  /** The code of what kept it from being written; undefined when it is done or there is nothing to do. */
  private async turnFile(deviceId: string, job: Job): Promise<string | undefined> {
    const { path, project } = job;
    if (project) {
      const found = await this.send(deviceId, 'repo.validate', { path: project });
      if (!found.ok && CLOSED.includes(found.error.code)) return found.error.code;
    }
    for (let tries = TRIES; ; tries--) {
      const read = await this.send(deviceId, 'fs.readBytes', { path, offset: 0, length: PREFERENCE_MAX_BYTES + 1 });
      if (!read.ok) return NOTHING_THERE.includes(read.error.code) ? undefined : read.error.code;
      const bytes = Buffer.from(read.payload.base64, 'base64');
      const turned = this.turned(job, bytes);
      if (!turned) return undefined;
      // Persist before deleting the only copy. A retry must never overwrite a day saved on the page.
      if (!project && turned.hours) this.options.importWorkHours(turned.hours);
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const written = await this.send(deviceId, 'fs.replace', { path, sha256, content: turned.text });
      if (written.ok) {
        this.options.logger.info('a coordinator.yaml was updated', {
          path,
          changed: turned.changed,
        });
        return undefined;
      }
      if (written.error.code !== 'file_changed' || tries === 1) return written.error.code;
    }
  }

  /** null: nothing to turn, or it does not read. Then it did not before either, and who opens it is told what is wrong. */
  private turned({ path, models, hours }: Job, bytes: Uint8Array) {
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      const parsed = parsePreference(text).data;
      if (!parsed) return null;
      const old = hours ? parsed.router?.work_hours : undefined;
      const next = old ? removeWorkHours(text) : text;
      const turned = models ? rewriteModels(next, toColon) : null;
      if (!old && !turned) return null;
      return { text: turned?.text ?? next, hours: old, changed: (turned?.changed ?? 0) + (old ? 1 : 0) };
    } catch (error) {
      this.options.logger.warn('a coordinator.yaml is left as it is', { path, error: String(error) });
      return null;
    }
  }

  private async send<Name extends CommandName>(
    deviceId: string,
    name: Name,
    payload: CommandPayload<Name>,
  ): Promise<CommandOutcome<Name>> {
    const outcome = await this.options.gateway.sendCommand(deviceId, name, payload);
    if (!outcome.ok && OFFLINE.includes(outcome.error.code)) throw new DeviceGone(outcome.error.code);
    return outcome;
  }
}
