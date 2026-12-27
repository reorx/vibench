import { ChevronLeft, Monitor } from 'lucide-react';
import { ReviewIcon } from './ReviewIcon.tsx';
import type { DeskWidth } from './use-desk.ts';
import './review.css';

// What is pressed for 「电脑宽度」 (use-desk.ts): the way in, in the phone's head, and the bar at the foot meanwhile.

/** `disabled`: a place is being marked, on the page as it is now. */
export function DeskButton({ desk, disabled }: { desk: DeskWidth; disabled: boolean }) {
  return (
    <button type="button" className="rv-desk-in" aria-label="按电脑宽度看" disabled={disabled} onClick={desk.enter}>
      <Monitor aria-hidden />
      电脑宽度
    </button>
  );
}

/** In place of the bar at the foot of a phone, as high as it is. */
export function DeskBar({
  desk,
  comments,
}: {
  desk: DeskWidth;
  /** Undefined: nothing can be written any more. */
  comments?: { count: number; open: boolean; disabled: boolean; write: () => void };
}) {
  const { look, whole, zoom, leave } = desk;
  return (
    <footer className="rv-bar rv-desk-bar">
      <button type="button" className="rv-b" onClick={() => leave()}>
        <ChevronLeft aria-hidden />
        返回
      </button>
      <div className="rv-desk-looks" role="group" aria-label="看多大">
        <button type="button" aria-pressed={look === 'all'} onClick={whole}>
          缩放
        </button>
        <button type="button" aria-pressed={look === 'full'} onClick={() => look !== 'full' && zoom()}>
          原始
        </button>
      </div>
      {comments ? (
        <button
          type="button"
          className="rv-b write"
          aria-expanded={comments.open}
          disabled={comments.disabled}
          onClick={comments.write}
        >
          <ReviewIcon state="comments" unsent={comments.count > 0} named />
          {comments.count > 0 ? `${comments.count} 条意见` : '写意见'}
        </button>
      ) : null}
    </footer>
  );
}
