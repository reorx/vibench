import { z } from 'zod';
import { agentIdSchema, idSchema, timestampSchema } from './common.ts';

const bytesSchema = z.number().int().nonnegative();
const pidSchema = z.number().int().positive();

/**
 * Protocol v18. One Agent process group this dispatcher recorded in its state_dir, with members still alive.
 * The dispatcher only observes: which group is working, idle or unattributed is the server's call.
 */
export const monitoredProcessSchema = z.object({
  /** The process group id, which is also the pid its leader had. */
  pid: pidSchema,
  /** When the leader started (`ps` lstart). With pid it names one group: a reused pid has another start time. */
  startedAt: timestampSchema,
  agent: agentIdSchema,
  /** Left out for a probe (`claude --version`, `agent.inspect`, the Codex account check). */
  sessionId: idSchema.optional(),
  /** This dispatcher still holds the group: its session runs in this process, or it is a probe still running. */
  held: z.boolean(),
  leaderAlive: z.boolean(),
  /** Processes alive in the group, the leader included when it is alive. */
  members: z.number().int().positive(),
  /** Resident memory of every member together. */
  rssBytes: bytesSchema,
  /** CPU time of every member over the last sample interval; 100 is one core. null on the first sample of a group. */
  cpuPercent: z.number().nonnegative().nullable(),
  /** The leader's command line, or the oldest member's when the leader is gone, cut to 200 characters. */
  command: z.string(),
  /**
   * v54. The command line of the member that used the most CPU time over the last sample interval, cut to 200
   * characters, the values of its --token, --password, --key and the like masked. null when none used 5% of the
   * interval, and on the first sample of a group. Left out by an older dispatcher.
   */
  busyCommand: z.string().nullable().optional(),
  /** v54. When that member started; null whenever busyCommand is. */
  busyStartedAt: timestampSchema.nullable().optional(),
});

export const memPressureSchema = z.enum(['normal', 'warn', 'critical']);

/** Protocol v18. A whole replaceable sample every 30 seconds: no seq, not persisted, not acknowledged. */
export const monitorStateMessageSchema = z.object({
  kind: z.literal('monitor.state'),
  /** When the sample was taken. */
  at: timestampSchema,
  dispatcher: z.object({
    pid: pidSchema,
    startedAt: timestampSchema,
    rssBytes: bytesSchema,
  }),
  machine: z.object({
    cpuCount: z.number().int().positive(),
    load1: z.number().nonnegative(),
    load5: z.number().nonnegative(),
    load15: z.number().nonnegative(),
    memTotalBytes: bytesSchema,
    /** App, wired and compressed memory, as Activity Monitor's "Memory Used". null when it could not be read. */
    memUsedBytes: bytesSchema.nullable(),
    /** macOS memory pressure. null when it could not be read. */
    memPressure: memPressureSchema.nullable(),
    /** The volume of the Vibench home. */
    diskTotalBytes: bytesSchema,
    diskFreeBytes: bytesSchema,
  }),
  processes: z.array(monitoredProcessSchema),
});

/** Protocol v18. End a recorded process group nobody holds. pid and startedAt must both match the record. */
export const processEndPayload = z.object({ pid: pidSchema, startedAt: timestampSchema });

export type MonitoredProcess = z.infer<typeof monitoredProcessSchema>;
export type MemPressure = z.infer<typeof memPressureSchema>;
export type MonitorStateMessage = z.infer<typeof monitorStateMessageSchema>;
