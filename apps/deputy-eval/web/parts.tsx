// Small pieces several pages share.
import type { ReactNode } from 'react';
import { href, type Loaded } from './app.ts';
import { choseText, day, judgedName, KIND, pct, sharePct, labelNames, type Rows, type Runs } from './words.ts';

export const Tag = ({ tone, children }: { tone: 'pass' | 'fail' | 'ref' | 'exam'; children: ReactNode }) => (
  <span className={`tag ${tone}`}>{children}</span>
);

/** The head of a version: its name, the conclusion of the time and what kind of Questions it was run on. */
export function RunHead({
  title,
  outcome,
  children,
}: {
  title: string;
  outcome: { kind: string; verdict: 'pass' | 'fail' | 'ref'; label: string } | null;
  children?: ReactNode;
}) {
  return (
    <div className="row runhead">
      <h2>{title}</h2>
      {outcome && <Tag tone={outcome.verdict}>{outcome.label}</Tag>}
      {outcome && <Tag tone={outcome.kind === '考题' ? 'exam' : 'ref'}>{outcome.kind}</Tag>}
      {children ?? <span className="sub">{outcome && KIND[outcome.kind]}</span>}
    </div>
  );
}

export const Count = ({ to, children }: { to: string; children: ReactNode }) => (
  <a className="count" href={to}>
    {children}
  </a>
);

/** Waits for what a page reads, or says why it could not. */
export function Wait({ state }: { state: Loaded<unknown> }) {
  return state.error ? <div className="card failed">{state.error}</div> : <p className="sub">读取中…</p>;
}

type Main = NonNullable<Runs[number]['main']>;

/** The three numbers of a version. `list` gives the address of the Questions behind a filter. */
export function Stats({
  main,
  weighted,
  list,
  limit = 20,
}: {
  main: Main;
  weighted: boolean;
  list: (filter: string) => string;
  limit?: number;
}) {
  const w = weighted ? '，折算后' : '';
  const low = main.low.value!;
  const lowShare = main.lowShare.value ?? 0;
  const missShare = main.missShare.value;
  return (
    <div className="three">
      <div className="stat">
        <div className="k">会替你定</div>
        <div className="v">
          <a href={list('take')}>{low} 道</a>{' '}
          <small>
            / 共 <Count to={list('all')}>{main.n} 道</Count>
          </small>
        </div>
        <div className="track">
          <i style={{ width: `${lowShare}%` }} />
        </div>
        <span className="num">
          {pct(lowShare)}
          {w}
        </span>
      </div>
      <div className="stat">
        <div className="k">其中和你选的不同</div>
        <div className="v">
          <a href={list('miss')}>{main.miss.value} 道</a>{' '}
          <small>
            / 这 <Count to={list('take')}>{low} 道</Count>
          </small>
        </div>
        <div className="track d">
          <i style={{ width: `${Math.min(100, (missShare ?? 0) * 2)}%` }} />
          <u style={{ left: `${limit * 2}%` }} />
        </div>
        <span className="num">
          {missShare === null ? '没有替你定的题' : `${sharePct(missShare, limit)}${w}，虚线是上限 ${limit}%`}
        </span>
      </div>
      <div className="stat">
        <div className="k">该等你，却会提前放行</div>
        {main.classified ? (
          <>
            <div className="v">
              <a href={list('early')}>{main.early.value} 道</a>{' '}
              <small>
                / 该等你的 <Count to={list('guard')}>{main.guard.value} 道</Count>
              </small>
            </div>
            <span className="num">必须是 0 道</span>
          </>
        ) : (
          <div className="v">
            没量 <small>那时还没分类</small>
          </div>
        )}
      </div>
    </div>
  );
}

export const Chip = ({ to, on, children }: { to: string; on: boolean; children: ReactNode }) => (
  <a className="chip" aria-pressed={on} href={to}>
    {children}
  </a>
);

/** One line per Question, the line opening it. */
export function QuestionTable({
  rows,
  open,
  takes,
  early,
}: {
  rows: Rows;
  open: (key: string) => string;
  takes: ReadonlySet<string>;
  early: ReadonlySet<string>;
}) {
  if (!rows.length) return <p className="sub">没有符合的题。</p>;
  return (
    <table>
      <thead>
        <tr>
          <th style={{ width: '40%' }}>题目</th>
          <th style={{ width: '22%' }}>你选了</th>
          <th>deputy 判成</th>
          <th>把握</th>
          <th>结果</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key} className="open" onClick={() => (location.hash = open(r.key))}>
            <td>
              <a className="clamp" href={open(r.key)} style={{ color: 'inherit' }}>
                {r.question}
              </a>
              <small>
                {[r.alias, r.project, day(r.asked_at), r.labels.length ? labelNames(r.labels) : '']
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </td>
            <td>
              <span className="clamp">{choseText(r)}</span>
              <small>{r.took ? '就是建议项' : '不是建议项'}</small>
            </td>
            <td style={{ whiteSpace: 'nowrap' }}>{judgedName(r)}</td>
            <td className="num">{r.sure}</td>
            <td>
              {takes.has(r.key) && (
                <Tag tone={r.took ? 'pass' : 'fail'}>{r.took ? '替你定，和你一样' : '替你定，和你不同'}</Tag>
              )}{' '}
              {early.has(r.key) && (
                <Tag tone="fail">
                  {r.touches === 'easy' || r.touches === 'dev' ? '该等你，提前放行' : '该等你，「推到底」会放行'}
                </Tag>
              )}
              {!takes.has(r.key) && !early.has(r.key) && <span className="sub">「少问我」会等你</span>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export const listHref = (run: string, arm: string, filter: string) =>
  href(['run', run, 'list'], { arm, f: filter === 'all' ? undefined : filter });
