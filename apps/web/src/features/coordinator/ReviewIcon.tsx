import { Check, CircleCheck, CircleSlash, MessageSquareText, Pause } from 'lucide-react';
import type { CoordinatorReview } from '@/lib/api/types.ts';
import './review.css';

const ICONS = { read: Check, lgtm: CircleCheck, comments: MessageSquareText, shelved: Pause, withdrawn: CircleSlash };
const WORDS = { read: '看过', lgtm: 'LGTM', comments: '提过意见', shelved: '已搁置', withdrawn: '不用看了' };

/**
 * What the user did with a file they were asked to review, after what the file is (KindMark.tsx); `unsent`, filled: what was done with it in the viewer and is not
 * sent. `named`: the words are beside it already.
 */
export function ReviewIcon({
  state,
  unsent,
  named,
}: {
  state: Exclude<CoordinatorReview['state'], 'waiting'>;
  unsent?: boolean;
  named?: boolean;
}) {
  const Icon = ICONS[state];
  return (
    <span
      className={`rv-ic ${state}${unsent ? ' on' : ''}`}
      {...(named ? { 'aria-hidden': true } : { role: 'img', 'aria-label': WORDS[state] })}
    >
      <Icon aria-hidden />
    </span>
  );
}
