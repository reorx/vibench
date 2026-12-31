import { TriangleAlert, X } from 'lucide-react';
import { useState } from 'react';
import { COPY_FAILED, copyText } from '@/lib/copy-text.ts';
import { errorWords, isSilent } from '@/lib/page-errors.ts';

/**
 * The scripts of the web page shown failed (lib/page-errors.ts): said over its foot, so that the page keeps its size,
 * with the errors to hand on to the Agent. What the page says is text, set apart from our own words.
 */
export function PageErrorsNote({ errors, onClose }: { errors: readonly string[]; onClose: () => void }) {
  if (errors.length === 0) return null;
  const told = errors.filter((text) => !isSilent(text));
  return (
    <div className="pg-err" role="status" data-annotation-ui>
      <TriangleAlert aria-hidden />
      <p>
        网页的脚本出错了<span>，有些功能可能用不了</span>
      </p>
      {told.length > 0 ? <Copy key={told.length} text={told.join('\n')} /> : null}
      <button type="button" className="rv-x" aria-label="关闭提示" onClick={onClose}>
        <X aria-hidden />
      </button>
      <ul aria-label="报错内容">
        {errors.map((text) => (
          <li key={text} className={isSilent(text) ? 'ours' : undefined}>
            <bdi>{errorWords(text)}</bdi>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Copy({ text }: { text: string }) {
  const [label, setLabel] = useState('复制报错');
  const copy = () =>
    copyText(text).then(
      () => setLabel('已复制'),
      () => setLabel(COPY_FAILED),
    );
  return (
    <button type="button" className="rv-q" onClick={() => void copy()}>
      {label}
    </button>
  );
}
