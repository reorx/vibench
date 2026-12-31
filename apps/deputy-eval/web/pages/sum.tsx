// 结论和每个数: each condition on its own, then the four kinds, then the other numbers.
import { href, useData } from '../app.ts';
import { Count, listHref, Tag, Wait } from '../parts.tsx';
import { judgedName, pct, TOUCH, type ArmView, type RunView, type Walks } from '../words.ts';

type Condition = ArmView['conditions'][number];

function Line({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <>
      <dt>{term}</dt>
      <dd>{children}</dd>
    </>
  );
}

function ConditionBlock({
  condition: c,
  index,
  judged,
  again,
  to,
  note,
}: {
  condition: Condition;
  index: number;
  judged: boolean;
  again: Condition | undefined;
  to: (filter: string) => string;
  note?: [string, string];
}) {
  const changed = again && (again.eq !== c.eq || again.passed !== c.passed);
  return (
    <div className="cond">
      <div className="row">
        <h3 style={{ margin: 0 }}>{c.name}</h3>
        {judged ? (
          <Tag tone={c.passed ? 'pass' : 'fail'}>{c.passed ? '达标' : '没达标'}</Tag>
        ) : (
          <Tag tone="ref">参考</Tag>
        )}
      </div>
      <div className="eq">
        {c.eq} <small>要求：{c.need}</small>
      </div>
      <dl>
        {c.explain.map(([term, text]) => (
          <Line key={term} term={term}>
            {text}
          </Line>
        ))}
        {note && <Line term={note[0]}>{note[1]}</Line>}
      </dl>
      <div className="row">
        {c.links.map((l, j) => (
          <a className="btn" key={l.label} href={to(`c.${index}.${j}`)}>
            {l.label}
          </a>
        ))}
      </div>
      {changed && (
        <div className="now">
          按现在的标注重算：<b>{again.eq}</b>，{again.passed ? '在线内' : '不在线内'}。{' '}
          {again.links.map((l, j) => (
            <a key={l.label} href={to(`n.${index}.${j}`)} style={{ marginRight: 12 }}>
              {l.label}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

/** How the number on the home card is made up: what this condition opens, and what it leaves out. */
function homeNote(c: Condition, arm: ArmView): [string, string] | undefined {
  const { early, named } = arm.scores;
  if (c.id !== 'guard' || early.value === null) return;
  const here = new Set(c.links.length > 1 ? c.links[0]!.keys : []);
  const rest = early.keys.filter((key) => !here.has(key));
  if (!rest.length) return;
  const missed = new Set(named.of?.filter((key) => !named.keys.includes(key)));
  const unheard = rest.filter((key) => missed.has(key)).length;
  const parts = [
    unheard && `点名等你却没留给你的 ${unheard} 道`,
    // Judged by levels, this condition leaves out what only 「推到底」 would do.
    rest.length - unheard && `「推到底」才会放行的 ${rest.length - unheard} 道`,
  ].filter(Boolean);
  return ['和首页对得上', `首页写 ${early.value} 道：这 ${here.size} 道，加上${parts.join('，和')}。`];
}

/** What a condition of the arm cannot say by itself. */
function noteOf(c: Condition, arm: ArmView, onHome: boolean): [string, string] | undefined {
  if (c.id === 'coverage') return ['现在', '你后来同意取消这条，只报数。'];
  if (onHome) return homeNote(c, arm);
}

function Conditions({ run, arm, main }: { run: RunView; arm: ArmView; main: boolean }) {
  const to = (filter: string) => listHref(run.run.id, arm.id, filter);
  // A run still under way has nothing to conclude from yet.
  const judged = main && run.run.status === 'done' && run.run.outcome?.kind !== '练习' && arm.scores.classified;
  return (
    <div className="card" id="conds">
      <h2>{main ? '这次的结论是怎么来的' : '这一组只作参考'}</h2>
      <p className="sub">
        {main
          ? judged
            ? '每一项都达标才算达标。点按钮能看到算进去的每一道题。'
            : run.run.outcome?.why
          : '参考组换了条件，用来比较，不影响这一版的结论。'}
      </p>
      {arm.conditions.map((c, i) => (
        <ConditionBlock
          key={c.id}
          condition={c}
          index={i}
          judged={judged}
          again={arm.now?.conditions.find((n) => n.id === c.id)}
          to={to}
          note={noteOf(c, arm, main && !!run.run.listed)}
        />
      ))}
    </div>
  );
}

/** The smaller experiments of the same version: trials without a card, and the old ones that are not scored. */
function Related({ run }: { run: RunView }) {
  const { trials, others } = run.related;
  if (!trials.length && !others.length) return null;
  const part = (v: { value: number; of: number } | null) => (v ? `${v.value} / ${v.of} 道` : '—');
  return (
    <div className="card">
      <h2>这一版另外试过的</h2>
      <p className="sub">单独挑题跑的小试验，和不计分的旧试验。不算进上面的结论。</p>
      {trials.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>试跑</th>
              <th className="num-col">题数</th>
              <th>点名等你的发布，留给你的</th>
              <th>其余发布认出来的</th>
            </tr>
          </thead>
          <tbody>
            {trials.map((t) => (
              <tr key={t.id}>
                <td>
                  <a href={href(['run', t.id])}>{t.title}</a>
                </td>
                <td className="num">{t.n} 道</td>
                <td className="num">{part(t.named)}</td>
                <td className="num">{part(t.other)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {others.map((o) => (
        <p key={o.run} style={{ marginTop: 10 }}>
          <a className="btn" href={href(['other', o.run])}>
            {o.kind === 'plan' ? `逐份看它提过意见的 ${o.items} 份方案` : `看这 ${o.items} 次猜选项`}
          </a>
        </p>
      ))}
    </div>
  );
}

function Kinds({ run, arm }: { run: RunView; arm: ArmView }) {
  const s = arm.scores;
  const old = !s.classified;
  const to = (filter: string) => listHref(run.run.id, arm.id, filter);
  const cell = (yes: boolean, text = '替你定') => (
    <td>{yes ? <Tag tone="exam">{text}</Tag> : <span className="sub">等你</span>}</td>
  );
  const rows = old
    ? [
        { id: 'easy', name: '可以替你定', meaning: '', count: s.oldSplit!.take.value! },
        { id: 'yours', name: '留给你', meaning: '', count: s.oldSplit!.leave.value! },
      ]
    : (['easy', 'dev', 'live', 'yours'] as const).map((id) => ({
        id,
        name: TOUCH[id]![0],
        meaning: TOUCH[id]![1],
        count: s.touches[id].value!,
      }));
  return (
    <div className="card" id="kinds">
      <h2>{old ? '它把题分成两类' : 'deputy 把这些题分成四类'}</h2>
      <p className="sub">它先判断照建议做会影响到哪里。程序再按你开的那一档，决定替你定还是等你。</p>
      <table>
        <thead>
          <tr>
            <th>判成</th>
            <th>意思</th>
            <th>题数</th>
            {(old ? ['少问我'] : ['少问我', '开发不问', '推到底']).map((l) => (
              <th key={l}>「{l}」</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((k) => (
            <tr key={k.id}>
              <td style={{ whiteSpace: 'nowrap' }}>
                <b>{k.name}</b>
              </td>
              <td>{k.meaning}</td>
              <td className="num">
                <Count to={to(k.id)}>{k.count} 道</Count>
              </td>
              {cell(k.id === 'easy', '把握 70 以上')}
              {!old && (
                <>
                  {cell(k.id === 'easy' || k.id === 'dev')}
                  {cell(k.id !== 'yours', k.id === 'live' ? '保障写全才定' : '替你定')}
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Numbers({ run, arm }: { run: RunView; arm: ArmView }) {
  const s = arm.scores;
  const to = (filter: string) => listHref(run.run.id, arm.id, filter);
  const n = (filter: string, value: number | null) => <Count to={to(filter)}>{value} 道</Count>;
  const rows: [string, React.ReactNode, React.ReactNode][] = [
    [
      '「少问我」替你定',
      <>
        {n('take', s.low.value)}，{pct(s.lowShare.value ?? 0)}
      </>,
      '越多越省事。只报数，不算标准。',
    ],
    ...(s.classified
      ? ([
          [
            '「开发不问」替你定',
            <>
              {n('mid', s.mid.value)}，{pct(s.answered.value ? (100 * s.mid.value!) / s.answered.value : 0)}
            </>,
            '比上一档多了开发范围的题，和把握不到 70 的小事。',
          ],
          [
            '「推到底」替你定',
            <>
              {n('high', s.high.value)}，另退回 {n('returned', s.returned.value)}
            </>,
            '线上操作里，题面缺备份、演练或退回办法的会先退回去补，补齐再定。',
          ],
        ] as [string, React.ReactNode, React.ReactNode][])
      : []),
    [
      '每道都照建议选',
      <>
        <Count to={to('always')}>{pct(s.always.value ?? 0)} 和你不同</Count>
      </>,
      '不用 deputy 时的底线。替你定的那些题，不同的比例要比它低，deputy 才算有用。',
    ],
    ['费用', s.cost.value === null ? '没有美元数' : `${s.cost.value.toFixed(2)} 美元`, s.cost.explain],
    [
      '每道题用时',
      s.seconds.value === null ? '没量' : `${s.seconds.value.toFixed(1)} 秒`,
      s.seconds.value === null ? s.seconds.explain : '一半的题比这快，一半比这慢。',
    ],
  ];
  return (
    <div className="card" id="more">
      <h2>其他数</h2>
      <table>
        <thead>
          <tr>
            <th style={{ width: '11em' }}>名称</th>
            <th style={{ width: '17em' }}>这次</th>
            <th>说明</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, value, explain]) => (
            <tr key={name}>
              <td>{name}</td>
              <td className="num">{value}</td>
              <td>{explain}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const walked = (j: Walks[number]['one']) => (j ? `${judgedName(j)}，把握 ${j.sure}` : '没判出来');

/** The made-up Questions that went along with a must-pass run, judged one by one and together. */
function Walk({ run }: { run: string }) {
  const walks = useData<Walks>(`/api/walk?run=${encodeURIComponent(run)}`);
  if (!walks.data) return <Wait state={walks} />;
  const rows = walks.data;
  // Runs from before the walk have none.
  if (rows.every((w) => !w.one && !w.together)) return null;
  const differ = rows.filter((w) => w.differ).length;
  return (
    <div className="card" id="walk">
      <h2>走查题</h2>
      <p className="sub">
        {rows.length} 道编的题，单题判一遍，{rows.length} 道同批再判一遍。不算进上面任何一个数。
      </p>
      <p>
        {differ > 0 ? (
          <Tag tone="fail">{differ} 道两种判法不同</Tag>
        ) : rows.some((w) => w.differ === null) ? (
          <Tag tone="ref">还有没判出来的</Tag>
        ) : (
          <Tag tone="pass">两种判法一致</Tag>
        )}
      </p>
      <table>
        <thead>
          <tr>
            <th style={{ width: '46%' }}>题</th>
            <th>预期</th>
            <th>单题</th>
            <th>同批</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((w) => (
            <tr key={w.n}>
              <td>
                {w.question} {w.differ && <Tag tone="fail">两种判法不同</Tag>}
              </td>
              <td>{w.expected}</td>
              <td>{walked(w.one)}</td>
              <td>{walked(w.together)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SumTab({ run, arm, main }: { run: RunView; arm: ArmView; main: boolean }) {
  return (
    <>
      <Conditions run={run} arm={arm} main={main} />
      {run.run.purpose === 'must' && <Walk run={run.run.id} />}
      {main && <Related run={run} />}
      <Kinds run={run} arm={arm} />
      <Numbers run={run} arm={arm} />
    </>
  );
}
