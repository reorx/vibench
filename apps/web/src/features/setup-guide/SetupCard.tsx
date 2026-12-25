import { ListChecks } from 'lucide-react';
import { DropdownMenu as Drop } from 'radix-ui';
import { Link, useNavigate } from 'react-router';
import { paths } from '@/app/paths.ts';
import { useSetupDecision, useSetupGuide } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { cardWords } from '@/lib/setup-guide.ts';
import { Btn } from './parts.tsx';
import './setup-guide.css';

// 设置向导 outside of itself: the home page's card, and its line in the menu.

/** On the home page until the seven steps are over or the user closes it; the menu's line stays. */
export function SetupCard() {
  const guide = useSetupGuide().data;
  const decide = useSetupDecision();
  const navigate = useNavigate();
  if (!guide?.showCard) return null;
  const { title, text } = cardWords(guide);
  return (
    <section className="sg-card" aria-label="设置向导">
      <b>{title}</b>
      <p>{text}</p>
      <Btn onClick={() => void navigate(paths.welcome())}>接着设置</Btn>
      <button
        type="button"
        className="x"
        aria-label="关掉这张卡片"
        onClick={() => {
          sync.storeSetupGuide({ ...guide, showCard: false });
          decide.mutate({ action: 'dismiss_card' });
        }}
      >
        ×
      </button>
    </section>
  );
}

/** The menu's line, there until the setup is over. */
export function SetupMenuItem() {
  const guide = useSetupGuide().data;
  if (!guide || guide.completedAt) return null;
  return (
    <Drop.Item asChild>
      <Link to={paths.welcome()}>
        <ListChecks />
        设置向导<small>还差 {guide.remaining} 步</small>
      </Link>
    </Drop.Item>
  );
}
