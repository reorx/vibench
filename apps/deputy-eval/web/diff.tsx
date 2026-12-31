// What a wording changes against another, by sentence: enough to see which sentence was touched.
import { diffArrays } from 'diff';

const sentences = (text: string) => text.split(/(?<=[.:;]) (?=[A-Z“])|(\n+)/).filter(Boolean);

export function Changes({ from, to }: { from: string; to: string }) {
  const parts = diffArrays(sentences(from), sentences(to)).filter(
    (p) => (p.added || p.removed) && p.value.join('').trim(),
  );
  return (
    <div className="box">
      {parts.map((p, i) => {
        const text = p.value.filter((s) => s.trim()).join(' ');
        return (
          <span key={i}>
            {i > 0 && ' '}
            {p.added ? <ins>{text}</ins> : <del>{text}</del>}
          </span>
        );
      })}
    </div>
  );
}
