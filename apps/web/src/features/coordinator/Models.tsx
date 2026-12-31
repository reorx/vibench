import { type ComponentProps, type ReactNode, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Link } from 'react-router';
import { paths } from '@/app/paths.ts';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { type AgentDirectory, AgentPicker } from '@/features/agents/AgentPicker.tsx';
import { EffortGauge } from '@/features/agents/EffortGauge.tsx';
import { ProviderLogo } from '@/features/agents/ProviderLogo.tsx';
import { modelLabel } from '@/lib/agent-picker.ts';
import type { AgentEntry, CoordinatorDetail, CoordinatorModelChoice } from '@/lib/api/types.ts';
import { providerOf } from '@/lib/claude-provider.ts';
import { missing, MISSING_WORDS } from '@/lib/coordinator-models.ts';
import { agentLabel } from '@/lib/labels.ts';
import type { ModelRow } from '@/lib/start-preference.ts';
import './models.css';

/** A model as the start options and the title menu write it: its maker's mark, its name, and the effort after its gauge. */
export function ModelFace({
  choice,
  entries,
  noEffort = '默认 effort',
}: {
  choice: CoordinatorModelChoice;
  entries: AgentEntry[] | undefined;
  /** What stands for an effort nobody names. */
  noEffort?: string;
}) {
  return (
    <span className="model-face font-mono">
      <ProviderLogo agent={choice.agent} inline />
      <span className="model-name">{modelLabel(choice, entries)}</span>
      <span className="model-power">
        <EffortGauge compact effort={choice.effort} />
        <span className="model-effort">{choice.effort ?? noEffort}</span>
      </span>
    </span>
  );
}

/** What a choice of a model hangs from: the button that says it, and what it is as it is drawn there. */
function ModelButton({
  about,
  shown,
  words,
  entries,
  gone,
  ...button
}: {
  /** For screen readers, before the model. */
  about: string;
  shown: CoordinatorModelChoice | undefined;
  /** Said when there is no model to name. */
  words: string;
  entries: AgentEntry[] | undefined;
  gone: boolean;
} & Omit<ComponentProps<'button'>, 'children'>) {
  return (
    <button type="button" className="model-pick" {...button}>
      <span className="sr-only">{about}：</span>
      {shown ? <ModelFace choice={shown} entries={entries} /> : <span className="model-words">{words}</span>}
      {gone && <span>· {MISSING_WORDS}</span>}
      <ChevronDown size={12} aria-hidden />
    </button>
  );
}

/**
 * The shared AgentPicker over the button it hangs from. The Provider is not chosen here. The popover sits on the
 * same layer as the dialogs, so that 细选, opened from inside it, comes above it.
 */
function ModelPopover({
  name,
  trigger,
  open,
  onOpen,
  onChoose,
  value,
  ...picker
}: {
  /** What the model is of: 「Coordinator 的模型」. */
  name: string;
  trigger: ReactNode;
  open: boolean;
  onOpen: (open: boolean) => void;
  value: CoordinatorModelChoice | null;
  onChoose: (choice?: CoordinatorModelChoice) => void;
} & Pick<ComponentProps<typeof AgentPicker>, 'directory' | 'agents' | 'follow'>) {
  return (
    <Popover open={open} onOpenChange={onOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        collisionPadding={8}
        aria-label={`选 ${name}`}
        onOpenAutoFocus={(event) => {
          // On itself, as a Sheet does, not on 细选.
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        className="model-pop block max-h-(--radix-popover-content-available-height) w-[min(40rem,calc(100vw-1rem))] overflow-y-auto p-3"
      >
        <AgentPicker
          label={name}
          effortOptional
          providerLocked
          value={value ? { ...value, provider: providerOf(value) } : null}
          onChange={(next) =>
            onChoose(next ? { agent: next.agent, model: next.model, effort: next.effort ?? null } : undefined)
          }
          {...picker}
        />
        <p className="model-foot">
          没看到新出的模型？到<Link to={paths.models()}>模型页面</Link>更新或刷新
        </p>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The model one question on the side is answered by: `usual`, what Workers run on, or another for it alone. Of the
 * Agents the device has, and always the usual one's, so that the full choice says so when that is gone.
 */
export function WorkerModelPicker({
  directory,
  disabled,
  usual,
  value,
  onChoose,
}: {
  directory: AgentDirectory;
  disabled: boolean;
  usual: CoordinatorDetail['meta']['defaults']['default'];
  /** Absent: the usual one. */
  value?: CoordinatorModelChoice;
  onChoose: (choice: CoordinatorModelChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  // A model of Claude chosen for one question keeps the usual one's Provider, or the subscription.
  const provider = providerOf(usual) ?? 'subscription';
  const entries = directory.data?.filter((entry) => entry.agent !== 'claude' || providerOf(entry) === provider);
  const usualModel = usual.model ? { agent: usual.agent, model: usual.model, effort: usual.effort } : undefined;
  const shown = value ?? usualModel;
  const gone = !!shown && missing(shown, entries);
  const agents = (entries ?? [])
    .filter(({ agent, inspection }) => inspection?.installed || agent === shown?.agent)
    .map(({ agent }) => agent);
  return (
    <ModelPopover
      name="回答用的模型"
      trigger={
        <ModelButton
          about="回答用的模型"
          shown={shown}
          words={agentLabel(usual.agent)}
          entries={entries}
          gone={gone}
          data-changed={!!value || undefined}
          data-bad={gone || undefined}
          disabled={disabled}
        />
      }
      open={open && !disabled}
      onOpen={setOpen}
      directory={directory}
      agents={agents}
      value={shown ?? null}
      onChoose={(choice) => choice && onChoose(choice)}
    />
  );
}

/**
 * The Coordinator's model before it starts: what it is, and on a click the shared AgentPicker, whose first
 * card follows the config file. The directory lists the supported agents. The Provider is not chosen here
 * (COORDINATOR_PROVIDER_CHOICE).
 */
export function CoordinatorModelPicker({
  switching,
  directory,
  disabled,
  value,
  file,
  changed,
  onChoose,
}: {
  switching?: boolean;
  directory: AgentDirectory;
  disabled: boolean;
  value?: CoordinatorModelChoice;
  /** The config file's models, once read. */
  file?: ModelRow;
  /** The choice is not what the file says. */
  changed: boolean;
  onChoose: (choice?: CoordinatorModelChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const entries = directory.data;
  const shown = value ?? (file?.kind === 'runs' ? file.choice : undefined);
  const gone =
    !!value &&
    missing(
      value,
      entries?.filter((entry) => providerOf(entry) !== 'api'),
    );
  // Pi is offered where it is installed, and while it is what runs, so that the full choice says so.
  const offered = (entries ?? []).filter(
    ({ agent, canRunCoordinator, inspection }) =>
      canRunCoordinator && (agent !== 'pi' || inspection?.installed || shown?.agent === 'pi'),
  );
  const words = !file ? '按配置文件' : file.kind === 'runs' ? '' : file.text;
  return (
    <ModelPopover
      name="Coordinator 的模型"
      trigger={
        switching ? (
          <button type="button" className="pf-link" disabled={disabled}>
            换个模型
          </button>
        ) : (
          <ModelButton
            about="Coordinator 的模型"
            shown={shown}
            words={words}
            entries={entries}
            gone={gone}
            data-changed={changed || undefined}
            data-bad={gone || (!value && file?.kind === 'none') || undefined}
            disabled={disabled}
          />
        )
      }
      open={open && !disabled}
      onOpen={setOpen}
      directory={directory}
      agents={offered.filter((entry) => providerOf(entry) !== 'api').map(({ agent }) => agent)}
      value={value ?? null}
      follow={
        switching && !changed
          ? undefined
          : {
              label: '跟随配置文件',
              current: file?.kind === 'runs' ? { ...file.choice, provider: providerOf(file.choice) } : null,
            }
      }
      onChoose={(choice) => {
        if (switching) setOpen(false);
        onChoose(choice);
      }}
    />
  );
}
