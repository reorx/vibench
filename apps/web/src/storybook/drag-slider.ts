import { waitFor } from 'storybook/test';

/** Past the time a press and its first move stay apart in a browser: each is a task of its own. */
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/**
 * Drags with the events a mouse makes: down on `target`, a few moves, up. `to`: how far along its track (`.au-track`),
 * or along `of`, from 0 to 1.
 */
export async function dragSlider(target: HTMLElement, to: number, of?: Element): Promise<void> {
  const track = (of ?? target.querySelector('.au-track')!).getBoundingClientRect();
  const own = (target.querySelector('.au-thumb') ?? target).getBoundingClientRect();
  const start = own.left + own.width / 2;
  const end = track.left + track.width * to;
  const y = own.top + own.height / 2;
  const send = async (type: string, x: number) => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: 'mouse',
        button: type === 'pointermove' ? -1 : 0,
        buttons: type === 'pointerup' ? 0 : 1,
        clientX: x,
        clientY: y,
      }),
    );
    await frame();
  };
  await send('pointerdown', start);
  for (const part of [0.25, 0.6, 1]) await send('pointermove', start + (end - start) * part);
  await send('pointerup', end);
  await waitFor(() => {
    if (target.classList.contains('drag')) throw new Error('still dragged');
  });
}
