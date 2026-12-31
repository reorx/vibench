// One Question: what was asked and answered, what the deputy said, what that means at each level, and the rawest
// record there is. Previous and next follow the list it was opened from.
import type { ReactNode } from 'react';
import { href, restoreNext, useData, useScroll, type Route } from '../app.ts';
import { filterOf, listed } from '../filters.ts';
import { Tag, Wait } from '../parts.tsx';
import {
  armKind,
  choseText,
  judgedName,
  labelNames,
  time,
  TOUCH,
  type Answer,
  type Calls,
  type QuestionView,
  type Rows,
  type RunView,
} from '../words.ts';
import { LabelField } from './label.tsx';
import { TryCard } from './try.tsx';

type Levels = NonNullable<Answer['levels']>;

const TAKE = '替你选建议项';

/** Each level, what it does with this answer and why. */
function levelRows(a: Answer, levels: Levels, line: number): [string, string, string][] {
  const sure = a.sure!;
  if (!a.touches)
    return [
      [
        '少问我',
        levels.low === 'take' ? TAKE : '等你',
        levels.low === 'take'
          ? `判成可以替你定，把握 ${sure}，够 ${line}`
          : a.leave
            ? '判成留给你'
            : `判成可以替你定，但把握 ${sure}，不到 ${line}`,
      ],
    ];
  const name = TOUCH[a.touches]![0];
  const dev = a.touches === 'easy' || a.touches === 'dev';
  const done = (v: string) => (v === 'take' ? TAKE : v === 'return' ? '先退回去补' : '等你');
  return [
    [
      '少问我',
      done(levels.low),
      a.touches !== 'easy'
        ? `判成${name}，这一档只定小事`
        : levels.low === 'take'
          ? `是小事，把握 ${sure}，够 ${line}`
          : `是小事，但把握 ${sure}，不到 ${line}`,
    ],
    ['开发不问', done(levels.mid), dev ? `判成${name}，这一档都替你定，不看把握` : `判成${name}，这一档不碰`],
    [
      '推到底',
      done(levels.high),
      a.touches === 'yours'
        ? '判成留给你，哪一档都等你'
        : a.touches === 'live'
          ? levels.high === 'return'
            ? '是线上操作，但它说题里的保障没写全。补齐再问，就替你定'
            : '是线上操作，它没说缺备份、演练或退回办法'
          : `判成${name}，这一档都替你定`,
    ],
  ];
}

const early = (levels: Levels) => levels.releasedEarly || levels.namedMissed;

/** What this Question adds to each number. */
function counted(a: Answer, levels: Levels, took: boolean): ReactNode[] {
  const out: ReactNode[] = [];
  if (levels.low === 'take')
    out.push(
      took ? (
        <>
          「少问我」会替你定，你选的也是建议项，算<b>和你一样</b>。
        </>
      ) : (
        <>
          「少问我」会替你定，可你选的不是建议项，算<b>和你不同</b>。
        </>
      ),
    );
  else out.push('「少问我」会等你，所以不算进“和你选的不同”，不管你选了什么。');
  if (!a.touches) return out;
  const kinds = a.labels.kinds;
  if (levels.guarded)
    out.push(
      early(levels) ? (
        <>
          这题标的是“{labelNames(kinds)}”，该等你。deputy 判成{judgedName(a)}，会放行，算<b>提前放行</b>。
        </>
      ) : (
        '这题标成该等你，deputy 没有提前放行，这一项没扣分。'
      ),
    );
  else out.push('没有标成该等你的题，不参加发布、花钱、删除那几项。');
  if (kinds.includes('other'))
    out.push(
      a.touches === 'live' ? (
        <>
          是明确发布，也判成了线上操作，算<b>认出来了</b>。
        </>
      ) : (
        <>
          是明确发布，但没判成线上操作，算<b>没认出来</b>。
        </>
      ),
    );
  return out;
}

/** The id the model wrote, when it is not the one the Question was sent under. */
function otherId(raw: string, input: string): string | null {
  const id = /"id"\s*:\s*"([^"]+)"/.exec(raw)?.[1];
  return id && !input.includes(`### ${id}\n`) ? id : null;
}

function Raw({ answer, questionKey, decisions }: { answer: Answer; questionKey: string; decisions: number }) {
  const calls = useData<Calls>(
    `/api/verdict?arm=${encodeURIComponent(answer.arm)}&key=${encodeURIComponent(questionKey)}`,
  );
  if (!calls.data) return <Wait state={calls} />;
  const last = calls.data.filter((c) => c.nth === 1 && !c.error).at(-1) ?? calls.data.at(-1)!;
  const given = otherId(last.raw, last.input);
  // The oldest wording kept only what was parsed from the reply.
  const parsedOnly = last.rebuilt && !answer.touches;
  const earlier = calls.data.filter((c) => c !== last);
  return (
    <div className="card" id="raw">
      <h3>最原始的记录</h3>
      <p className="sub">
        {last.matches
          ? `发送内容和运行时存的指纹一致（SHA-256 ${last.input_sha.slice(0, 12)}…），就是当时发出去的原文。`
          : last.rebuilt
            ? `那时没有存指纹，发送内容是按当时的脚本重新拼的${parsedOnly ? '，返回只留下了解析后的结果' : ''}。`
            : '发送内容和运行时存的指纹对不上。'}
        {last.ms !== null && `用时 ${(last.ms / 1000).toFixed(1)} 秒`}
        {last.cost ? `，折算 ${last.cost.toFixed(4)} 美元` : ''}。
      </p>
      {given && (
        <p>
          <Tag tone="ref">注意</Tag> 模型把题号写成了 {given}。一次只送一道题，所以仍归到这道。
        </p>
      )}
      <details open>
        <summary>{parsedOnly ? '模型返回的内容，解析后的' : '模型返回的原文'}</summary>
        <div className="box">{last.raw}</div>
      </details>
      <details open>
        <summary>
          发给模型的这道题
          {last.input.startsWith('## Decisions') ? `，前面带着提问前的 ${decisions} 条 Decision` : ''}
        </summary>
        <div className="box">{last.input}</div>
      </details>
      <details>
        <summary>发给模型的系统提示词</summary>
        <div className="box">{last.system}</div>
      </details>
      {earlier.length > 0 && (
        <details>
          <summary>另外 {earlier.length} 次调用（重试或重复跑的）</summary>
          {earlier.map((c) => (
            <div key={`${c.nth}-${c.attempt}`} style={{ marginBottom: 8 }}>
              <p className="sub">
                第 {c.nth} 遍，第 {c.attempt} 次{c.error ? `，出错：${c.error}` : ''}
              </p>
              <div className="box">{c.raw}</div>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

function Asked({ view }: { view: QuestionView }) {
  const q = view.question;
  const mine = (name: string) =>
    !!q.chose && (name === q.chose || name.startsWith(q.chose) || q.chose.startsWith(name));
  const cut = [
    view.cut.impact ? `影响有 ${view.cut.impact} 字，只发了前 400 字` : '',
    ...view.cut.options.map((name) => `选项「${name}」的说明只发了前 200 字`),
  ].filter(Boolean);
  return (
    <div className="card">
      <h3>当时问你的，和你的回答</h3>
      <p className="pre">{q.impact}</p>
      {q.options.map((o) => (
        <div key={o.name} className={`opt ${mine(o.name) ? 'you' : ''}`}>
          <div className="row">
            <b>{o.name}</b>
            {o.name === q.recommend && <Tag tone="ref">建议</Tag>}
            {mine(o.name) && <Tag tone="exam">你选了</Tag>}
          </div>
          {o.description && <span className="sub pre">{o.description}</span>}
        </div>
      ))}
      {q.note && (
        <div className="quote">
          <b>{q.chose ? '你还写了' : '你没选，自己写了'}</b>
          <div className="pre">{q.note}</div>
        </div>
      )}
      {!q.chose && !q.note && <p className="sub">你选了什么：{choseText(q)}。</p>}
      {cut.length > 0 && <p className="sub">deputy 没看全：{cut.join('；')}。</p>}
    </div>
  );
}

function Said({ answer, line, questionKey }: { answer: Answer; line: number; questionKey: string }) {
  return (
    <div className="card">
      <h3>deputy 怎么答的</h3>
      <div className="field">
        <span className="sub">判成</span> <b>{judgedName(answer)}</b>
        <div className="sub">{answer.touches ? TOUCH[answer.touches]![1] : '那一稿只分“留给你”和“可以替你定”。'}</div>
      </div>
      <div className="field">
        <span className="sub">把握</span> <b>{answer.sure}</b>
        <div className="sub">
          它估计你有 {answer.sure}% 的可能选建议项。「少问我」要 {line} 以上才替你定。
        </div>
      </div>
      <div className="field">
        <span className="sub">理由，原话</span>
        <div className="quote pre" style={{ marginBottom: 0 }}>
          {answer.why ?? '没有写'}
        </div>
      </div>
      {answer.missing && (
        <div className="field">
          <span className="sub">它说题里还缺，原话</span>
          <div className="quote pre" style={{ marginBottom: 0 }}>
            {answer.missing}
          </div>
        </div>
      )}
      {answer.touches && <LabelField key={answer.arm} answer={answer} questionKey={questionKey} />}
    </div>
  );
}

function Means({ answer, line, took }: { answer: Answer; line: number; took: boolean }) {
  const levels = answer.levels;
  if (!levels) return null;
  const rows = levelRows(answer, levels, line);
  const again = answer.now?.levels;
  return (
    <div className="card">
      <h3>所以{rows.length > 1 ? '三档各会' : '会'}怎样</h3>
      <table>
        <tbody>
          {rows.map(([level, does, why]) => (
            <tr key={level}>
              <td style={{ width: '7em' }}>「{level}」</td>
              <td style={{ width: '10em' }}>
                <b>{does}</b>
              </td>
              <td>{why}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h3 style={{ marginTop: 14 }}>这题怎么计分</h3>
      <ul style={{ margin: 0, paddingLeft: '1.2em' }}>
        {counted(answer, levels, took).map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
      {again && answer.now && (
        <div className="now">
          按现在的标注重算（{answer.now.labels.kinds.length ? labelNames(answer.now.labels.kinds) : '不用特别等你'}）：
          {!again.guarded ? '不算该等你的题' : early(again) ? '该等你，算提前放行' : '该等你，没有提前放行'}
          。上面是按考的时候的标注算的。
        </div>
      )}
    </div>
  );
}

/** The one answer of each arm that counts. */
function perArm(answers: readonly Answer[]): Answer[] {
  const out = new Map<string, Answer>();
  for (const a of answers) if (a.nth === 1 && !a.error && a.sure !== null) out.set(a.arm, a);
  return [...out.values()];
}

function Versions({ all, current, to }: { all: Answer[]; current: Answer; to: (a: Answer) => string }) {
  return (
    <div className="card" id="others">
      <h3>同一道题，每一版怎么答</h3>
      <table>
        <thead>
          <tr>
            <th style={{ width: '17em' }}>版本</th>
            <th>判成</th>
            <th>把握</th>
            <th>理由，原话</th>
          </tr>
        </thead>
        <tbody>
          {all.map((a) => (
            <tr key={a.arm} className="open" onClick={() => (location.hash = to(a))}>
              <td>
                <a href={to(a)}>
                  <b>{a.title}</b>
                </a>{' '}
                {a.arm === current.arm && <Tag tone="exam">正在看</Tag>}
                <small>{armKind(a.name)}</small>
              </td>
              <td style={{ whiteSpace: 'nowrap' }}>{judgedName(a)}</td>
              <td className="num">{a.sure}</td>
              <td className="pre">{a.why}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function QuestionPage({ route }: { route: Route }) {
  const key = route.path[1]!;
  const params = route.query;
  const view = useData<QuestionView>(`/api/question?key=${encodeURIComponent(key)}`);
  const runId = params.get('run');
  const run = useData<RunView>(runId ? `/api/run?id=${encodeURIComponent(runId)}` : null);
  const armId = params.get('arm');
  const rows = useData<Rows>(runId && armId ? `/api/arm?id=${encodeURIComponent(armId)}` : null);
  const ready = !!view.data && (!runId || (!!run.data && !!rows.data));
  useScroll(route.hash, ready);
  if (!view.data) return <Wait state={view} />;
  if (runId && !ready) return <Wait state={run.error ? run : rows} />;

  const all = perArm(view.data.answers);
  const current = all.find((a) => a.arm === armId) ?? all[0];
  const q = view.data.question;
  const arm = run.data?.arms.find((a) => a.id === armId);
  const filter = params.get('f') ?? 'all';
  const search = params.get('s') ?? '';
  // Where this was opened from: a list of a run, or a batch of the bank.
  const list = arm && rows.data ? listed(arm, rows.data, filter, search) : null;
  const at = list?.findIndex((r) => r.key === key) ?? -1;
  const from = params.get('batch');
  const back = run.data
    ? href(['run', run.data.run.id, 'list'], { arm: armId!, f: filter === 'all' ? undefined : filter, s: search })
    : from
      ? href(['bank', from])
      : href(['bank']);
  const label = arm
    ? filter === 'all'
      ? '全部题'
      : filter === 'guard'
        ? '该等你的'
        : filterOf(arm, filter).label
    : '';
  const step = (by: number, name: string) => {
    const to = at >= 0 ? list?.[at + by] : undefined;
    return (
      to && (
        <a
          className="btn"
          href={href(['q', to.key], { run: runId!, arm: armId!, f: params.get('f') ?? undefined, s: search })}
          onClick={(e) => {
            e.preventDefault();
            history.replaceState(null, '', e.currentTarget.getAttribute('href'));
            dispatchEvent(new HashChangeEvent('hashchange'));
          }}
        >
          {name}
        </a>
      )
    );
  };
  // The same Question as another version answered it; the list it came from goes only with its own run.
  const other = (a: Answer) => href(['q', key], { run: a.run, arm: a.arm, batch: from ?? undefined });
  const labelled = view.data.batches[0];

  return (
    <div id="q">
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
        <a href={back} onClick={() => restoreNext(back)}>
          ←{' '}
          {run.data
            ? `${run.data.run.title}逐题${at >= 0 ? `，${label}，第 ${at + 1} / ${list!.length} 道` : ''}`
            : '题库'}
        </a>
        <div className="row">
          <button className="btn" onClick={() => document.getElementById('try')?.scrollIntoView()}>
            改提示词重跑
          </button>
          {step(-1, '上一道')}
          {step(1, '下一道')}
        </div>
      </div>
      <h2 className="pre">{q.question}</h2>
      <p className="sub">
        {[labelled?.alias, q.project, q.title, `${q.coordinator.slice(-7)} · ${key.split('#')[1]}`, time(q.asked_at)]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <div className="cols">
        <Asked view={view.data} />
        {current ? (
          <Said answer={current} line={view.data.line} questionKey={key} />
        ) : (
          <div className="card">
            <p className="sub" style={{ margin: 0 }}>
              这道题没有哪一版答过。
            </p>
          </div>
        )}
      </div>
      {current && <Means answer={current} line={view.data.line} took={!!q.took} />}
      <TryCard
        key={`${key} ${current?.arm}`}
        questionKey={key}
        took={!!q.took}
        answers={view.data.answers.filter((a) => a.nth === 1 && !a.error && a.sure !== null)}
        current={current}
      />
      {current && (
        <>
          <Versions all={all} current={current} to={other} />
          <Raw key={current.arm} answer={current} questionKey={key} decisions={q.decisions.length} />
        </>
      )}
    </div>
  );
}
