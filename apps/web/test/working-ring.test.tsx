import { afterEach, expect, test } from 'vitest';
import '@/features/coordinator/coordinator.css';
import '@/features/coordinator/worker-steps.css';
import { keepRingsInStep } from '@/lib/ring-pace.ts';

// The rings of 「正在工作」 on one page turn together, whenever each of them came (working-ring.css, lib/ring-pace.ts).
// The two are tied by the name of the animation only, so what is checked is the angle the browser draws.

const WORKER = '<span class="si si-working"></span>';
const STEP = '<div data-state="running"><span class="step-mark"></span></div>';
const frame = () => new Promise(requestAnimationFrame);

afterEach(() => {
  document.body.replaceChildren();
});

/** Puts one more ring on the page and answers once it turns. */
async function another(html: string): Promise<Element> {
  const page = document.createElement('div');
  page.className = 'crd';
  page.innerHTML = html;
  const turns = new Promise((resolve) => page.addEventListener('animationstart', resolve, { once: true }));
  document.body.append(page);
  await turns;
  return page.querySelector('.si, .step-mark')!;
}

const angle = (ring: Element) => getComputedStyle(ring, '::before').transform;

test.each([
  ['Worker 的状态图标', WORKER],
  ['运行中的步骤', STEP],
])('%s：后来的和先来的停在同一个角度', async (_name, html) => {
  const stop = keepRingsInStep(document);
  const first = await another(html);
  for (let passed = 0; passed < 5; passed++) await frame();
  const second = await another(html);
  await frame();
  expect(angle(second)).toBe(angle(first));
  expect(angle(first)).toMatch(/^matrix\(/);
  stop();
});

test.each([
  [16, WORKER, '1.6s'],
  [10, STEP, '1.2s'],
] as const)('%i px：圆环蒙版静止，只有里面的渐变转动', async (size, html, duration) => {
  const ring = await another(html);
  const ink = getComputedStyle(ring, '::before');
  const mask = getComputedStyle(ring);
  expect(ring.getBoundingClientRect().width).toBe(size);
  expect(mask.maskImage).toContain('image/svg+xml');
  expect(mask.transform).toBe('none');
  expect(ink.animationDuration).toBe(duration);
  const animation = ring.getAnimations({ subtree: true })[0]!;
  animation.pause();
  animation.currentTime = 0;
  const gradient = ink.backgroundImage;
  const start = angle(ring);
  animation.currentTime = Number(animation.effect!.getTiming().duration) / 4;
  expect(angle(ring)).not.toBe(start);
  expect(ink.backgroundImage).toBe(gradient);
});
