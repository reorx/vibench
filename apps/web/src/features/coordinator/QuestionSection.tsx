import { useState } from 'react';
import type { CoordinatorQuestion, CoordinatorTaskVNext } from '../../lib/api/types.ts';
import { type BoardGroup, groupLines, groupPreview, questionBoard, STATE_WORDS } from '../../lib/coordinator-question.ts';
import { shortSpan } from '../../lib/coordinator-work.ts';
import { HoverTip } from './HoverTip.tsx';
import { Ic, Section } from './parts.tsx';
import { QuestionIcon } from './QuestionCard.tsx';

// The left column's Questions (kb/docs/coordinator/ui/02-work.md「左栏」): every group ever asked, a row each.
// What waits for the user first, then what the deputy has, then what a Worker proposed and the Coordinator has not
// sent, then 「已结束」, folded. Answering is not done here: a group that waits opens the answer panel, any other its detail.

/** How many of those that are over are listed before 「显示其余」. */
const LISTED = 10;

interface Props {
  questions: readonly CoordinatorQuestion[];
  tasks: readonly CoordinatorTaskVNext[];
  ended: boolean;
  /** No hover there. */
  phone: boolean;
  now: Date;
  /** `askedEntry` of the group pressed. */
  onGroup: (askedEntry: number) => void;
}

/** Never asked anything, no section. */
export function QuestionSection({ questions, tasks, ended, phone, now, onGroup }: Props) {
  const [past, setPast] = useState(false);
  const [all, setAll] = useState(false);
  const board = questionBoard(questions, { now, ended, limit: all ? Number.POSITIVE_INFINITY : LISTED });
  if (board.total === 0) return null;
  const row = (group: BoardGroup) => (
    <GroupRow key={group.askedEntry} {...{ group, tasks, ended, phone, now }} onOpen={() => onGroup(group.askedEntry)} />
  );
  const live = [...board.waiting, ...board.judging, ...board.held];
  return (
    <Section title="Questions" count={`${board.total} 组`}>
      {live.length > 0 ? <div className="rows">{live.map(row)}</div> : null}
      {board.ended > 0 ? (
        <button
          type="button"
          className={`foldrow${past ? ' open' : ''}`}
          aria-expanded={past}
          onClick={() => {
            setPast(!past);
            setAll(false);
          }}
        >
          <Ic name="chev" />
          已结束 {board.ended} 组
        </button>
      ) : null}
      {past
        ? board.days.map((day) => (
            <div key={day.label} role="group" aria-label={`${day.label}结束的问题`}>
              <p className="sec-sub">{day.label}</p>
              <div className="rows">{day.groups.map(row)}</div>
            </div>
          ))
        : null}
      {past && board.more > 0 ? (
        <button type="button" className="foldrow" onClick={() => setAll(true)}>
          <Ic name="chev" />
          显示其余 {board.more} 组
        </button>
      ) : null}
    </Section>
  );
}

function GroupRow({
  group,
  tasks,
  ended,
  phone,
  now,
  onOpen,
}: Omit<Props, 'questions' | 'onGroup'> & { group: BoardGroup; onOpen: () => void }) {
  const { questions, title, at } = group;
  const { state } = group.state;
  const { ids, who, work } = groupLines(questions, tasks);
  const button = (
    <button type="button" className="row qg" aria-haspopup="dialog" data-question-group={ids} onClick={onOpen}>
      <span className="ico">
        <QuestionIcon state={state} />
      </span>
      <span className="main">
        <span className="t1">
          <span className="id">{ids}</span>
          <span className="nm">{who}</span>
          <span className="tm">{shortSpan(at, now)}</span>
        </span>
        {work ? <span className="ln">{work}</span> : null}
        <span className="ln q">
          {state === 'answered' ? null : (
            <span className={state === 'open' ? 'amber' : 'was'}>{STATE_WORDS[state]} · </span>
          )}
          {title}
        </span>
      </span>
    </button>
  );
  return phone ? button : <HoverTip tip={<GroupTip {...{ questions, tasks, ended, now }} />}>{button}</HoverTip>;
}

/** Each Question of the group and what became of it. */
function GroupTip({ questions, ...at }: Pick<Props, 'questions' | 'tasks' | 'ended' | 'now'>) {
  const { who, work, lines, when } = groupPreview(questions, at);
  return (
    <span className="qg-tip">
      <strong>{who}</strong>
      {work ? <span className="tip-sub">{work}</span> : null}
      {lines.map(({ n, question, words }) => (
        <span key={n} className="li">
          <span className="id">Q{n}</span>
          <span>
            <span className="line-clamp-2">{question}</span>
            <span className="tip-sub line-clamp-2">{words}</span>
          </span>
        </span>
      ))}
      <span className="tip-when">{when}</span>
    </span>
  );
}
