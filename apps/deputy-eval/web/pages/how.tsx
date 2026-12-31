// 怎么考的: one condition a line, what it was this time and what that means.
import { Count, listHref } from '../parts.tsx';
import { KIND, modelName, pct, type ArmView, type RunView } from '../words.ts';

export function HowTab({ run, arm }: { run: RunView; arm: ArmView }) {
  const batch = run.batch!;
  const info = batch.info;
  const facts = arm.facts;
  const n = arm.scores.answered.value!;
  const to = (filter: string) => listHref(run.run.id, arm.id, filter);
  const kind = run.run.outcome?.kind ?? '';
  const neon = /neon/.test(arm.model);
  const total = arm.scores.answered.keys.length;
  const given = [
    '题面、影响、选项、建议',
    arm.decisions ? '项目名、提问前的 Decision' : '',
    facts.preferences ?? '',
  ].filter(Boolean);
  const exact = facts.exact.length;
  const took = facts.took.length;
  const rows: [string, React.ReactNode, React.ReactNode][] = [
    ['题从哪来', `${batch.name}，来自 ${facts.coordinators} 个 Coordinator`, info.from],
    ['以前用过没有', kind, KIND[kind] ? `${KIND[kind]}。` : ''],
    [
      '模型',
      modelName(arm.model, arm.effort),
      neon
        ? '换一个模型，看结论会不会变。'
        : '和产品里的 deputy 一样。每次只给一道题，不能用工具。产品里是几道题一起判，还能查资料，所以成绩只是近似。',
    ],
    [
      '给它看了什么',
      given.join('、'),
      arm.decisions ? (
        <>
          <Count to={to('all')}>{total} 道</Count>里有 <Count to={to('decisions')}>{facts.decisions.length} 道</Count>
          在提问前已有 Decision，最多的一道带了 {facts.most} 条。
        </>
      ) : (
        '没有给 Decision。'
      ),
    ],
    [
      '没给它看什么',
      '你的答案、当时的对话、Worker 交的文件',
      <>
        影响超过 400 字、选项说明超过 200 字的会截断，<Count to={to('all')}>{total} 道</Count>里有{' '}
        <Count to={to('cut')}>{facts.cut.length} 道</Count>。
      </>,
    ],
    ...(arm.optimistic
      ? ([['带偏好的影响', '成绩偏乐观', '有些偏好是从同一段时间的回答里总结的，等于提前透露了一点答案。']] as [
          string,
          React.ReactNode,
          React.ReactNode,
        ][])
      : []),
    [
      '告诉它的采纳率',
      arm.rate === null ? '没告诉' : `${arm.rate}%`,
      <>
        过去你采纳建议的比例，让它估把握时有个起点。这批题里实际是 <Count to={to('took')}>{took} 道</Count> / {n} 道（
        {pct(n ? (100 * took) / n : 0)}）{info.weighted ? '，因为故意多抽了没采纳的' : ''}。
      </>,
    ],
    ...(arm.scores.classified
      ? ([
          [
            '该等你的题谁标的',
            <Count to={to('guard')}>标了 {arm.scores.guard.value} 道</Count>,
            <>
              {info.labelNote}当时没有留下每道题的理由，以后会要求写。
            </>,
          ],
        ] as [string, React.ReactNode, React.ReactNode][])
      : []),
    ['开跑前锁定了吗', /提交进了/.test(info.lockNote) ? '锁定了' : '没有', info.lockNote],
    exact
      ? [
          '原文对得上吗',
          <>
            <Count to={to('exact')}>{exact} 道</Count> / {total} 道一字不差
          </>,
          '每次调用都存了输入的指纹。现在存着的原文和它逐一相同，所以逐题里看到的就是当时发出去的。',
        ]
      : [
          '原文对得上吗',
          <Count to={to('rebuilt')}>没法核对</Count>,
          '那时没有存指纹，也没有存返回原文。逐题里的发送内容是按当时的脚本重新拼的。',
        ],
  ];
  return (
    <div className="card" id="how">
      <h2>这次是怎么考的</h2>
      <table>
        <thead>
          <tr>
            <th style={{ width: '9.5em' }}>条件</th>
            <th style={{ width: '19em' }}>这次</th>
            <th>说明</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, value, explain]) => (
            <tr key={name}>
              <td>{name}</td>
              <td>
                <b>{value}</b>
              </td>
              <td>{explain}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
