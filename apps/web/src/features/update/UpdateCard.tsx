import { Act, Bar, Command, Mark, Notes } from './parts.tsx';
import { useDrawsCard, useUpdateScope } from './update-scope.ts';

/** On the home page: the new version, how its download goes, and that it waits for the restart. */
export function UpdateCard() {
  const { view, act } = useUpdateScope();
  useDrawsCard();
  const { card } = view;
  if (!card) return null;
  const { title, detail, notes, all = '看全部说明', command, progress, buttons } = card;
  return (
    <section className="u u-card" aria-label="更新">
      <Mark />
      <b>{title}</b>
      <span className="sub">{detail}</span>
      {buttons.length > 0 && (
        <span className="acts">
          {buttons.map((button) => (
            <Act key={button.label} button={button} />
          ))}
        </span>
      )}
      {progress !== undefined && <Bar percent={progress} />}
      {command && (
        <div className="u-under">
          <Command text={command} />
        </div>
      )}
      {notes && notes.length > 0 && (
        <div className="notes">
          <Notes notes={notes} short />
          <button type="button" className="u-link" aria-haspopup="dialog" onClick={() => act({ do: 'open' })}>
            {all}
          </button>
        </div>
      )}
    </section>
  );
}
