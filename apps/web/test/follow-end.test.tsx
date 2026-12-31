import { Activity, useRef } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test } from 'vitest';
import { useScrollAnchor } from '@/features/coordinator/use-scroll-anchor.ts';
import { useFollowEnd } from '@/features/workbench/use-follow-end.ts';

// The shared follower with the reader's place (the Thread, WorkersColumn). The browser tells a scroll in the next
// frame, also one the follower made: what grew in between must not read as the user having left the end.

/** Two frames, then out of the frame: a change made inside one is measured by its own ResizeObserver step. */
const frames = async () => {
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  await new Promise<void>((resolve) => setTimeout(resolve));
};

function Pane({ last, height }: { last: number; height: number }) {
  const scroll = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  follow = useFollowEnd(scroll, content, { loaded: true, lastId: last, ownLast: false, followPx: 24 });
  useScrollAnchor(scroll, { last, height }, follow.following);
  return (
    <div ref={scroll} data-testid="pane" style={{ height: 300, overflowY: 'auto', overflowAnchor: 'none' }}>
      <div ref={content} style={{ height, position: 'relative' }}>
        {Array.from({ length: height / 10 }, (_, n) => (
          <div key={n} data-anchor={n} style={{ height: 10 }} />
        ))}
      </div>
    </div>
  );
}

let close = () => {};
let follow: ReturnType<typeof useFollowEnd>;
afterEach(() => close());

async function open() {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  close = () => {
    root.unmount();
    host.remove();
  };
  const show = (last: number, height: number, hidden = false) =>
    flushSync(() =>
      root.render(
        <Activity mode={hidden ? 'hidden' : 'visible'}>
          <Pane last={last} height={height} />
        </Activity>,
      ),
    );
  show(1, 1000);
  await frames();
  const pane = host.querySelector<HTMLElement>('[data-testid="pane"]')!;
  return { show, pane, below: () => pane.scrollHeight - pane.clientHeight - pane.scrollTop };
}

test('跟到末尾的那次滚动还没通知，内容又长了一截：仍在末尾', async () => {
  const { show, pane, below } = await open();
  expect(below()).toBe(0);
  // A new entry scrolls to the end, and more comes before the browser tells of that scroll.
  show(2, 1100);
  show(2, 1190);
  await frames();
  expect(below()).toBe(0);
  show(2, 1500);
  await frames();
  expect(below()).toBe(0);
});

test('跟到末尾后、下一次滚动通知前又重画一次：不回到刚才的位置', async () => {
  const { show, pane, below } = await open();
  show(2, 1100);
  show(2, 1190);
  // The first scroll is told while the pane is short of the end, then the content's observer takes it there.
  await new Promise<void>((resolve) => pane.addEventListener('scroll', () => resolve(), { once: true }));
  await new Promise<void>((resolve) => new ResizeObserver((_, seen) => (seen.disconnect(), resolve())).observe(pane));
  show(3, 1380);
  expect(below()).toBe(0);
  await frames();
  expect(below()).toBe(0);
});

test('从末尾跳去上面，滚动通知前又重画一次：留在跳到的地方', async () => {
  const { show, pane, below } = await open();
  expect(below()).toBe(0);
  // As a card's source or a question is gone to.
  pane.scrollTop = 200;
  follow.hold();
  show(2, 1100);
  expect(pane.scrollTop).toBe(200);
  await frames();
  show(3, 1200);
  await frames();
  expect(pane.scrollTop).toBe(200);
});

test('用户往上滚开：内容再长也不拉回；滚回末尾又跟着', async () => {
  const { show, pane, below } = await open();
  pane.scrollTop -= 60;
  await frames();
  show(2, 1100);
  await frames();
  expect(below()).toBe(160);
  // Back where the follower last put the pane, which is the end no more.
  pane.scrollTop = 700;
  await frames();
  show(3, 1200);
  await frames();
  expect(below()).toBe(200);
  pane.scrollTop = pane.scrollHeight;
  await frames();
  show(4, 1300);
  await frames();
  expect(below()).toBe(0);
});

test('读到中间藏起来，回来后内容长高、变短都留在原处', async () => {
  const { show, pane } = await open();
  pane.scrollTop = 160;
  await frames();
  show(1, 1000, true);
  expect(pane.checkVisibility()).toBe(false);
  for (const h of [1000, 1300, 900]) {
    show(2, h);
    await frames();
    expect(pane.scrollTop).toBe(160);
  }
});
