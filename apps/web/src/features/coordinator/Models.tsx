import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Link } from 'react-router';
import { paths } from '@/app/paths.ts';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { type AgentDirectory, AgentPicker } from '@/features/agents/AgentPicker.tsx';
import { EffortGauge } from '@/features/agents/EffortGauge.tsx';
import { ProviderLogo } from '@/features/agents/ProviderLogo.tsx';
import { modelLabel } from '@/lib/agent-picker.ts';
import type { AgentEntry, CoordinatorModelChoice } from '@/lib/api/types.ts';
import { providerOf } from '@/lib/claude-provider.ts';
import { missing, MISSING_WORDS } from '@/lib/coordinator-models.ts';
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

/**
 * The Coordinator's model before it starts: what it is, and on a click the shared AgentPicker, whose first
 * card follows the config file. The directory lists the supported agents. The Provider is not chosen here
 * (COORDINATOR_PROVIDER_CHOICE). The popover sits on the same layer as the dialogs, so that 细选, opened
 * from inside it, comes above it.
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
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {switching ? (
          <button type="button" className="pf-link" disabled={disabled}>
            换个模型
          </button>
        ) : (
          <button
            type="button"
            className="model-pick"
            data-changed={changed || undefined}
            data-bad={gone || (!value && file?.kind === 'none') || undefined}
            disabled={disabled}
          >
            <span className="sr-only">Coordinator 的模型：</span>
            {shown ? <ModelFace choice={shown} entries={entries} /> : <span className="model-words">{words}</span>}
            {gone && <span>· {MISSING_WORDS}</span>}
            <ChevronDown size={12} aria-hidden />
          </button>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        collisionPadding={8}
        aria-label="选 Coordinator 的模型"
        onOpenAutoFocus={(event) => {
          // On itself, as a Sheet does, not on 细选.
          event.preventDefault();
          (event.currentTarget as HTMLElement).focus();
        }}
        className="model-pop block max-h-(--radix-popover-content-available-height) w-[min(40rem,calc(100vw-1rem))] overflow-y-auto p-3"
      >
        <AgentPicker
          label="Coordinator 的模型"
          directory={directory}
          agents={offered.filter((entry) => providerOf(entry) !== 'api').map(({ agent }) => agent)}
          effortOptional
          providerLocked
          value={value ? { ...value, provider: providerOf(value) } : null}
          follow={
            switching && !changed
              ? undefined
              : {
                  label: '跟随配置文件',
                  current: file?.kind === 'runs' ? { ...file.choice, provider: providerOf(file.choice) } : null,
                }
          }
          onChange={(next) => {
            if (switching) setOpen(false);
            onChoose(next ? { agent: next.agent, model: next.model, effort: next.effort ?? null } : undefined);
          }}
        />
        <p className="model-foot">
          没看到新出的模型？到<Link to={paths.models()}>模型页面</Link>更新或刷新
        </p>
      </PopoverContent>
    </Popover>
  );
}
