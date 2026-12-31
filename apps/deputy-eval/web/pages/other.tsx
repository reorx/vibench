// The experiments of another shape: comments on plans and guessing the choice. Only to be read.
import { useState } from 'react';
import { href, useData, useScroll, type Route } from '../app.ts';
import { Wait } from '../parts.tsx';
import type { otherItem, otherItems } from '../../src/db/read.ts';
import type { Bank, Runs } from '../words.ts';
import { otherName } from './bank.tsx';

type Items = ReturnType<typeof otherItems>;
type Item = ReturnType<typeof otherItem>;

export function OtherPage({ route }: { route: Route }) {
  const run = route.path[1]!;
  const items = useData<Items>(`/api/other?run=${encodeURIComponent(run)}`);
  const runs = useData<Runs>('/api/runs');
  const [search, setSearch] = useState('');
  useScroll(route.hash, !!items.data && !!runs.data);
  if (!items.data || !runs.data) return <Wait state={items.error ? items : runs} />;
  const kind = items.data[0]?.kind ?? '';
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = items.data.filter((i) => words.every((w) => `${i.item}\n${i.title}`.toLowerCase().includes(w)));
  return (
    <>
      <p>
        <a href={href(['bank'])}>← 题库</a>
      </p>
      <div className="card">
        <h2>
          {otherName(run, kind, runs.data)}，{items.data.length.toLocaleString('en-US')} 条
        </h2>
        <input type="search" placeholder="搜标题或编号" value={search} onChange={(e) => setSearch(e.target.value)} />
        <table>
          <tbody>
            {shown.map((i) => (
              <tr
                key={`${i.kind} ${i.item}`}
                className="open"
                onClick={() => (location.hash = href(['other', run, i.kind, i.item]))}
              >
                <td style={{ width: '9em' }} className="num">
                  {i.item}
                </td>
                <td>
                  <a href={href(['other', run, i.kind, i.item])} style={{ color: 'inherit' }}>
                    {i.title}
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function OtherItemPage({ route }: { route: Route }) {
  const [, run, kind, name] = route.path as [string, string, string, string];
  const item = useData<Item>(`/api/other-item?${new URLSearchParams({ run, kind, item: name })}`);
  const bank = useData<Bank>('/api/bank');
  useScroll(route.hash, !!item.data);
  if (!item.data || !bank.data) return <Wait state={item} />;
  const i = item.data;
  return (
    <>
      <p>
        <a href={href(['other', run])}>← 返回列表</a>
      </p>
      <div className="card">
        <h2>{i.title}</h2>
        <p className="sub">
          {name}
          {i.rebuilt ? '。当时没存指纹，发送内容是重新拼的。' : ''}
        </p>
        <details open>
          <summary>你当时怎么回的</summary>
          <div className="box">{i.user_reply ?? '没有记录'}</div>
        </details>
        <details open>
          <summary>模型返回的原文</summary>
          <div className="box">{i.raw}</div>
        </details>
        <details>
          <summary>发给模型的内容</summary>
          <div className="box">{i.input}</div>
        </details>
        <details>
          <summary>发给模型的系统提示词</summary>
          <div className="box">{i.system}</div>
        </details>
      </div>
    </>
  );
}
