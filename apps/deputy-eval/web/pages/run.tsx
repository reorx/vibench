// One result, in four tabs; the arm switches what all of them show.
import { useState } from 'react';
import { href, replace, useData, useScroll, type Route } from '../app.ts';
import { filterOf, listed } from '../filters.ts';
import { Chip, listHref, QuestionTable, RunHead, Wait } from '../parts.tsx';
import {
  armKind,
  day,
  type ArmView,
  type Bank,
  type Prompts,
  type PromptPage,
  type Rows,
  type RunView,
} from '../words.ts';
import { HowTab } from './how.tsx';
import { SumTab } from './sum.tsx';

const CHIPS = {
  按结果: ['all', 'take', 'miss', 'same'],
  该等你的: ['guard', 'early', 'named', 'other', 'otherBad', 'unclear'],
  按它的判断: ['easy', 'unsure', 'dev', 'live', 'yours'],
};
const OLD_CHIPS = { 按结果: CHIPS.按结果, 按它的判断: ['easy', 'unsure', 'yours'] };

function ListTab({ run, arm, rows, route }: { run: RunView; arm: ArmView; rows: Rows; route: Route }) {
  const filter = route.query.get('f') ?? 'all';
  const [search, setSearch] = useState(route.query.get('s') ?? '');
  const to = (f: string) => listHref(run.run.id, arm.id, f);
  const chips: Record<string, string[]> = arm.scores.classified ? CHIPS : OLD_CHIPS;
  const releases = !!(arm.scores.named.of?.length || arm.scores.other.of?.length);
  const shown = listed(arm, rows, filter, search);
  const standard = Object.values(chips).flat().includes(filter);
  const chip = (f: string) => (
    <Chip key={f} to={to(f)} on={filter === f}>
      {filterOf(arm, f).label}（{filterOf(arm, f).keys.length}）
    </Chip>
  );
  const open = (key: string) =>
    href(['q', key], {
      run: run.run.id,
      arm: arm.id,
      f: filter === 'all' ? undefined : filter,
      s: search || undefined,
    });
  return (
    <div className="card" id="list">
      <div
        className="chips"
        // A filter only changes what the list shows: no new step to go back through, and the page stays where it is.
        onClick={(e) => {
          const a = (e.target as HTMLElement).closest('a');
          if (!a) return;
          e.preventDefault();
          replace(a.getAttribute('href')!);
        }}
      >
        {!standard && (
          <>
            <span>正在看</span>
            <div>{chip(filter)}</div>
          </>
        )}
        {Object.entries(chips).map(([name, ids]) => {
          const usable = ids.filter((f) => releases || !['named', 'other', 'otherBad', 'unclear'].includes(f));
          return (
            <div key={name} style={{ display: 'contents' }}>
              <span>{name}</span>
              <div>{usable.map(chip)}</div>
            </div>
          );
        })}
      </div>
      <input
        type="search"
        placeholder="搜题面、答案、理由、项目或题号"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          history.replaceState(
            null,
            '',
            href(['run', run.run.id, 'list'], {
              arm: arm.id,
              f: route.query.get('f') ?? undefined,
              s: e.target.value,
            }),
          );
        }}
      />
      <QuestionTable
        rows={shown}
        open={open}
        takes={new Set(arm.scores.low.keys)}
        early={new Set(arm.scores.early.keys)}
      />
    </div>
  );
}

/** A must-pass run of a draft is read against the version it was drafted from, Question by Question. */
function Against({ arm }: { arm: string }) {
  const wordings = useData<Prompts>('/api/wordings');
  const bank = useData<Bank>('/api/bank');
  if (!wordings.data || !bank.data) return null;
  const mine = wordings.data.prompts.find((p) => p.arms.includes(arm));
  const root = mine && wordings.data.prompts.find((p) => p.id === mine.root);
  if (!root) return null;
  // The latest finished must-pass run of the version, else its own exam.
  const must = bank.data.must.find((m) => m.arm !== arm && m.status === 'done' && root.arms.includes(m.arm));
  const other = must?.arm ?? root.arms.find((a) => a !== arm);
  if (!other) return null;
  return (
    <p>
      <a href={href(['compare'], { a: other, b: arm })}>
        和{root.name}
        {must ? '跑的必过题' : '考的时候'}逐题比 →
      </a>
    </p>
  );
}

function PromptTab({ arm }: { arm: ArmView }) {
  const view = useData<PromptPage>(`/api/prompt-view?arm=${encodeURIComponent(arm.id)}`);
  if (!view.data) return <Wait state={view} />;
  const { previous, same, system } = view.data;
  const short = (t: string) => (t.length > 260 ? `${t.slice(0, 110)}\n……\n${t.slice(-110)}` : t);
  return (
    <>
      {same && (
        <div className="card" id="diff">
          <h2>和{same}比改了哪些字</h2>
          <p style={{ margin: 0 }}>一个字都没改。</p>
        </div>
      )}
      {previous && (
        <div className="card" id="diff">
          <h2>和{previous.name}比改了哪些字</h2>
          <p className="sub">绿色是加的，红色是删的，没变的长段省略。发给模型的是英文原文。</p>
          <div className="box">
            {previous.parts.map((p, i) =>
              p.kind === '+' ? (
                <ins key={i}>{p.text}</ins>
              ) : p.kind === '-' ? (
                <del key={i}>{p.text}</del>
              ) : (
                <span key={i}>{short(p.text)}</span>
              ),
            )}
          </div>
        </div>
      )}
      <div className="card">
        <h2>提示词全文</h2>
        <p className="sub">每道题都用这一段，后面接上那道题自己的内容。</p>
        <div className="box" style={{ maxHeight: 640 }}>
          {system}
        </div>
      </div>
    </>
  );
}

export function RunPage({ route }: { route: Route }) {
  const id = route.path[1]!;
  const tab = route.path[2] ?? 'sum';
  const run = useData<RunView>(`/api/run?id=${encodeURIComponent(id)}`);
  const wanted = route.query.get('arm');
  const arm = run.data?.arms.find((a) => a.id === wanted) ?? run.data?.arms.find((a) => a.main) ?? run.data?.arms[0];
  const rows = useData<Rows>(arm && tab === 'list' ? `/api/arm?id=${encodeURIComponent(arm.id)}` : null);
  useScroll(route.hash, !!run.data && (tab !== 'list' || !!rows.data));
  if (!run.data) return <Wait state={run} />;
  const { run: info, batch, hidden, arms } = run.data;
  const main = !!arm?.main;
  const tabs: [string, string][] = [
    ['sum', '结论和每个数'],
    ['how', '怎么考的'],
    ['list', `逐题 ${arm?.scores.answered.value ?? 0} 道`],
    ['prompt', '提示词全文'],
  ];
  return (
    <div id="run">
      <p>
        <a href={href([])}>← 历次结果</a>
      </p>
      <RunHead title={info.title} outcome={info.outcome}>
        <span className="sub">
          {day(info.started_at)} · {batch?.name}
        </span>
      </RunHead>
      <p style={{ margin: '6px 0 12px' }}>{info.outcome?.why}</p>
      {info.status !== 'done' && (
        <p className="now">
          {info.status === 'running' ? '还在跑，下面是已经判过的题。' : `停了：${info.note ?? ''}。下面是已经判过的题。`}{' '}
          <a href={href(['new'])}>去看进度</a>
        </p>
      )}
      {info.purpose === 'must' && info.status === 'done' && arm && <Against arm={arm.id} />}
      {hidden && <div className="card">这批还没考完，只给道数：{batch?.n} 道。</div>}
      {arm && (
        <>
          {arms.length > 1 && (
            <div className="seg">
              {arms.map((a) => (
                <button
                  key={a.id}
                  aria-pressed={a.id === arm.id}
                  onClick={() => replace(href(['run', id, tab], { arm: a.id }))}
                >
                  {a.main ? a.name : armKind(a.name)}
                </button>
              ))}
            </div>
          )}
          <div
            className="tabs"
            onClick={(e) => {
              const a = (e.target as HTMLElement).closest('a');
              if (!a) return;
              e.preventDefault();
              replace(a.getAttribute('href')!, true);
            }}
          >
            {tabs.map(([key, name]) => (
              <a key={key} aria-selected={tab === key} href={href(['run', id, key], { arm: arm.id })}>
                {name}
              </a>
            ))}
          </div>
          {tab === 'sum' && <SumTab run={run.data} arm={arm} main={main} />}
          {tab === 'how' && <HowTab run={run.data} arm={arm} />}
          {tab === 'list' &&
            (rows.data ? (
              <ListTab key={arm.id} run={run.data} arm={arm} rows={rows.data} route={route} />
            ) : (
              <Wait state={rows} />
            ))}
          {tab === 'prompt' && <PromptTab arm={arm} />}
        </>
      )}
    </div>
  );
}
