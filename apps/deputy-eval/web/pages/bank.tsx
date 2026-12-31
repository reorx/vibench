// The bank: every batch and what can be done with it, the Questions of one, and the old experiments that are not scored.
import { useState } from 'react';
import { href, useData, useScroll, type Route } from '../app.ts';
import { Tag, Wait } from '../parts.tsx';
import { day, type Bank, type Runs } from '../words.ts';
import type { batchItems } from '../../src/db/read.ts';

type Batch = ReturnType<typeof batchItems>;

/** The name of an old experiment: what it asked, and of which version. */
export function otherName(run: string, kind: string, runs: Runs): string {
  if (kind !== 'plan') return '直接猜你选哪项';
  const version = runs.find((r) => run === `${r.id}-plans`);
  return `${version ? `${version.title}：` : ''}给方案提意见`;
}

export function BankPage({ route }: { route: Route }) {
  const bank = useData<Bank>('/api/bank');
  const runs = useData<Runs>('/api/runs');
  useScroll(route.hash, !!bank.data && !!runs.data);
  if (!bank.data || !runs.data) return <Wait state={bank.error ? bank : runs} />;
  const { total, batches, must, others } = bank.data;
  return (
    <>
      <div className="card" id="bank">
        <h2>题库</h2>
        <p className="sub">
          {total.toLocaleString('en-US')} 道不重复的题，都是你亲自答过的。点一批能逐题看，包括历次各版怎么答。
        </p>
        <table>
          <thead>
            <tr>
              <th>哪批</th>
              <th>题数</th>
              <th>该等你的</th>
              <th>现在能做什么</th>
            </tr>
          </thead>
          <tbody>
            {batches.map((b) => (
              <tr key={b.id} className="open" onClick={() => (location.hash = href(['bank', b.id]))}>
                <td>
                  <a href={href(['bank', b.id])}>
                    <b>{b.name}</b>
                  </a>
                </td>
                <td className="num">
                  {b.n}
                  {b.hidden && b.need ? ` / ${b.need}` : ''}
                </td>
                <td className="num">{b.hidden ? '攒满再标' : b.guarded}</td>
                <td>
                  {b.hidden ? (
                    <>
                      <Tag tone="exam">考题</Tag> 只能考一次
                    </>
                  ) : (
                    <>
                      <Tag tone="ref">练习题</Tag> {b.examTitle ? `${b.examTitle}考完转来` : b.info.lockNote}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {must.length > 0 && (
        <div className="card" id="must">
          <h3>必过题跑过的几次</h3>
          <p className="sub">改了词先跑这一批。不算成绩，不上首页。清单会随新判错的题变长，两次按共有的题比。</p>
          <table>
            <thead>
              <tr>
                <th>哪次</th>
                <th>哪天</th>
                <th>题数</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {must.map((r) => (
                <tr key={r.id}>
                  <td>
                    <a href={href(['run', r.id])}>{r.title}</a>
                  </td>
                  <td className="num">{day(r.started_at)}</td>
                  <td className="num">
                    {r.n} 道{r.status === 'done' ? '' : r.status === 'running' ? '，还在跑' : '，停了'}
                  </td>
                  <td>
                    <a href={href(['compare'], { a: r.arm })}>和另一次比</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="card">
        <h3>题型不同的旧试验</h3>
        <p className="sub">只看当时发出去什么、返回什么、你怎么回的，不计分。</p>
        <table>
          <tbody>
            {others.map((o) => (
              <tr key={`${o.run} ${o.kind}`}>
                <td>
                  <a href={href(['other', o.run])}>{otherName(o.run, o.kind, runs.data!)}</a>
                </td>
                <td className="num">{o.items.toLocaleString('en-US')} 条</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function BatchPage({ route }: { route: Route }) {
  const id = route.path[1]!;
  const batch = useData<Batch>(`/api/batch?id=${encodeURIComponent(id)}`);
  const [search, setSearch] = useState('');
  useScroll(route.hash, !!batch.data);
  if (!batch.data) return <Wait state={batch} />;
  const b = batch.data;
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const items = b.items.filter((i) => {
    const all = [i.key, i.alias, i.question].join('\n').toLowerCase();
    return words.every((w) => all.includes(w));
  });
  return (
    <>
      <p>
        <a href={href(['bank'])}>← 题库</a>
      </p>
      <div className="card">
        <h2>
          {b.name}，{b.n} 道
        </h2>
        <p>{b.info.from}</p>
        <p className="sub">标注：{b.info.labelNote}</p>
        <p className="sub">锁定：{b.info.lockNote}</p>
        {b.hidden ? (
          <p style={{ margin: 0 }}>
            <Tag tone="exam">考题</Tag> 考之前不显示题面和答案。
          </p>
        ) : (
          <>
            <input
              type="search"
              placeholder="搜题面或题号"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <table>
              <thead>
                <tr>
                  <th style={{ width: '7em' }}>编号</th>
                  <th>题目</th>
                  <th style={{ width: '6em' }}>问于</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.key} className="open" onClick={() => (location.hash = href(['q', i.key], { batch: id }))}>
                    <td className="num">{i.alias}</td>
                    <td>
                      <a className="clamp" href={href(['q', i.key], { batch: id })} style={{ color: 'inherit' }}>
                        {i.question}
                      </a>
                    </td>
                    <td className="num">{day(i.asked_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </>
  );
}
