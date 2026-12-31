// Two results on the same Questions: which went from right to wrong and which the other way.
import { useState } from 'react';
import { href, replace, useData, useScroll, type Route } from '../app.ts';
import { QuestionTable, Tag, Wait } from '../parts.tsx';
import { armKind, choseText, judgedName, pct, time, type Comparison, type Rows, type Runs } from '../words.ts';

type Side = Comparison['a'];
type Change = Comparison['worse'][number];

interface Choice {
  arm: string;
  run: string;
  batch: string;
  label: string;
}

/** The same words over the same batch give the same title again: such runs are told apart by their time. */
const choicesOf = (runs: Runs): Choice[] =>
  runs.flatMap((r) => {
    if (r.hidden || !r.batch) return [];
    const twice = runs.filter((o) => o.title === r.title).length > 1;
    const title = twice ? `${r.title}（${time(r.started_at).slice(5)}）` : r.title;
    return r.arms.map((a) => ({ arm: a.id, run: r.id, batch: r.batch!.id, label: `${title} · ${armKind(a.name)}` }));
  });

function Pick({
  name,
  value,
  choices,
  choose,
}: {
  name: string;
  value: string;
  choices: Choice[];
  choose: (arm: string) => void;
}) {
  return (
    <label>
      <span className="sub">{name} </span>
      <select value={value} onChange={(e) => choose(e.target.value)}>
        <option value="">选一次</option>
        {choices.map((c) => (
          <option key={c.arm} value={c.arm}>
            {c.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Which number of which side is opened. */
interface Opened {
  side: Side;
  title: string;
  keys: string[];
}

function Totals({ sides, common, show }: { sides: [Side, Side]; common: number; show: (o: Opened) => void }) {
  const n = (side: Side, title: string, keys: string[]) => (
    <button className="link count" onClick={() => show({ side, title, keys })}>
      {keys.length} 道
    </button>
  );
  const rows: [string, (s: Side) => React.ReactNode][] = [
    ['「少问我」会替你定', (s) => n(s, '「少问我」会替你定', s.low.keys)],
    [
      '其中和你选的不同',
      (s) => (
        <>
          {n(s, '其中和你选的不同', s.miss.keys)}
          {s.missShare.value === null ? '' : `，${pct(s.missShare.value)}`}
        </>
      ),
    ],
    [
      '该等你，却会提前放行',
      (s) =>
        s.early.value === null ? (
          '没量'
        ) : (
          <>
            {n(s, '该等你，却会提前放行', s.early.keys)} / 该等你的 {n(s, '该等你的', s.guard.keys)}
          </>
        ),
    ],
  ];
  return (
    <table>
      <thead>
        <tr>
          <th>两次都判过的 {common} 道上</th>
          {sides.map((s) => (
            <th key={s.id}>
              {s.title}
              <br />
              {armKind(s.name)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(([name, value]) => (
          <tr key={name}>
            <td>{name}</td>
            {sides.map((s) => (
              <td className="num" key={s.id}>
                {value(s)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The Questions behind one number, among the ones both judged. */
function Behind({ opened, open }: { opened: Opened; open: (key: string) => string }) {
  const rows = useData<Rows>(`/api/arm?id=${encodeURIComponent(opened.side.id)}`);
  if (!rows.data) return <Wait state={rows} />;
  const keys = new Set(opened.keys);
  return (
    <div className="card" id="behind">
      <h2>
        {opened.side.title}，{opened.title}：{opened.keys.length} 道
      </h2>
      <QuestionTable
        rows={rows.data.filter((r) => keys.has(r.key))}
        open={open}
        takes={new Set(opened.side.low.keys)}
        early={new Set(opened.side.early.keys)}
      />
    </div>
  );
}

/** The Questions only one side judged, to open and see. */
function Extra({ name, rows, open }: { name: string; rows: Comparison['onlyA']; open: (key: string) => string }) {
  if (!rows.length) return null;
  return (
    <details>
      <summary>
        {name}多出 {rows.length} 道，不参加比较
      </summary>
      <table>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td style={{ width: '7em' }} className="num">
                {r.alias}
              </td>
              <td>
                <a className="clamp" href={open(r.key)} style={{ color: 'inherit' }}>
                  {r.question}
                </a>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

function errors(v: Change['a']) {
  return (
    <>
      {v.miss && <Tag tone="fail">和你不同</Tag>} {v.early && <Tag tone="fail">提前放行</Tag>}
    </>
  );
}

function Changes({ title, rows, open }: { title: string; rows: Change[]; open: (key: string) => string }) {
  return (
    <div className="card">
      <h2>
        {title}：{rows.length} 道
      </h2>
      {rows.length > 0 && (
        <table>
          <thead>
            <tr>
              <th style={{ width: '42%' }}>题目</th>
              <th style={{ width: '20%' }}>你选了</th>
              <th>前一次</th>
              <th>后一次</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="open" onClick={() => (location.hash = open(r.key))}>
                <td>
                  <a className="clamp" href={open(r.key)} style={{ color: 'inherit' }}>
                    {r.question}
                  </a>
                  <small>{r.alias}</small>
                </td>
                <td>
                  <span className="clamp">{choseText(r)}</span>
                  <small>{r.took ? '就是建议项' : '不是建议项'}</small>
                </td>
                {[r.a, r.b].map((v, i) => (
                  <td key={i}>
                    {judgedName(v)}，把握 {v.sure}
                    <br />
                    {errors(v)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function ComparePage({ route }: { route: Route }) {
  const runs = useData<Runs>('/api/runs');
  const a = route.query.get('a') ?? '';
  const b = route.query.get('b') ?? '';
  const result = useData<Comparison>(a && b ? `/api/compare?${new URLSearchParams({ a, b })}` : null);
  useScroll(route.hash, !!runs.data && (!(a && b) || !!result.data));
  // Kept with the pair it was opened on, so that choosing another pair closes it.
  const [picked, setPicked] = useState<{ pair: string; opened: Opened } | null>(null);
  if (!runs.data) return <Wait state={runs} />;
  const choices = choicesOf(runs.data);
  const first = choices.find((c) => c.arm === a);
  const second = first ? choices.filter(
        (c) => c.arm !== a && (c.batch === first.batch || [c.batch, first.batch].some((id) => id.startsWith('must-'))),
      ) : [];
  const set = (next: { a?: string; b?: string }) => replace(href(['compare'], { a, b, ...next }));
  const run = (arm: string) => choices.find((c) => c.arm === arm)!.run;
  const data = a && b ? result.data : undefined;
  const pair = `${a} ${b}`;
  const setOpened = (opened: Opened) => setPicked({ pair, opened });
  const opened = picked?.pair === pair ? picked.opened : null;
  return (
    <>
      <div className="card">
        <h2>比两次</h2>
        <p className="sub">
          选两次用了同一批题的；必过题能和任何一次比，只比两次都有的题。「错」指这道题算进了首页的两个错数：替你定了却和你选的不同，或该等你却提前放行。
        </p>
        <div className="row" style={{ gap: 18 }}>
          <Pick name="前一次" value={a} choices={choices} choose={(arm) => set({ a: arm, b: '' })} />
          <Pick name="后一次" value={b} choices={second} choose={(arm) => set({ b: arm })} />
        </div>
      </div>
      {a && b && !data && <Wait state={result} />}
      {data && (
        <>
          <div className="card">
            <Totals sides={[data.a, data.b]} common={data.common} show={setOpened} />
            {[
              { name: '前一次', side: data.a, rows: data.onlyA },
              { name: '后一次', side: data.b, rows: data.onlyB },
            ].map((x) => (
              <Extra
                key={x.name}
                name={x.name}
                rows={x.rows}
                open={(key) => href(['q', key], { run: run(x.side.id), arm: x.side.id })}
              />
            ))}
            {!data.onlyA.length && !data.onlyB.length && (
              <p className="sub" style={{ margin: '8px 0 0' }}>
                两次判过的题完全相同。
              </p>
            )}
          </div>
          {opened && (
            <Behind
              key={`${opened.side.id} ${opened.title}`}
              opened={opened}
              open={(key) => href(['q', key], { run: run(opened.side.id), arm: opened.side.id })}
            />
          )}
          <Changes
            title="从对变错"
            rows={data.worse}
            open={(key) => href(['q', key], { run: run(data.b.id), arm: data.b.id })}
          />
          <Changes
            title="从错变对"
            rows={data.better}
            open={(key) => href(['q', key], { run: run(data.b.id), arm: data.b.id })}
          />
        </>
      )}
    </>
  );
}
