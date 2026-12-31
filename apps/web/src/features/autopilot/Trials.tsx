import { useState } from 'react';
import { Link } from 'react-router';
import { paths } from '@/app/paths.ts';
import { useDeputyAccuracy, useDeputyPrompt, useSaveDeputyAlways } from '@/app/queries.ts';
import type { AutopilotSettings } from '@/lib/api/types.ts';
import { autopilotSaveFailure } from '@/lib/coordinator-error.ts';
import { accuracyView, type AccuracyView } from '@/lib/question-feedback.ts';

/**
 * 每道题都让 deputy 试答 (kb/plans/2026-12-30-deputy-data/index.md): whether it answers each Question for itself first,
 * whatever Autopilot is on, and how its answers compare with the user's.
 */
export function Trials({ settings: { always } }: { settings: AutopilotSettings }) {
  const save = useSaveDeputyAlways();
  const accuracy = useDeputyAccuracy();
  const changed = !!useDeputyPrompt().data?.changedAt;
  const view = accuracy.data ? accuracyView(accuracy.data, always, changed) : null;
  return (
    <section className="dt" aria-label="每道题都让 deputy 试答">
      <div className="stg-title">
        <h2>每道题都让 deputy 试答</h2>
        <button
          type="button"
          className="nt-switch"
          role="switch"
          aria-checked={always}
          aria-label="每道题都让 deputy 试答"
          onClick={() => save.mutate(!always)}
        />
      </div>
      <p className="au-lead">
        你答题时，它悄悄先答一遍，不提示你，也不替你定。你提交以后，题目下面写着它会选什么；它答错了，你可以说原因。
      </p>
      <p className="fine">
        和 Autopilot 开没开无关。Coordinator 每提一次问题，deputy 都会先判断一遍，用掉额度：用 Opus 时按 API 价每次约 0.03 到
        0.25 美元。
      </p>
      {save.error ? (
        <p className="dt-fault" role="alert">
          {autopilotSaveFailure(save.error)}
        </p>
      ) : null}
      {accuracy.error ? (
        <p className="dt-fault" role="alert">
          没读到 deputy 准不准。
          <button type="button" disabled={accuracy.isFetching} onClick={() => void accuracy.refetch()}>
            重试
          </button>
        </p>
      ) : null}
      {view ? <Accuracy view={view} /> : null}
    </section>
  );
}

function Accuracy({ view: { head, rows, note } }: { view: AccuracyView }) {
  const [open, setOpen] = useState<string | null>(null);
  const shown = rows?.find(({ level }) => level === open);
  return (
    <div className="dt-how" role="group" aria-label="deputy 准不准">
      <div className="dt-head">
        <b>deputy 准不准</b>
        <span>{head}</span>
      </div>
      {rows ? (
        <table>
          <thead>
            <tr>
              <th scope="col">开到这一档时</th>
              <th scope="col">会替你定</th>
              <th scope="col">和你选的不同</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ level, taken, differs }) => (
              <tr key={level}>
                <th scope="row">{level}</th>
                <td>{taken} 题</td>
                <td>
                  {differs.length > 0 ? (
                    <button
                      type="button"
                      className="dt-n"
                      aria-expanded={open === level}
                      onClick={() => setOpen(open === level ? null : level)}
                    >
                      {differs.length} 题
                    </button>
                  ) : (
                    '0 题'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {shown ? (
        <div className="dt-list" role="group" aria-label={`「${shown.level}」时和你选的不同`}>
          <p className="fine">「{shown.level}」时和你选的不同：</p>
          <ul>
            {shown.differs.map(({ coordinatorId, n, question, title }) => (
              <li key={`${coordinatorId} ${n}`}>
                <Link to={`${paths.coordinator(coordinatorId)}?question=${n}`}>{question}</Link>
                <small>
                  {title ?? '没有名字的 Coordinator'} · Q{n}
                </small>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p className="fine">{note}</p>
    </div>
  );
}
