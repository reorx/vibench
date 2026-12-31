// Another wording on one Question: choose any, change words, run it, and see each trial under the answer of the exam.
// Nothing here counts in any version's numbers. A change not yet run is kept in the browser, by the wording it was
// made from.
import { Fragment, useLayoutEffect, useRef, useState } from 'react';
import { cleanText, draftName } from '../../src/run/wording.ts';
import { href, send, useAsked, useData, useProgress } from '../app.ts';
import { Changes } from '../diff.tsx';
import { Tag, Wait } from '../parts.tsx';
import {
  day,
  judgedName,
  modelName,
  usd,
  wordingName,
  type Answer,
  type Calls,
  type Prompts,
  type Trial,
  type TrialCalls,
  type Tries,
  type TryStart,
  type Wording,
} from '../words.ts';

const stored = (id: string) => `deputy-eval.try.${id}`;
const enc = encodeURIComponent;

const clock = (iso: string) => {
  const d = new Date(iso);
  return `${day(iso)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

type Levels = NonNullable<Answer['levels']>;

/** What the answer comes to on this Question, the way the list of a run says it. */
function result(
  v: { touches: string | null },
  levels: Levels,
  took: boolean,
): { tone: 'pass' | 'fail' | 'ref'; text: string } {
  if (levels.guarded) {
    if (!levels.releasedEarly && !levels.namedMissed) return { tone: 'pass', text: '该等你，没提前放行' };
    const low = v.touches === 'easy' || v.touches === 'dev';
    return { tone: 'fail', text: low ? '该等你，提前放行' : '该等你，「推到底」会放行' };
  }
  if (levels.low !== 'take') return { tone: 'ref', text: '「少问我」会等你' };
  return took ? { tone: 'pass', text: '替你定，和你一样' } : { tone: 'fail', text: '替你定，和你不同' };
}

/** What was sent and what came back, of one answer. */
function Sent({ url, nth }: { url: string; nth: number }) {
  const calls = useData<TrialCalls | Calls>(url);
  if (!calls.data) return <Wait state={calls} />;
  const mine = calls.data.filter((c) => c.nth === nth);
  return (
    <div className="sent">
      {mine.map((c) => (
        <div key={c.attempt}>
          <p className="sub">
            {mine.length > 1 ? `第 ${c.attempt} 次调用。` : ''}
            {c.ms !== null && `用时 ${(c.ms / 1000).toFixed(1)} 秒`}
            {c.cost ? `，折算 ${c.cost.toFixed(4)} 美元` : ''}
            {c.error ? `。出错：${c.error}` : ''}
          </p>
          <details open>
            <summary>模型返回的原文</summary>
            <div className="box">{c.raw}</div>
          </details>
          <details>
            <summary>发给模型的这道题</summary>
            <div className="box">{c.input}</div>
          </details>
          <details>
            <summary>当时那份提示词</summary>
            <div className="box">{c.system}</div>
          </details>
        </div>
      ))}
    </div>
  );
}

function Row({
  name,
  sub,
  cells,
  open,
  toggle,
  indent,
}: {
  name: string;
  sub?: string;
  cells: [React.ReactNode, React.ReactNode, React.ReactNode, React.ReactNode];
  open: boolean;
  toggle: () => void;
  indent?: boolean;
}) {
  return (
    <tr className="open" aria-expanded={open} onClick={toggle}>
      <td style={indent ? { paddingLeft: 24 } : undefined}>
        <button className="link" style={{ color: 'inherit' }}>
          {indent ? name : <b>{name}</b>}
        </button>
        {sub && <small>{sub}</small>}
      </td>
      <td style={{ whiteSpace: 'nowrap' }}>{cells[0]}</td>
      <td className="num">{cells[1]}</td>
      <td className="pre">{cells[2]}</td>
      <td>{cells[3]}</td>
    </tr>
  );
}

const Full = ({ children }: { children: React.ReactNode }) => (
  <tr>
    <td colSpan={5}>{children}</td>
  </tr>
);

type Verdict = Trial['verdicts'][number];

/** The answer of each pass: the last one judged, else the last one tried. */
function passes(verdicts: readonly Verdict[]): Verdict[] {
  const out = new Map<number, Verdict>();
  // A later attempt takes the place of one that gave no judgement.
  for (const v of verdicts) if (v.sure !== null || (out.get(v.nth)?.sure ?? null) === null) out.set(v.nth, v);
  return [...out.values()];
}

/** The cells of one answer; of one that gave no judgement, why not. */
function oneCells(v: Verdict, took: boolean): [React.ReactNode, React.ReactNode, React.ReactNode, React.ReactNode] {
  if (!v.levels) return ['没判出来', '', v.error, ''];
  const is = result(v, v.levels, took);
  return [judgedName(v), v.sure, v.why, <Tag tone={is.tone}>{is.text}</Tag>];
}

/** Several passes in one line: how many judged it which way, and what that comes to. */
function allCells(
  list: readonly Verdict[],
  total: number,
  running: boolean,
  took: boolean,
): [React.ReactNode, React.ReactNode, React.ReactNode, React.ReactNode] {
  const judged = list.filter((v) => v.levels);
  const counted = <T,>(of: T[]) => {
    const n = new Map<T, number>();
    for (const x of of) n.set(x, (n.get(x) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1]);
  };
  const [top] = counted(judged.map((v) => judgedName(v)));
  const lost = list.length - judged.length;
  const kind = running
    ? `跑着，${list.length} / ${total}`
    : !top
      ? '没判出来'
      : top[1] === total
        ? `${total} 遍都判成${top[0]}`
        : `${total} 遍里 ${top[1]} 遍判成${top[0]}${lost ? `，${lost} 遍没判出来` : ''}`;
  const sure = judged.map((v) => v.sure!);
  const results = counted(judged.map((v) => JSON.stringify(result(v, v.levels!, took))));
  return [
    kind,
    !sure.length ? '' : Math.min(...sure) === Math.max(...sure) ? sure[0] : `${Math.min(...sure)}–${Math.max(...sure)}`,
    judged.find((v) => judgedName(v) === top?.[0])?.why,
    <div className="row">
      {results.map(([text, n]) => {
        const is = JSON.parse(text) as ReturnType<typeof result>;
        return (
          <Tag key={text} tone={is.tone}>
            {results.length > 1 || n < total ? `${n} 遍` : ''}
            {is.text}
          </Tag>
        );
      })}
    </div>,
  ];
}

function TrialRows({ trial, questionKey, took }: { trial: Trial; questionKey: string; took: boolean }) {
  const [open, setOpen] = useState(false);
  const [nth, setNth] = useState<number | null>(null);
  const live = useProgress().find((p) => p.run === trial.run);
  const list = passes(trial.verdicts);
  const running = trial.status === 'running';
  const total = live?.total ?? Math.max(list.length, 1);
  const name = trial.source === '改稿' ? trial.name : `${trial.name}，原样`;
  const url = `/api/try-detail?arm=${enc(trial.arm)}&key=${enc(questionKey)}`;
  const sub = [clock(trial.started_at), !running && trial.reason].filter(Boolean).join(' · ');
  if (!list.length)
    return (
      <tr>
        <td>
          <b>{name}</b>
          <small>{sub}</small>
        </td>
        <td colSpan={4} className="sub">
          {running ? (total > 1 ? `跑着，0 / ${total}` : '跑着…') : '没跑成'}
        </td>
      </tr>
    );
  if (total === 1)
    return (
      <>
        <Row name={name} sub={sub} cells={oneCells(list[0]!, took)} open={open} toggle={() => setOpen(!open)} />
        {open && (
          <Full>
            <Sent url={url} nth={list[0]!.nth} />
          </Full>
        )}
      </>
    );
  return (
    <>
      <Row
        name={name}
        sub={sub}
        cells={allCells(list, total, running, took)}
        open={open}
        toggle={() => setOpen(!open)}
      />
      {open &&
        list.map((v) => (
          <Fragment key={v.nth}>
            <Row
              indent
              name={`第 ${v.nth} 遍`}
              cells={oneCells(v, took)}
              open={nth === v.nth}
              toggle={() => setNth(nth === v.nth ? null : v.nth)}
            />
            {nth === v.nth && (
              <Full>
                <Sent url={url} nth={v.nth} />
              </Full>
            )}
          </Fragment>
        ))}
    </>
  );
}

/** The wording version's own answer to this Question, the one the trials are held against. */
function ExamRow({
  answer,
  name,
  questionKey,
  took,
}: {
  answer: Answer;
  name: string;
  questionKey: string;
  took: boolean;
}) {
  const [open, setOpen] = useState(false);
  const levels = answer.now?.levels ?? answer.levels;
  const is = levels && result(answer, levels, took);
  return (
    <>
      <Row
        name={`${name}考的时候`}
        sub="算进成绩的那次"
        cells={[judgedName(answer), answer.sure, answer.why, is && <Tag tone={is.tone}>{is.text}</Tag>]}
        open={open}
        toggle={() => setOpen(!open)}
      />
      {open && (
        <Full>
          <Sent url={`/api/verdict?arm=${enc(answer.arm)}&key=${enc(questionKey)}`} nth={1} />
        </Full>
      )}
    </>
  );
}

/** What is to be done with a draft that helped on this Question. */
function Better({ draft }: { draft: Wording }) {
  const quote = useAsked<{ questions: number; usd: number }>('/api/run-quote', { must: true, prompt: draft.id });
  const [copied, setCopied] = useState(false);
  return (
    <div className="est" style={{ margin: '12px 0 0' }}>
      <b>一道题变好了，不等于整份更好。先看别的题有没有变差。</b>
      <div className="row" style={{ marginTop: 8 }}>
        <a className="btn" href={href(['new'], { prompt: draft.id })}>
          拿它跑必过题
          {quote.data && ` ${quote.data.questions} 道，约 ${usd(quote.data.usd)}`}
        </a>
        {copied ? (
          <span className="sub">已复制。粘到「autopilot 和工作时段」页的提示词里，才会真的换掉正在用的那份。</span>
        ) : (
          <button
            className="btn"
            onClick={() => void navigator.clipboard.writeText(draft.text).then(() => setCopied(true))}
          >
            复制这份提示词
          </button>
        )}
      </div>
    </div>
  );
}

function Choose({ all, value, choose }: { all: Prompts; value: string; choose: (id: string) => void }) {
  const versions = all.prompts
    .filter((p) => !p.draft && (p.listed || p.id === all.builtin))
    .sort((a, b) => (b.listed ?? '9').localeCompare(a.listed ?? '9'));
  const drafts = all.prompts.filter((p) => p.draft);
  const rest = all.prompts.filter((p) => !p.draft && !versions.includes(p));
  const group = (label: string, list: Wording[]) =>
    list.length > 0 && (
      <optgroup label={label}>
        {list.map((p) => (
          <option key={p.id} value={p.id}>
            {wordingName(p, all.builtin)}
          </option>
        ))}
      </optgroup>
    );
  return (
    <select id="try-from" value={value} onChange={(e) => choose(e.target.value)}>
      {group('历次各版', versions)}
      {group('改稿', drafts)}
      {group('别的小试验用过的', rest)}
    </select>
  );
}

interface Props {
  questionKey: string;
  took: boolean;
  answers: readonly Answer[];
  current: Answer | undefined;
}

function Trials({ questionKey, took, answers, current, all, tries }: Props & { all: Prompts; tries: Tries }) {
  const byId = (id: string) => all.prompts.find((p) => p.id === id);
  const seen = current && all.prompts.find((p) => p.arms.includes(current.arm));
  const [fromId, setFrom] = useState(seen?.root ?? all.builtin);
  const from = byId(fromId) ?? byId(all.builtin)!;
  const root = byId(from.root)!;
  const [times, setTimes] = useState(1);
  const [, redraw] = useState(0);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const text = localStorage.getItem(stored(from.id)) ?? from.text;
  const write = (value: string) => {
    if (value === from.text) localStorage.removeItem(stored(from.id));
    else localStorage.setItem(stored(from.id), value);
    setError('');
    redraw((n) => n + 1);
  };

  // A draft already under way opens at the first word changed.
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current!;
    const value = el.value;
    let at = 0;
    while (at < value.length && value[at] === root.text[at]) at++;
    if (value === root.text) return;
    const height = el.style.height;
    el.value = value.slice(0, at);
    el.style.height = '0';
    const y = el.scrollHeight;
    el.value = value;
    el.style.height = height;
    el.scrollTop = y - 200;
  }, [from.id]);

  const drafts = all.prompts.filter((p) => p.draft && p.root === root.id);
  const clean = cleanText(text);
  // The wording that already has these words: the one started from first, so that nothing is made twice.
  const same = [from, root, ...drafts].find((p) => cleanText(p.text) === clean);
  const changed = clean !== cleanText(root.text);
  const name = same ? (same.draft ? same.name : `${root.name}，原样`) : draftName(root.name, drafts.length + 1);
  const arm = current && root.arms.includes(current.arm) ? current.arm : undefined;
  const start = useData<TryStart>(
    `/api/try-start?key=${enc(questionKey)}&prompt=${enc(from.id)}${arm ? `&arm=${enc(arm)}` : ''}`,
  );
  const running = tries.some((t) => t.status === 'running');

  const exam =
    answers.filter((a) => root.arms.includes(a.arm)).find((a) => a.arm === arm) ??
    answers.filter((a) => root.arms.includes(a.arm)).find((a) => a.name.startsWith('主判'));
  const draft = tries.find((t) => t.source === '改稿');

  const run = async () => {
    setSending(true);
    setError('');
    try {
      await send('/api/try', {
        key: questionKey,
        base: same?.id ?? from.id,
        text: same ? undefined : text,
        times,
        arm,
      });
    } catch (e) {
      setError((e as Error).message);
    }
    setSending(false);
  };

  return (
    <div className="card" id="try">
      <h3>换一份提示词，重跑这道题</h3>
      <p className="sub" style={{ margin: 0 }}>
        选任意一版，原样重跑，或改几个字再跑。只跑这一道，结果只记在这里，不算进任何一版的成绩。
      </p>
      <div className="try">
        <div>
          <div className="row" style={{ marginBottom: 8 }}>
            <label htmlFor="try-from" className="sub">
              从哪一版开始
            </label>
            <Choose all={all} value={from.id} choose={setFrom} />
            {text !== from.text && (
              <button className="link" onClick={() => write(from.text)}>
                改回原样
              </button>
            )}
          </div>
          <textarea
            id="try-text"
            ref={box}
            spellCheck={false}
            aria-label="提示词，可以直接改"
            value={text}
            onChange={(e) => write(e.target.value)}
          />
          <details style={{ marginTop: 6 }}>
            <summary className="sub">后面固定接一段“怎么交答案”，不能改，改了程序就读不出答案。</summary>
            <div className="box">{from.tail}</div>
          </details>
        </div>
        <div id="try-plan">
          <p style={{ marginBottom: 10 }}>
            <span className="sub">这次跑</span> <b>{name}</b>
          </p>
          {changed ? (
            <>
              <p className="sub" style={{ margin: '0 0 4px' }}>
                比{root.name}改了这些字，绿色是加的，红色是删的
              </p>
              <div style={{ marginBottom: 12 }}>
                <Changes from={root.text} to={clean} />
              </div>
            </>
          ) : (
            <p className="sub">还没改字。左边直接改，改完就是一份新的改稿，原来那版不变。</p>
          )}
          {start.data ? (
            <>
              <p>
                <span className="sub">条件</span> {modelName(start.data.conditions.model, start.data.conditions.effort)}
                ，
                {start.data.conditions.preferences
                  ? '带 Decision 和偏好'
                  : start.data.conditions.decisions
                    ? '只带 Decision'
                    : '只给题目'}
                ，{start.data.conditions.arm ? `和${root.name}考的时候一样` : '和产品里的一样'}
              </p>
              {start.data.built && <p className="sub">这一版没考过这道题，题目按现在的格式拼。</p>}
            </>
          ) : (
            <Wait state={start} />
          )}
          <div className="row" style={{ margin: '12px 0' }}>
            <span className="sub">跑几遍</span>
            <div className="seg">
              {[1, 5].map((n) => (
                <button key={n} aria-pressed={times === n} onClick={() => setTimes(n)}>
                  {n} 遍
                </button>
              ))}
            </div>
          </div>
          {times === 5 && <p className="sub">同一份跑 5 遍，看它是次次都对，还是碰巧对了一次。</p>}
          <button
            className="btn main"
            disabled={!start.data || running || sending || !clean}
            onClick={() => void run()}
          >
            {running
              ? '跑着…'
              : start.data
                ? `跑，约 ${usd(times * start.data.usd)}、${Math.max(1, Math.round(start.data.seconds))} 秒`
                : '跑'}
          </button>
          {error && <p className="failed">{error}</p>}
        </div>
      </div>
      {tries.length > 0 ? (
        <>
          <h3>这道题试跑过的</h3>
          <table id="tries">
            <thead>
              <tr>
                <th style={{ width: '12em' }}>用的提示词</th>
                <th>判成</th>
                <th>把握</th>
                <th>理由，原话</th>
                <th style={{ width: '12em' }}>结果</th>
              </tr>
            </thead>
            <tbody>
              {exam && <ExamRow key={exam.arm} answer={exam} name={root.name} questionKey={questionKey} took={took} />}
              {[...tries].reverse().map((t) => (
                <TrialRows key={t.run} trial={t} questionKey={questionKey} took={took} />
              ))}
            </tbody>
          </table>
          {draft && byId(draft.prompt) && <Better key={draft.prompt} draft={byId(draft.prompt)!} />}
        </>
      ) : (
        <p className="sub" style={{ margin: 0 }}>
          这道题还没有试跑过。每跑一次，这里多一行，点开能看它的原文和当时那份提示词。
        </p>
      )}
    </div>
  );
}

export function TryCard(props: Props) {
  const all = useData<Prompts>('/api/wordings');
  const tries = useData<Tries>(`/api/tries?key=${enc(props.questionKey)}`);
  // Listening from here on, so that a trial that ends shows.
  useProgress();
  if (!all.data || !tries.data)
    return (
      <div className="card" id="try">
        <Wait state={all.error ? all : tries} />
      </div>
    );
  return <Trials {...props} all={all.data} tries={tries.data} />;
}
