import { ITEM_NAMES } from '../../lib/start-preference.ts';
import { Info } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import type { AgentEntry, CoordinatorPreference } from '@/lib/api/types.ts';
import { quotaAlertRules } from '@/lib/coordinator-quota.ts';
import { agentShortName } from '@/lib/devices.ts';
import { type ModelRow, modelRow, type SourceFault, spareWords } from '@/lib/start-preference.ts';
import { ModelFace } from './Models.tsx';
import './preference.css';

// How a Coordinator's settings look, on the start options (features/deck/StartOptions.tsx) and on the title
// menu of one that runs (PreferenceSection.tsx): the line of the file they come from, the Coordinator's
// group and the Workers', the Guidelines and the Roles. Both wrap them in `.pf`, a size container.

/** An ⓘ and the note it opens, which its caller places: beside a name, the note takes the line under it. */
export function useNote(name: string, children: ReactNode) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return {
    button: (
      <button
        type="button"
        className="pf-info"
        aria-label={name + '的说明'}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <Info size={14} aria-hidden />
      </button>
    ),
    note: open && (
      <div id={id} className="pf-note">
        {children}
      </div>
    ),
  };
}

/** What each ⓘ explains. `children`: what can be done about it from where it is read. */
export function CoordinatorNote({ children }: { children: ReactNode }) {
  return (
    <>
      <p>Coordinator 是协调者。你对它说要做什么，它把事情拆开、派给 Worker，再把结果和要你决定的事带回来。</p>
      <p>
        <b>读项目</b>：可以读时，它会自己看文件、运行命令来核对，但不改代码。每一轮会慢一些，也多用一些额度。
      </p>
      <p>
        <b>{ITEM_NAMES.notify}</b>：接收时，Worker 做到一半遇到要 Coordinator 现在处理的事可以先告诉它，Coordinator
        会马上开始一轮来处理，不用等 Worker 做完。每条通知多用一轮的额度。
      </p>
      <p>
        <b>{ITEM_NAMES.messages}</b>：允许时，Worker
        之间可以直接互相发消息来协调，比如告诉对方自己改了哪些文件。Coordinator 看得到这些消息，但不会因此开始新的一轮。
      </p>
      <p>{children}</p>
    </>
  );
}

export function GuidelinesNote({ children }: { children: ReactNode }) {
  return (
    <>
      <p>Guidelines 是你给 Coordinator 定的规矩，例如什么时候要验证、什么时候先问你。它每次安排工作都会照着做。</p>
      <p>{children}</p>
    </>
  );
}

export function WorkerNote({ children }: { children: ReactNode }) {
  return (
    <>
      <p>Worker 是实际干活的 Agent。Coordinator 按任务派出一个或几个，它们各自在自己的会话里工作。</p>
      <p>
        <b>Roles</b> 是 Worker 的分工，每种都有自己的模型和做法，由 Coordinator 按任务挑选。<b>模型</b>
        用在没有分工，或分工里没写模型的 Worker 上。
      </p>
      <p>{children}</p>
    </>
  );
}

export function ConfigNote({ why, children }: { why: string; children: ReactNode }) {
  return (
    <>
      <p>
        配置文件有两份：全局的 <code>~/.agents/coordinator.yaml</code> 对所有项目生效，项目的{' '}
        <code>.agents/coordinator.yaml</code> 只对那个项目生效。项目里有，就整份用项目的，不和全局的合并。
      </p>
      <p>
        <b>{why}</b>
      </p>
      <p>{children}</p>
    </>
  );
}

/** A line of words and what can be done about it, at its end. */
export function Line({ children, acts }: { children: ReactNode; acts?: ReactNode }) {
  return (
    <div className="pf-head">
      <span>{children}</span>
      {acts && <span className="pf-acts">{acts}</span>}
    </div>
  );
}

/** The path a file is at, with the ⓘ that stays on its line. */
export function FilePath({ path, children }: { path?: string; children: ReactNode }) {
  return (
    <span className="pf-file">
      {path && <code>{path}</code>}
      {children}
    </span>
  );
}

/** What is wrong with the files: red for one that is not used. */
export function Faults({ faults }: { faults: readonly SourceFault[] }) {
  return faults.map((fault) => (
    <p key={fault.text} className={fault.broken ? 'pf-say red' : 'pf-say'}>
      {fault.text} {fault.path && <code>{fault.path}</code>}
    </p>
  ));
}

/** The Coordinator's settings or the Workers', under its name, what it does and an ⓘ. */
export function Group({
  name,
  about,
  note,
  children,
}: {
  name: string;
  about: string;
  note: ReactNode;
  children: ReactNode;
}) {
  const { button, note: opened } = useNote(name, note);
  return (
    <section className="pf-rows" aria-label={name}>
      <div className="pf-group">
        <strong>{name}</strong>
        <span>{about}</span>
        {button}
      </div>
      {opened}
      {children}
    </section>
  );
}
export const COORDINATOR_ABOUT = '和你对话，安排并跟进工作';
const WORKER_ABOUT = '由 Coordinator 派出，各做一件事';

/** `id`: for a control of the row named by it. */
export function Row({ name, id, children }: { name: ReactNode; id?: string; children: ReactNode }) {
  return (
    <div className="pf-row">
      <span id={id}>{name}</span>
      <div>{children}</div>
    </div>
  );
}

/** A setting that opens under its row: its one line while folded, and the button at the end of it. */
function FoldedRow({
  name,
  lead,
  line,
  open,
  onToggle,
  expand = '展开',
}: {
  name: ReactNode;
  /** Before the line, and there open too. */
  lead?: ReactNode;
  line: string;
  open: boolean;
  onToggle: () => void;
  expand?: string;
}) {
  return (
    <div className="pf-row">
      <span>{name}</span>
      <div className="pf-line">
        {lead}
        {!open && <span className="pf-clip">{line}</span>}
        <button type="button" className="pf-link" aria-expanded={open} onClick={onToggle}>
          {open ? '收起' : expand}
        </button>
      </div>
    </div>
  );
}

/** The user's own rules, read as written. `mark`: how they differ from the file's (overrideMark). */
export function Guidelines({ text, note, mark }: { text: string; note: ReactNode; mark?: string }) {
  const about = useNote('Guidelines', note);
  const [open, setOpen] = useState(false);
  const name = <>Guidelines {about.button}</>;
  const own = mark && <span className="pf-own">{mark}</span>;
  return (
    <>
      {text ? (
        <FoldedRow name={name} lead={own} line={text} open={open} onToggle={() => setOpen(!open)} />
      ) : (
        <Row name={name}>
          {own}
          <span className="pf-hint">没有写</span>
        </Row>
      )}
      {about.note}
      {open && text && <p className="pf-text">{text}</p>}
    </>
  );
}

/** The file's rules for quota alerts: what each watches, and opened the words it gives the Coordinator. */
export function QuotaAlertRules({
  rules,
  on,
}: {
  rules: NonNullable<CoordinatorPreference['quotaAlerts']>;
  on: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <FoldedRow
        name="额度提醒"
        lead={!on && <span className="pf-own">已关闭</span>}
        line={quotaAlertRules(rules)}
        open={open}
        onToggle={() => setOpen(!open)}
      />
      {open &&
        rules.map((rule) => (
          <div key={`${rule.agent}/${rule.below}`} className="pf-text">
            <b>{quotaAlertRules([rule])}</b>
            <p>{rule.instructions}</p>
          </div>
        ))}
    </>
  );
}

/**
 * The Workers' model and the Roles, each with its model, what it is for, and what else is worth knowing
 * of it. `mark`: how a setting differs from the file's (overrideMark), nothing to say on the start options,
 * where these are the file's.
 */
export function WorkerGroup({
  preference: { worker, roles },
  deputy,
  entries,
  note,
  mark = () => undefined,
}: {
  preference: Pick<CoordinatorPreference, 'worker' | 'roles'>;
  /** Only the running Coordinator shows the deputy. null means the built-in list. */
  deputy?: CoordinatorPreference['deputy'] | null;
  entries: AgentEntry[] | undefined;
  note: ReactNode;
  mark?: (path: string) => string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const names = roles.map((r) => r.name);
  if (deputy !== undefined) names.push('deputy');
  const base = modelRow(worker.models);
  const own = mark('worker.models');
  return (
    <Group name="Worker" about={WORKER_ABOUT} note={note}>
      <Row name="模型">
        <ReadModel row={base} entries={entries} own={!!own} />
        <Hint words={[own, spareWords(base, entries)]} />
      </Row>
      {names.length ? (
        <FoldedRow
          name="Roles"
          line={names.join('、')}
          open={open}
          onToggle={() => setOpen(!open)}
          expand={`展开 ${names.length} 个`}
        />
      ) : (
        <Row name="Roles">
          <span className="pf-hint">没有设分工</span>
        </Row>
      )}
      {open && (
        <ul className="pf-roles" aria-label="Roles">
          {roles.map((role) => (
            <Role key={role.name} role={role} base={base} entries={entries} mark={mark('roles.' + role.name)} />
          ))}
          {deputy !== undefined && (
            <li>
              <b className="font-mono">deputy</b>
              {deputy ? (
                <ReadModel row={modelRow(deputy.models)} entries={entries} own={!!mark('deputy.models')} />
              ) : (
                <span>内置模型</span>
              )}
              <span>
                Autopilot 开着时替你判断问题和方案。只可更换模型，告诉 Coordinator 就能改。
                <Hint
                  words={[mark('deputy.models'), deputy ? spareWords(modelRow(deputy.models), entries) : undefined]}
                />
              </span>
            </li>
          )}
        </ul>
      )}
    </Group>
  );
}

function Role({
  role: { name, description, models, readOnly },
  base,
  entries,
  mark,
}: {
  role: CoordinatorPreference['roles'][number];
  /** The Workers' model, for a role that writes none. */
  base: ModelRow;
  entries: AgentEntry[] | undefined;
  mark: string | undefined;
}) {
  const row = models.length ? modelRow(models) : base;
  const limited =
    row.kind === 'runs' &&
    [row.choice, ...row.spares].filter(({ agent }) => agent !== 'claude').map(({ agent }) => agentShortName(agent));
  const more = words([
    mark,
    models.length ? spareWords(row, entries) : '没写模型，和上面的 Worker 一样',
    readOnly && limited && limited.length > 0 && `${[...new Set(limited)].join('、')} 的只读只靠说明约束，工具仍可写入`,
  ]);
  return (
    <li>
      <b className="font-mono">{name}</b>
      <ReadModel row={row} entries={entries} own={!!mark} />
      <span>
        {description}
        {more && <small>{more}</small>}
      </span>
    </li>
  );
}

/** A model that is only read here. `own`: not the file's, in blue. */
export function ReadModel({
  row,
  entries,
  own = false,
}: {
  row: ModelRow;
  entries: AgentEntry[] | undefined;
  own?: boolean;
}) {
  return (
    <span className={own ? 'pf-own' : undefined}>
      {row.kind === 'runs' ? (
        <ModelFace choice={row.choice} entries={entries} />
      ) : (
        <span className={row.kind === 'none' ? 'red' : undefined}>{row.text}</span>
      )}
    </span>
  );
}

const words = (said: readonly (string | false | undefined)[]) => said.filter(Boolean).join('。');

/** What there is to say beside a setting, in sentences; nothing when there is none. */
export function Hint({ words: said }: { words: readonly (string | false | undefined)[] }) {
  const text = words(said);
  return text ? <span className="pf-hint">{text}</span> : null;
}
