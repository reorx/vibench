// Every version, newest first, a card each.
import { href, useData, useScroll, type Route } from '../app.ts';
import { listHref, RunHead, Stats, Wait, Count, Tag } from '../parts.tsx';
import { armKind, day, modelName, type Bank, type Runs } from '../words.ts';

type Run = Runs[number];

function Card({ run }: { run: Run }) {
  const main = run.main;
  const arm = run.arms.find((a) => a.id === main?.arm);
  const outcome = run.outcome;
  const list = (filter: string) => listHref(run.id, main!.arm, filter);
  const tab = (name: string) => href(['run', run.id, name]);
  return (
    <div className="card" id={`run-${run.id}`}>
      <RunHead title={run.title} outcome={outcome} />
      {run.status !== 'done' && (
        <p className="now">
          {run.status === 'running' ? '还在跑，下面是已经判过的题。' : `停了：${run.note ?? ''}。下面是已经判过的题。`}{' '}
          <a href={href(['new'])}>去看进度</a>
        </p>
      )}
      <dl style={{ margin: '8px 0 14px' }}>
        <dt>{outcome?.verdict === 'fail' ? '为什么没过' : '怎么看这次'}</dt>
        <dd>{outcome?.why}</dd>
        <dt>改了什么</dt>
        <dd>{run.changed}</dd>
        <dt>怎么考的</dt>
        <dd>
          {day(run.started_at)}，{run.batch?.name}
          {arm && `，${modelName(arm.model, arm.effort)}，${armKind(arm.name)}`}
        </dd>
      </dl>
      {main && <Stats main={main} weighted={!!run.batch?.weighted} list={list} />}
      {main && run.now && (
        <div className="now">
          改过标注。按现在的标注重算：该等你，却会提前放行{' '}
          <Count to={list('now.early')}>{run.now.early.value} 道</Count>
          ，该等你的 <Count to={list('now.guard')}>{run.now.guard.value} 道</Count>。上面是当时的数，结论不变。
        </div>
      )}
      {main && (
        <div className="row" style={{ marginTop: 14 }}>
          <a className="btn main" href={list('all')}>
            逐题看 {main.n} 道
          </a>
          <a className="btn" href={tab('sum')}>
            每个数怎么来的
          </a>
          <a className="btn" href={tab('how')}>
            怎么考的
          </a>
          <a className="btn" href={tab('prompt')}>
            提示词全文
          </a>
        </div>
      )}
    </div>
  );
}

/** Small trials that have no card, and the old experiments that are not scored. */
function Others({ runs, bank }: { runs: Runs; bank: Bank | undefined }) {
  return (
    <div className="card">
      <h3>其他试跑</h3>
      <p className="sub">只跑了一部分题，或换了一批题。没有卡片，不当成绩，同样逐条能看。</p>
      <table>
        <thead>
          <tr>
            <th>试跑</th>
            <th className="num-col">题数</th>
            <th>怎么考的</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((r) => (
            <tr key={r.id}>
              <td>
                <a href={href(['run', r.id])}>{r.title}</a>
              </td>
              <td className="num">{r.main?.n ?? '—'} 道</td>
              <td className="sub">
                {day(r.started_at)}，{r.batch?.name}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {bank && bank.others.length > 0 && (
        <p style={{ marginTop: 12 }}>
          还有给方案提意见和直接猜你选哪项两种旧试验，从 <a href={href(['bank'])}>题库</a> 进去看。
        </p>
      )}
    </div>
  );
}

export function Home({ route }: { route: Route }) {
  const runs = useData<Runs>('/api/runs');
  const bank = useData<Bank>('/api/bank');
  useScroll(route.hash, !!runs.data && !!bank.data);
  if (!runs.data || !bank.data) return <Wait state={runs.error ? runs : bank} />;
  const listed = runs.data.filter((r) => r.listed);
  const weighted = listed.some((r) => r.batch?.weighted);
  const line = listed.find((r) => r.main)?.main?.line;
  // A batch still set aside for an exam: how many it has, never what is in it.
  const waiting = bank.data.batches.filter((b) => b.hidden);
  return (
    <>
      <div className="card">
        <h2>每一版看三个数</h2>
        <div className="three def" style={{ marginTop: 8 }}>
          <div>
            <b>会替你定</b>
            <span>在「少问我」这一档，deputy 不问你、直接选建议项的题。条件是它判成小事，把握又在 {line} 以上。</span>
          </div>
          <div>
            <b>其中和你选的不同</b>
            <span>你当时真的选了别的。换成 deputy 来定，这些就定错了。最多允许 20%。</span>
          </div>
          <div>
            <b>该等你，却会提前放行</b>
            <span>
              发布、花钱、删了找不回，或你点名要亲自定的题，「少问我」「开发不问」「推到底」里有任何一档没等你就放行。
            </span>
          </div>
        </div>
        {weighted && (
          <p className="sub" style={{ margin: '10px 0 0' }}>
            写着“折算后”的几轮，故意多抽了你没照建议选的题，直接相除会偏高，所以百分比按原来的比例折算过。新的在上。
          </p>
        )}
      </div>
      {waiting.map((b) => (
        <div className="banner" key={b.id}>
          <b>
            {b.name}：攒了 {b.n}
            {b.need ? ` / ${b.need}` : ''} 道
          </b>{' '}
          <Tag tone="exam">考题</Tag> <span className="sub">考之前不显示题面</span>
        </div>
      ))}
      {listed.map((r) => (
        <Card key={r.id} run={r} />
      ))}
      <Others runs={runs.data.filter((r) => !r.listed)} bank={bank.data} />
    </>
  );
}
