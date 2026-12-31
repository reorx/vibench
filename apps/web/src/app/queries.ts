import type {
  DeckAttentionResponse,
  DeckIssueGroup,
  NotificationPreferences,
  Session,
  RequestItem,
} from '@/lib/api/types.ts';
import type { DeckHandover, DraftKind } from '@/lib/deck-draft.ts';
import type { DeckScope } from '@/lib/deck-queries.ts';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { TEXT_LIMIT } from '@/lib/files.ts';
import { findVersion } from '@/lib/plan-versions.ts';
import { firstMessageOf } from '@/lib/session-card.ts';
import { appearanceSaveOptions } from '@/lib/appearance-save.ts';
import { deckLayoutQuery, deckLayoutSaveOptions } from '@/lib/deck-layout.ts';
import { startSettingsQuery } from '@/lib/start-settings.ts';
import { wholeSaveOptions } from '@/lib/whole-save.ts';
import { mutationKeys } from '@/lib/mutation-keys.ts';
import { notificationSettingsQuery, notificationSettingsSaveOptions } from '@/lib/notification-settings.ts';
import { encodeWav } from '@vibench/connection/notification-sounds';
import type { Take } from '@/lib/sound-edit.ts';
import { customSoundQuery } from './custom-sounds.ts';
import { sanitizeAppearance } from '@/lib/signal-scheme.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { pendingQuestion, type Timeline } from '@/lib/timeline.ts';
import type { ReadTimelinePage } from '@/lib/sync.ts';
import {
  NO_ASKS,
  type PermissionAsks,
  type PermissionId,
} from '@/lib/permissions.ts';
import type {
  Appearance,
  ClaudeProvider,
  DayPart,
  DevicePermissionReport,
  DevicePermissionRequestMode,
  FileRef,
  MonitorRange,
  Project,
  SaveClaudeRuntimeSettingsInput,
  SaveFollowUpAgentSettingsInput,
  Submission,
  SubmissionKind,
} from '@/lib/api/types.ts';
import { activeHerdrViews } from '@/features/herdr/group.ts';
import { api, drafts, permissionAsks, queryClient, stream, sync } from './runtime.ts';

export const useDeckProjects = () => useQuery(sync.deck.read.projects());
export const useProjectList = () => useQuery(sync.deck.read.projectList());
export const useProjectDetails = (id: string) => useQuery(sync.deck.read.projectDetails(id));
export const useDeckStats = (scope: DeckScope) => useQuery(sync.deck.read.stats(scope));
export const useDeckCoordinators = (scope: DeckScope) => useQuery(sync.deck.read.coordinators(scope));
/** Not `active`: neither read nor followed. What others on the page read of it does not draw this one again. */
export const useDeckAttention = (scope: DeckScope, active = true) => useDeckAttentionSelection(scope, active);
export const useDeckAttentionSelection = <T = DeckAttentionResponse>(
  scope: DeckScope,
  active: boolean,
  select?: (list: DeckAttentionResponse) => T,
) => useQuery({ ...sync.deck.read.attention(scope), enabled: active, subscribed: active, select });
export const useDeckIssues = (scope: DeckScope, group: DeckIssueGroup, options?: { enabled?: boolean; q?: string }) =>
  useInfiniteQuery(sync.deck.read.issues(scope, group, options));
export const useDeckIssue = (id: string | null) => useInfiniteQuery(sync.deck.read.issue(id));

/**
 * What a start in this project would use now. Read while something shows it, and again each time it is shown:
 * the files are edited outside. Turned off, it still answers what was read before.
 */
export function useStartPreference(projectId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.startPreference(projectId ?? ''),
    queryFn: ({ signal }) => api.getDeckPreference(projectId!, signal),
    enabled: enabled && projectId !== undefined,
    staleTime: 0,
    // A device that is offline answers so at once, and the panel has 再读一次.
    retry: false,
  });
}

export function useDeckDraft<T>(kind: DraftKind, id: string | null, handover?: DeckHandover<T>) {
  const slot = sync.deck.drafts.slot<T>(kind, id);
  const { key, keep, restore } = handover ?? {};
  useLayoutEffect(() => {
    if (key !== undefined && keep && restore) slot.bindReload(drafts, { key, keep, restore });
  }, [slot, key, keep, restore]);
  return [useSyncExternalStore(slot.subscribe, slot.get), slot] as const;
}

/** Who is logged in: read once. A lost login is handled by the API client, which goes to the login page. */
export function useMe() {
  return useQuery({ queryKey: queryKeys.me, queryFn: api.me, staleTime: Number.POSITIVE_INFINITY, retry: false });
}

/**
 * How this entrance logs in: read once. Only `accountMissing` changes while the server runs, and the
 * login page reads it again itself while it is true.
 */
export function useAuthMethods() {
  return useQuery({ queryKey: queryKeys.authMethods, queryFn: api.authMethods, staleTime: Number.POSITIVE_INFINITY });
}

/** 设置向导. Read again on what it depends on (lib/sync.ts); once completed there is nothing more to hear. */
export function useSetupGuide() {
  return useQuery({ queryKey: queryKeys.setupGuide, queryFn: api.getSetupGuide });
}

export function useSetupDecision() {
  return useMutation({
    mutationFn: api.decideSetupGuide,
    retry: false,
    onSuccess: (guide) => sync.storeSetupGuide(guide),
  });
}

/** The account's passkeys, oldest first. */
export function usePasskeys() {
  return useQuery({ queryKey: queryKeys.passkeys, queryFn: api.listPasskeys });
}

/** The account's command-line clients, approved oldest first. Never pushed: the page reads them when it opens. */
export function useCliClients() {
  return useQuery({ queryKey: queryKeys.cliClients, queryFn: api.listCliClients, staleTime: 0 });
}

/**
 * One request to log a command-line client in, by its code (`undefined`: none to read). Read once: the
 * approval page's own decision writes the answer, and a code past its twenty minutes is not asked again.
 */
export function useCliAuthorization(userCode: string | undefined) {
  return useQuery({
    queryKey: queryKeys.cliAuthorization(userCode ?? ''),
    queryFn: () => api.cliAuthorization(userCode!),
    enabled: userCode !== undefined,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** The host's relay status (GET /api/relay/status): whether a pairing link can be made now. Read fresh each time. */
export function useRelayStatus() {
  return useQuery({
    queryKey: queryKeys.relayStatus,
    queryFn: api.relayStatus,
    staleTime: 0,
    refetchInterval: ({ state: { data } }) =>
      data?.membership === 'joined' && data.enabled && data.connection !== 'connected' ? 3000 : false,
  });
}

/** The VAPID public key and the devices that get notifications, oldest first. Never pushed. */
export function usePushSettings() {
  return useQuery({ queryKey: queryKeys.push, queryFn: api.pushSettings });
}

/** poll: read again every 30 seconds while the page is in front, for Device.processes, which is never pushed. */
export function useDevices({ poll = false }: { poll?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.devices,
    queryFn: api.listDevices,
    refetchInterval: poll ? 30_000 : false,
    refetchIntervalInBackground: false,
  });
}

/** A device's name from the device list, undefined until it is read: the device's errors say which device they are on. */
export function useDeviceName(deviceId: string | undefined) {
  return useDevices().data?.find((device) => device.id === deviceId)?.name;
}

/** Enabled by the persistent device list; navigation and pages share the same live cache. */
export function useHerdr() {
  const devices = useDevices();
  return useQuery({
    queryKey: queryKeys.herdr,
    queryFn: async () => sync.storeHerdr(await api.herdr()),
    enabled: devices.data?.some((device) => device.herdr !== null) ?? false,
    select: (views) => activeHerdrViews(views, devices.data),
  });
}

/** A device's details. Device pushes carry only the list's shape; the sync makes this read again. */
export function useDevice(deviceId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.device(deviceId ?? ''),
    queryFn: () => api.getDevice(deviceId!),
    enabled: deviceId !== undefined,
  });
}

export interface UseDevicePermissionsResult {
  report: DevicePermissionReport | null;
  asks: PermissionAsks;
  checking: boolean;
  checkError: Error | null;
  onOpen: (id: PermissionId, mode?: DevicePermissionRequestMode) => void;
  onCheck: () => void;
}

/**
 * macOS system permissions for one device: reads stored report from DeviceDetail, requests prompts
 * or System Settings, polls every 2 seconds while waiting (up to 2 minutes), and preserves waiting
 * state across remounts (R9).
 */
export function useDevicePermissions(
  deviceId: string | undefined,
  online: boolean,
): UseDevicePermissionsResult {
  const detail = useDevice(deviceId);
  const report = detail.data?.permissions ?? null;
  const reportRef = useRef(report);
  reportRef.current = report;

  const asks = useSyncExternalStore(
    permissionAsks.subscribe,
    () => (deviceId ? permissionAsks.get(deviceId) : NO_ASKS),
  );

  const checkMutation = useMutation({
    mutationFn: async () => {
      if (!deviceId) return null;
      const checked = await api.checkDevicePermissions(deviceId);
      sync.storeDeviceDetail(checked);
      sync.refreshSetupGuide();
      return checked.permissions;
    },
    retry: false,
  });

  useEffect(() => {
    if (!deviceId) return;
    permissionAsks.syncReport(deviceId, report);
  }, [deviceId, report]);

  useEffect(() => {
    if (!deviceId) return;
    const check = async (): Promise<DevicePermissionReport | null> => {
      const checked = await api.checkDevicePermissions(deviceId);
      sync.storeDeviceDetail(checked);
      sync.refreshSetupGuide();
      return checked.permissions;
    };
    const request = (id: PermissionId, mode?: DevicePermissionRequestMode) =>
      api.requestDevicePermission(deviceId, id, mode ? { mode } : undefined);
    return permissionAsks.mount(deviceId, { online, check, request });
  }, [deviceId, online]);

  const onCheck = () => {
    if (!deviceId || !online || checkMutation.isPending) return;
    checkMutation.mutate(undefined, {
      onSuccess: (fresh) => {
        if (fresh !== undefined) permissionAsks.syncReport(deviceId, fresh);
      },
    });
  };

  const onOpen = (id: PermissionId, mode?: DevicePermissionRequestMode) => {
    if (!deviceId || !online) return;
    const check = async (): Promise<DevicePermissionReport | null> => {
      const checked = await api.checkDevicePermissions(deviceId);
      sync.storeDeviceDetail(checked);
      sync.refreshSetupGuide();
      return checked.permissions;
    };
    const request = (target: PermissionId, targetMode?: DevicePermissionRequestMode) =>
      api.requestDevicePermission(deviceId, target, targetMode ? { mode: targetMode } : undefined);
    void permissionAsks.open(deviceId, id, mode, {
      report: reportRef.current,
      check,
      request,
    });
  };

  return {
    report,
    asks,
    checking: checkMutation.isPending,
    checkError: checkMutation.error,
    onOpen,
    onCheck,
  };
}

/** A device's processes and machine from its latest sample, read again every 30 seconds (it is never pushed). */
export function useDeviceMonitor(deviceId: string) {
  return useQuery({
    queryKey: queryKeys.deviceMonitor(deviceId),
    queryFn: () => api.getDeviceMonitor(deviceId),
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });
}

/** A device's charts over a range, read again every minute: a point is added each minute at most. */
export function useDeviceMonitorHistory(deviceId: string, range: MonitorRange) {
  return useQuery({
    queryKey: queryKeys.deviceMonitorHistory(deviceId, range),
    queryFn: () => api.getDeviceMonitorHistory(deviceId, range),
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
}

/** What Vibench takes on every device, read again every 2 seconds while one is being measured, else every 30. */
export function useStorage() {
  return useQuery({
    queryKey: queryKeys.storage,
    queryFn: api.getStorage,
    staleTime: 0,
    refetchInterval: ({ state }) => (state.data?.devices.some((device) => device.measuring) ? 2_000 : 30_000),
    refetchIntervalInBackground: false,
  });
}

/**
 * A Coordinator's work report (kb/plans/2026-12-17-work-report). Read once when the page opens: a
 * Coordinator still at work is drawn up to that moment, and a reload brings it up to date.
 */
export function useWorkReport(coordinatorId: string) {
  return useQuery({
    queryKey: queryKeys.workReport(coordinatorId),
    queryFn: ({ signal }) => api.getWorkReport(coordinatorId, signal),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    // Read again on each visit (new Tasks), and every 2 s while the public titles are being rewritten: no push says when.
    refetchOnMount: 'always',
    refetchInterval: (query) => (query.state.data?.rewrite?.state === 'running' ? 2000 : false),
  });
}

/** The report's commits, on their own: the report is drawn without waiting, and a device offline only costs these. */
export function useWorkReportCommits(coordinatorId: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.workReportCommits(coordinatorId),
    queryFn: ({ signal }) => api.getWorkReportCommits(coordinatorId, signal),
    enabled,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

/** Rewrites the titles that have no public title yet; the labels are read again when it answers. */
export function useRewriteWorkReport(coordinatorId: string) {
  return useMutation({
    mutationFn: () => api.rewriteWorkReportLabels(coordinatorId),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.workReport(coordinatorId) }),
  });
}

/** The user's edits of the public titles; the labels are read again when it answers. */
export function useSaveWorkReportLabels(coordinatorId: string) {
  return useMutation({
    mutationFn: (input: import('@vibench/http').CoordinatorWorkReportLabelsInput) =>
      api.saveWorkReportLabels(coordinatorId, input),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.workReport(coordinatorId) }),
  });
}

/**
 * Confirming titles for the command line's public version, and taking them all back. The answer holds the
 * labels as they now are; the report is read again after either.
 */
export function useConfirmWorkReport(coordinatorId: string) {
  const settle = () => queryClient.invalidateQueries({ queryKey: queryKeys.workReport(coordinatorId) });
  const confirm = useMutation({
    mutationFn: (input: import('@vibench/http').CoordinatorWorkReportConfirmationInput) =>
      api.confirmWorkReportLabels(coordinatorId, input),
    onSettled: settle,
  });
  const revoke = useMutation({
    mutationFn: () => api.revokeWorkReportConfirmations(coordinatorId),
    onSettled: settle,
  });
  return { confirm, revoke };
}

/** Pending until the page has read that the device is being measured. */
export function useMeasureStorage() {
  return useMutation({
    mutationFn: api.measureStorage,
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.storage }),
  });
}


export function useProjects() {
  return useQuery({ queryKey: queryKeys.projects, queryFn: api.listProjects });
}

/** The prompts the user can change. Not pushed: saving and resetting store the answer (sync.storePrompt). */
export function usePrompts() {
  return useQuery({ queryKey: queryKeys.prompts, queryFn: api.listPrompts });
}

/**
 * The session templates (the built-in 返工 first, then the user's own). Not pushed: making, changing
 * and deleting one store the answer (sync.storeSessionTemplate, dropSessionTemplate); saving the
 * rework prompt changes the built-in one (sync.storePrompt).
 */
export function useSessionTemplates() {
  return useQuery({ queryKey: queryKeys.sessionTemplates, queryFn: api.listSessionTemplates });
}

/** What the side agent that finds summaries runs on. Never pushed: saving answers with what was saved. */
export function useSideAgentSettings() {
  return useQuery({ queryKey: queryKeys.sideAgentSettings, queryFn: api.getSideAgentSettings });
}

/**
 * What Code Review and verification sessions run on by default, set under their prompts (null: 与执行
 * 相同). Never pushed: saving answers with what was saved (sync.storeFollowUpAgentSettings).
 */
export function useFollowUpAgentSettings() {
  return useQuery({ queryKey: queryKeys.followUpAgentSettings, queryFn: api.getFollowUpAgentSettings });
}

/** Saves one of the two defaults of the prompts page; null is 与执行相同. */
export function saveFollowUpAgentSettings(input: SaveFollowUpAgentSettingsInput) {
  return api.saveFollowUpAgentSettings(input).then((settings) => {
    sync.storeFollowUpAgentSettings(settings);
    return settings;
  });
}

/**
 * How new Claude sessions run (Agents 页), the user's own or the built-in default, which is there too.
 * Never pushed: saving answers with what was saved (`saveClaudeRuntimeSettings`).
 */
export function useClaudeRuntimeSettings() {
  return useQuery({ queryKey: queryKeys.claudeRuntimeSettings, queryFn: api.getClaudeRuntimeSettings });
}

export function useClaudeApiCredentials() {
  return useQuery({
    queryKey: queryKeys.claudeApiCredentials,
    queryFn: api.getClaudeApiCredentials,
    staleTime: 60_000,
  });
}

/** Saves the account's Claude runtime, or drops it (null: back to the built-in default). */
export function saveClaudeRuntimeSettings(input: SaveClaudeRuntimeSettingsInput) {
  return api.saveClaudeRuntimeSettings(input).then((settings) => {
    sync.storeClaudeRuntimeSettings(settings);
    return settings;
  });
}

/**
 * The account's colours and categories (外观), as the Web can use them (sanitizeAppearance: only the
 * names it knows; the hosted page does not trust the host). Pushed after every save, from any device,
 * and read again on reconnecting (sync), so it is never stale otherwise. `enabled` false before login.
 */
export function useAppearance(enabled = true) {
  return useQuery({
    queryKey: queryKeys.appearance,
    queryFn: async () => sync.appearance.heard(await api.getAppearance()),
    staleTime: Number.POSITIVE_INFINITY,
    select: usableAppearance,
    enabled,
  });
}

function usableAppearance(appearance: Appearance): Appearance {
  return { ...appearance, settings: sanitizeAppearance(appearance.settings) };
}

/**
 * Saves the account's appearance: `mutate(settings)` with the whole new settings (lib/signal-scheme.ts
 * withSlotColor, withReasonCategory, withPreset), null back to the default. Shown at once, saved one
 * after another, back to what the server last said when it fails (lib/appearance-save.ts). One per
 * page: its `error` is the last save's.
 */
export function useSaveAppearance() {
  return useMutation(appearanceSaveOptions(api.saveAppearance, sync.appearance));
}

/** Which Coordinators are pinned, and the order of the projects. Pushed after every save, from any device. */
export function useDeckLayout() {
  return useQuery(deckLayoutQuery(api.getDeckLayout, sync.deckLayout));
}

export function useStartSettings() {
  return useQuery(startSettingsQuery(api.getStartSettings, sync.startSettings)).data;
}

export function useSaveStartSettings() {
  return useMutation(
    wholeSaveOptions(mutationKeys.startSettings, api.saveStartSettings, (value) => value, sync.startSettings),
  );
}

/**
 * autopilot 和工作时段: the day, what the user wrote for the deputy, and who was changed by hand. Read each time a page
 * or a card shows it: a level changed by hand is pushed with its Coordinator alone.
 */
export function useAutopilot() {
  return useQuery({
    queryKey: queryKeys.autopilot,
    queryFn: async () => sync.autopilot.heard(await api.getAutopilot()),
    staleTime: 0,
  });
}

/** `mutate(day)` with all of its parts; refused when it changed elsewhere since the page read it. */
export function useSaveAutopilotDay() {
  return useMutation(
    wholeSaveOptions(
      mutationKeys.autopilot,
      (day: DayPart[]) => api.saveAutopilotDay({ day, was: sync.autopilot.settled?.day ?? day }),
      (day, held) => ({ ...held!, day }),
      sync.autopilot,
    ),
  );
}

/** Not shown before it is saved: the window it is written in stays open until then. */
export function useSaveDeputyPreferences() {
  return useMutation(
    wholeSaveOptions(mutationKeys.autopilot, api.saveDeputyPreferences, (_input, held) => held!, sync.autopilot),
  );
}

/** deputy 的系统提示词, read apart: the cards that read the rest have no use for so long a text. */
export function useDeputyPrompt() {
  return useQuery({
    queryKey: queryKeys.deputyPrompt,
    queryFn: async () => sync.deputyPrompt.heard(await api.getDeputyPrompt()),
    staleTime: 0,
  });
}

/** Not shown before it is saved, as the preferences. */
export function useSaveDeputyPrompt() {
  return useMutation(
    wholeSaveOptions(mutationKeys.deputyPrompt, api.saveDeputyPrompt, (_input, held) => held!, sync.deputyPrompt),
  );
}

/** 每道题都让 deputy 试答. */
export function useSaveDeputyAlways() {
  return useMutation(
    wholeSaveOptions(
      mutationKeys.autopilot,
      (on: boolean) => api.saveDeputyAlways({ on }),
      (on, held) => ({ ...held!, always: on }),
      sync.autopilot,
    ),
  );
}

export function useDeputyAccuracy() {
  return useQuery({ queryKey: queryKeys.deputyAccuracy, queryFn: api.getDeputyAccuracy, staleTime: 0 });
}

export function useSaveDeckLayout() {
  return useMutation(deckLayoutSaveOptions(api.saveDeckLayout, sync.deckLayout));
}

/** Which of a Coordinator's notices the account wants, and with what sound (通知类型). Pushed after every save. */
export function useNotificationSettings() {
  return useQuery(notificationSettingsQuery(api.getNotificationSettings, sync.notificationSettings));
}

/**
 * Saves them: `mutate(settings)` with the whole new settings (lib/notification-settings.ts), shown at once, back to
 * what the server last said when it fails (lib/whole-save.ts). One per row: its `error` is that row's last save's.
 */
export function useSaveNotificationSettings() {
  return useMutation(notificationSettingsSaveOptions(api.saveNotificationSettings, sync.notificationSettings));
}

/** A sound the user recorded, as samples: fetched once, however many places draw it (app/custom-sounds.ts). */
export function useRecordedSound(id: string) {
  return useQuery(customSoundQuery(id, api.readNotificationSound));
}

/** Saves a recording as one of the account's sounds: the last of them in what `saved` gets, on the page or not. */
export function useSaveRecording(saved: (preferences: NotificationPreferences) => void) {
  return useMutation({
    mutationFn: ({ name, take }: { name: string; take: Take }) =>
      api.addNotificationSound(name, encodeWav(take.samples, take.sampleRate)),
    retry: false,
    onSuccess: (preferences, { take: { samples, sampleRate } }) => {
      sync.storeNotificationPreferences(preferences);
      sync.storeNotificationSound(preferences.sounds.at(-1)!.id, { samples, sampleRate });
      saved(preferences);
    },
  });
}

/**
 * The account's agent presets, shared by every agent picker on a page. Read again whenever a picker
 * opens (changes on another device included), and after a preset is saved (sync.refreshAgentPresets),
 * so the other pickers list it too.
 */
export function useAgentPresets() {
  return useQuery({ queryKey: queryKeys.agentPresets, queryFn: api.listAgentPresets, staleTime: 0 });
}

/**
 * What the account's last new issue chose (上次新建 Issue 的选择), read afresh each time a new issue's
 * form opens: an issue made on another device since counts. Not retried: the form starts without it.
 */
export function useIssueChoices(enabled = true) {
  return useQuery({
    queryKey: queryKeys.issueChoices,
    queryFn: api.getIssueChoices,
    staleTime: 0,
    retry: false,
    enabled,
  });
}

export function useWorkbench() {
  return useQuery({
    queryKey: queryKeys.workbench,
    queryFn: async () => sync.freshWorkbench(await api.getWorkbench()),
    refetchInterval: 15000,
    refetchIntervalInBackground: false,
  });
}

/** Complete issue activities, oldest first; reconnects and subject pushes trigger fresh reads. */
export function useActivities(issueId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.activities(issueId ?? ''),
    queryFn: async () => sync.freshActivities(issueId!, await api.listActivities(issueId!)),
    enabled: issueId !== undefined,
  });
}

export function useProject(projectId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.project(projectId ?? ''),
    queryFn: async () => {
      const project = await api.getProject(projectId!);
      if (project.git) return project;
      // Check for a later git init without making offline projects unreadable.
      const refreshed = await api.getProject(project.id, { refreshGit: true }).catch(() => project);
      if (refreshed.git) void queryClient.invalidateQueries({ queryKey: queryKeys.projects });
      return refreshed;
    },
    enabled: projectId !== undefined,
  });
}

/**
 * The Project when it was deleted: what an old link leads to is read only, and says so. The list of Projects is
 * without it; only then is it read by its id.
 */
export function useDeletedProject(projectId: string | undefined): Project | undefined {
  const projects = useProjects().data;
  const gone = projects !== undefined && !projects.some((project) => project.id === projectId);
  const project = useProject(gone ? projectId : undefined).data;
  return gone && project?.deletedAt ? project : undefined;
}

export function useCategories(projectId: string) {
  return useQuery({
    queryKey: queryKeys.categories(projectId),
    queryFn: () => api.listCategories(projectId),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

// A read may be answered after a push that is newer; the newer copy is kept.

export function useIssues(projectId: string) {
  return useQuery({
    queryKey: queryKeys.issues(projectId),
    queryFn: async () => sync.freshIssues(projectId, await api.listIssues(projectId)),
  });
}

/** The project's Issues for a page that only refers to them. The full list is some fifteen times the size. */
export function useIssueRefs(projectId: string) {
  return useQuery({
    queryKey: queryKeys.issueRefs(projectId),
    queryFn: async () => sync.freshIssueRefs(await api.listIssueRefs(projectId)),
  });
}

export function useIssue(issueId: string) {
  return useQuery({
    queryKey: queryKeys.issue(issueId),
    queryFn: async () => sync.freshIssue(await api.getIssue(issueId)),
  });
}

/**
 * What the issue has: its plan with all its versions, without their text. Kept up to date by the
 * pushes of its items, which come on every connection, and read again after a reconnection.
 */
export function useIssueItems(issueId: string | undefined) {
  return useQuery({
    queryKey: queryKeys.issueItems(issueId ?? ''),
    queryFn: async () => sync.freshIssueItems(issueId!, await api.listIssueItems(issueId!)),
    enabled: issueId !== undefined,
  });
}

/**
 * The version an entry of the register points at, with its item, from the issue's items. When the
 * list does not have it (the push that brought it was lost, or the entry overtook it), the list is
 * read again.
 */
export function useEntryVersion(issueId: string | undefined, versionId: string | null | undefined) {
  const items = useIssueItems(issueId);
  const found = findVersion(items.data, versionId);
  const missing = issueId !== undefined && versionId != null && items.data !== undefined && !found;
  useEffect(() => {
    // Again whenever the list changes and still lacks it; the sync asks once for each state of the list.
    if (missing) sync.ensureVersion(issueId!, versionId!);
  }, [missing, issueId, versionId, items.data]);
  return { ...found, items };
}

export function useTurnReports(sessionId: string) {
  return useQuery({ queryKey: queryKeys.sessionReports(sessionId), queryFn: () => api.listTurnReports(sessionId) });
}

/**
 * Every submission of the issue, all kinds, oldest first: the verifications, the Code Reviews and the
 * artifacts submissions, which each part of the page picks by kind. Read again when one is submitted
 * (sync). `enabled`: false until a session or the issue's activity tells there is something to read.
 */
export function useSubmissions(issueId: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.submissions(issueId),
    queryFn: () => api.listSubmissions(issueId),
    enabled,
  });
}

/**
 * The start of a text file (a report, a log), up to TEXT_LIMIT, and whether more follows. A file
 * stored when submitted never changes, so it is read once; one read from its device is what the
 * file is now, read again each time it is opened.
 */
export function useFileText(issueId: string, file: Pick<FileRef, 'id' | 'stored'>, enabled = true) {
  return useQuery({
    queryKey: queryKeys.fileText(issueId, file.id),
    queryFn: () => api.readFileText(issueId, file.id, TEXT_LIMIT),
    staleTime: file.stored ? Number.POSITIVE_INFINITY : 0,
    enabled,
  });
}

/**
 * How a file not stored when submitted stands on its device now (there, changed, gone, the device
 * offline): read before it is shown, and again when it is shown anew. A stored file needs none:
 * `enabled` is false for it.
 */
export function useFileState(issueId: string, file: Pick<FileRef, 'id' | 'stored'>) {
  return useQuery({
    queryKey: queryKeys.fileState(issueId, file.id),
    queryFn: () => api.fileState(issueId, file.id),
    staleTime: 0,
    enabled: !file.stored,
  });
}

/**
 * The submission of `kind` a session submitted last: the `number` its session says it has (a main
 * session can submit more than one verification). When the list held does not have it yet (it was
 * read before the session submitted), the list is read again, once a number.
 */
export function useSubmission<K extends SubmissionKind>(
  issueId: string,
  kind: K,
  sessionId: string,
  number: number | undefined,
) {
  const list = useSubmissions(issueId);
  const submission = list.data?.find(
    (held): held is Extract<Submission, { kind: K }> =>
      held.kind === kind && held.sessionId === sessionId && held.number === number,
  );
  const missing = number !== undefined && list.data !== undefined && submission === undefined && !list.isFetching;
  const [asked, setAsked] = useState<number>();
  useEffect(() => {
    if (!missing || asked === number) return;
    setAsked(number);
    void list.refetch();
  }, [missing, asked, number, list]);
  return { submission, list };
}

/**
 * The issue's submissions, read for a report that wrote `ids` (待你处理): not read when it wrote
 * none. When the list held lacks one of them (it was read before the report took effect), it is
 * read again, once for those ids.
 */
export function useReportSubmissions(issueId: string, ids: string[]) {
  const list = useSubmissions(issueId, ids.length > 0);
  const key = ids.join(' ');
  const missing =
    list.data !== undefined && !list.isFetching && ids.some((id) => !list.data.some((held) => held.id === id));
  const [asked, setAsked] = useState<string>();
  useEffect(() => {
    if (!missing || asked === key) return;
    setAsked(key);
    void list.refetch();
  }, [missing, asked, key, list]);
  return list;
}

/** One version with its text, by its number. The text of a version never changes, so it is read once. */
export function useVersionContent(issueId: string, itemId: string, version: string) {
  return useQuery({
    queryKey: queryKeys.itemVersion(issueId, itemId, version),
    queryFn: () => api.getItemVersion(issueId, itemId, version),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/**
 * The text of a session's first message, for a session without a title whose timeline held does not
 * reach back to its start: its first entries are read once, apart from the timeline (a message's
 * text never changes). null when they hold no message.
 */
export function useFirstMessage(sessionId: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.firstMessage(sessionId),
    queryFn: async () => firstMessageOf((await api.listItems(sessionId, { after: 0, limit: 10 })).items)?.text ?? null,
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/**
 * A session's timeline, kept up to date by pushes. The session is subscribed on the push channel and
 * its first page (of `first` items, else the server's own size) read at the same time: the page shows
 * as soon as it is here, and once the channel carries the session, what happened before that is
 * caught up (lib/sync.ts).
 */
export function useTimeline(sessionId: string | undefined, readPage?: ReadTimelinePage, first?: number) {
  useEffect(() => {
    if (!sessionId) return;
    const unsubscribe = stream.subscribe(sessionId);
    const releaseTimeline = sync.retainTimeline(sessionId);
    return () => {
      unsubscribe();
      releaseTimeline();
    };
  }, [sessionId]);

  return useQuery<Timeline>({
    queryKey: queryKeys.timeline(sessionId ?? ''),
    queryFn: () => sync.loadTimeline(sessionId!, readPage, first),
    enabled: sessionId !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/** Read a question outside the loaded pages without creating a gap in the timeline. */
export function usePendingQuestion(session: Session | null, timeline: Timeline | undefined) {
  const local = pendingQuestion(timeline);
  const id = session?.waitingRequestId;
  const missing = Boolean(timeline && id && local?.requestId !== id);
  const remote = useQuery({
    queryKey: queryKeys.request(session?.id ?? '', id ?? ''),
    queryFn: () => api.getRequest(session!.id, id!),
    enabled: missing,
    structuralSharing: (old, next) => {
      const held = old as RequestItem | undefined;
      return held && held.updatedAt > (next as RequestItem).updatedAt ? held : next;
    },
  });
  if (!missing) return { request: local };
  const item = remote.data;
  return {
    request: item?.state === 'pending' && item.request.kind === 'question' ? item : undefined,
    loading: remote.isPending,
    error: remote.error,
  };
}

/** The connection state of the push channel, for the banner. */
export function useStreamState() {
  return useSyncExternalStore(stream.watch, () => stream.state);
}
