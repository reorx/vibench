// Running a wording over a whole set of Questions: choose, see what it will take, start; then how far it is, stopping
// and taking it up again. One batch runs at a time.
import { useState } from 'react';
import { href, send, useAsked, useData, useProgress, useScroll, type Route } from '../app.ts';
import { Tag, Wait } from '../parts.tsx';
import {
  day,
  modelName,
  usd,
  wordingName,
  type Bank,
  type Prompts,
  type Quote,
  type Runs,
  type RunProgress,
} from '../words.ts';

const OPUS = 'claude-opus-5-6';
const NEON = 'gemini-4-neon-high';
const PASTE = 'paste';
const MUST = 'must';

const judged = (p: RunProgress) => p.done + p.unjudged;

/** How far a run is, and what it has taken. */
function Meter({ run }: { run: RunProgress }) {
  return (
    <>
      <progress max={run.total} value={judged(run)} />
      <p className="sub" style={{ margin: 0 }}>
        判了 {judged(run)} / {run.total} 道
        {run.walk && `，走查题 ${run.walk.done + run.walk.unjudged} / ${run.walk.total} 次`}，花了 {usd(run.usd)}，出错{' '}
        {run.errors} 次{run.unjudged > 0 && `，${run.unjudged} 道没判出来`}
      </p>
    </>
  );
}

/** The batches run from here or from a command: the one under way on top, a stopped one can go on. */
function Ran({ runs, progress }: { runs: Runs; progress: readonly RunProgress[] }) {
  const [error, setError] = useState('');
  const act = (url: string, run: string) => {
    setError('');
    send(url, { run }).catch((e: Error) => setError(e.message));
  };
  const own = runs.filter((r) => ['practice', 'must'].includes(r.purpose) && ['页面', '命令'].includes(r.origin));
  if (!own.length) return null;
  return (
    <div className="card" id="ran">
      <h3>整批跑过的</h3>
      {error && <p className="failed">{error}</p>}
      <table>
        <tbody>
          {own.map((r) => {
            const live = progress.find((p) => p.run === r.id);
            const running = r.status === 'running';
            return (
              <tr key={r.id}>
                <td>
                  <a href={href(['run', r.id])}>{r.title}</a>
                  <small>
                    {day(r.started_at)} · {r.changed}
                  </small>
                </td>
                <td style={{ width: '46%' }}>
                  {running ? (
                    live ? (
                      <Meter run={live} />
                    ) : (
                      <span className="sub">另一个服务在跑</span>
                    )
                  ) : r.status === 'stopped' ? (
                    <>
                      <Tag tone="fail">停了</Tag> <span className="sub">{r.note}</span>
                    </>
                  ) : (
                    <span className="sub">跑完了</span>
                  )}
                </td>
                <td style={{ width: '7em', whiteSpace: 'nowrap' }}>
                  {running && live && (
                    <button className="btn" disabled={!!live.reason} onClick={() => act('/api/run-stop', r.id)}>
                      {live.reason ? '在停' : '停'}
                    </button>
                  )}
                  {r.status === 'stopped' && (
                    <button className="btn" onClick={() => act('/api/run-resume', r.id)}>
                      接着跑
                    </button>
                  )}
                  {r.status === 'done' && <a href={href(['run', r.id])}>看结果</a>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Estimate({ quote, error }: { quote: Quote | undefined; error: string | undefined }) {
  if (error) return <div className="est failed">{error}</div>;
  if (!quote) return <div className="est sub">在算要花多少…</div>;
  return (
    <div className="est" id="est">
      <b>
        {quote.questions} 道，预计 {usd(quote.usd)}
      </b>
      <br />
      <span className="sub">
        按 API 价折算，实际用订阅额度。同时问 {quote.model === NEON ? 4 : 6} 道，约{' '}
        {Math.max(1, Math.ceil(quote.minutes))} 分钟。中途断了，从没答的题接着跑。
        {quote.reused > 0 && `${quote.reused} 道以前问过一字不差的，沿用那时的回答，不花钱。`}
        {quote.built > 0 && `${quote.built} 道这一版没考过，题目按现在的格式拼。`}
        {quote.walk > 0 && `另外带走查题 ${quote.walk} 次，已算在钱里。`}
        代理：{quote.proxy}。
      </span>
    </div>
  );
}

function Form({
  prompts,
  bank,
  busy,
  first,
}: {
  prompts: Prompts;
  bank: Bank;
  busy: string | null;
  first: string | null;
}) {
  const [picked, setChoice] = useState(first);
  // The built-in wording gets its ID with its first run: a choice that is not there falls back to it.
  const choice = picked && (picked === PASTE || prompts.prompts.some((p) => p.id === picked)) ? picked : prompts.builtin;
  const [pasted, setPasted] = useState('');
  const [what, setWhat] = useState(MUST);
  const [model, setModel] = useState(OPUS);
  const [again, setAgain] = useState(false);
  const [changed, setChanged] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  const builtin = prompts.prompts.find((p) => p.id === prompts.builtin)!;
  const drafts = prompts.prompts.filter((p) => p.draft).reverse();
  const paste = choice === PASTE;
  const order = {
    ...(what === MUST ? { must: true } : { batch: what }),
    prompt: paste ? prompts.builtin : choice,
    text: paste ? pasted : undefined,
    model,
    again: again || undefined,
  };
  const ready = !paste || !!pasted.trim();
  const quote = useAsked<Quote>('/api/run-quote', ready ? order : null);
  const must = useAsked<Quote>('/api/run-quote', { must: true, prompt: prompts.builtin });
  const batches = bank.batches.filter((b) => !b.hidden && !b.id.startsWith('must-'));
  const waiting = bank.batches.filter((b) => b.hidden);

  const start = async () => {
    setSending(true);
    setError('');
    try {
      await send('/api/run-batch', { ...order, changed, confirm: confirm || undefined });
      setChanged('');
      setConfirm(false);
      scrollTo(0, 0);
    } catch (e) {
      setError((e as Error).message);
    }
    setSending(false);
  };

  const pick = (name: string, value: string, now: string, choose: (v: string) => void, label: React.ReactNode) => (
    <label className="pick" key={value}>
      <input type="radio" name={name} checked={now === value} onChange={() => choose(value)} />
      {label}
    </label>
  );

  return (
    <div className="card" id="start" style={{ maxWidth: 660 }}>
      <h2>跑一次</h2>
      <p className="sub">点「开始」以前不花钱</p>
      <fieldset>
        <legend>提示词</legend>
        {pick('p', builtin.id, choice, setChoice, wordingName(builtin, prompts.builtin))}
        {drafts.map((p) => pick('p', p.id, choice, setChoice, p.tried ? `${p.name} · 在单道题上试过` : p.name))}
        {choice !== builtin.id &&
          choice !== PASTE &&
          !drafts.some((p) => p.id === choice) &&
          pick('p', choice, choice, setChoice, prompts.prompts.find((p) => p.id === choice)!.name)}
        {pick('p', PASTE, choice, setChoice, '贴一份新的')}
        {paste && (
          <textarea
            aria-label="贴上提示词"
            placeholder="贴上可改的那段。{{rate}} 和 {{preferences}} 照产品里的写法。"
            rows={10}
            spellCheck={false}
            value={pasted}
            onChange={(e) => setPasted(e.target.value)}
          />
        )}
      </fieldset>
      <fieldset>
        <legend>题</legend>
        {pick('q', MUST, what, setWhat, `必过题${must.data ? ` ${must.data.questions} 道` : ''} · 改了词先跑这个`)}
        {batches.map((b) =>
          pick('q', b.id, what, setWhat, `练习题 · ${b.name}${b.name.includes(' 道') ? '' : ` ${b.n} 道`}`),
        )}
        {waiting.map((b) => (
          <label className="pick" key={b.id}>
            <input type="radio" name="q" disabled />
            考题 · 攒了 {b.n}
            {b.need ? ` / ${b.need}` : ''} 道，还不能考
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>模型</legend>
        {pick('m', OPUS, model, setModel, `${modelName(OPUS, 'high')}，和产品里的 deputy 一样`)}
        {pick('m', NEON, model, setModel, 'neon，换个模型比比看')}
      </fieldset>
      <fieldset>
        <label className="row">
          <input type="checkbox" checked={again} onChange={(e) => setAgain(e.target.checked)} />
          <span>重新真跑：以前问过一字不差的题也再问一次（量同一份提示词的波动时用）</span>
        </label>
      </fieldset>
      <fieldset>
        <legend>这次改了什么</legend>
        <input
          type="text"
          aria-label="这次改了什么"
          placeholder="一句话，记在这次结果上"
          value={changed}
          onChange={(e) => setChanged(e.target.value)}
        />
      </fieldset>
      {ready && <Estimate quote={quote.data} error={quote.error} />}
      {quote.data?.needsConfirm && (
        <label className="row" style={{ marginBottom: 10 }}>
          <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
          <span>超过 15 美元，我确认要跑</span>
        </label>
      )}
      <button
        className="btn main"
        disabled={
          !!busy || sending || !ready || !quote.data || !changed.trim() || (quote.data.needsConfirm && !confirm)
        }
        onClick={() => void start()}
      >
        开始
      </button>
      {busy && <p className="sub">同时只跑一批，正在跑：{busy}。</p>}
      {!busy && !changed.trim() && <p className="sub">写一句改了什么，才能开始。</p>}
      {error && <p className="failed">{error}</p>}
    </div>
  );
}

export function NewRunPage({ route }: { route: Route }) {
  const prompts = useData<Prompts>('/api/wordings');
  const bank = useData<Bank>('/api/bank');
  const runs = useData<Runs>('/api/runs');
  const progress = useProgress();
  useScroll(route.hash, !!prompts.data && !!bank.data && !!runs.data);
  if (!prompts.data || !bank.data || !runs.data)
    return <Wait state={prompts.error ? prompts : bank.error ? bank : runs} />;
  const busy = progress.find((p) => p.purpose !== 'try' && p.status === 'running');
  const first = route.query.get('prompt');
  return (
    <>
      <Ran runs={runs.data} progress={progress} />
      <Form key={first ?? ''} prompts={prompts.data} bank={bank.data} busy={busy?.title ?? null} first={first} />
    </>
  );
}
