// 图滚到眼前，再把标注一笔一笔画上去。没有脚本，或者系统设了减弱动态效果时，标注一开始就在图上。
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const rest = (ms) => new Promise((done) => setTimeout(done, ms));
const hide = (line) => line.setAttribute('stroke-dashoffset', Number(line.dataset.long) + 14);

function draw(line) {
  const from = Number(line.getAttribute('stroke-dashoffset') ?? 0);
  line.setAttribute('stroke-dashoffset', 0);
  const easing = 'even' in line.dataset ? 'linear' : 'cubic-bezier(0.45, 0.1, 0.35, 1)';
  return line.animate([{ strokeDashoffset: from }, { strokeDashoffset: 0 }], {
    duration: Number(line.dataset.ms),
    easing,
  }).finished;
}

/** 把一道题从一张图送到另一张图里它的位置上。 */
async function deliver(view, { pane, target, start, image, move }) {
  const flyer = document.createElement('span');
  flyer.className = 'flyer';
  ['left', 'top', 'width', 'height'].forEach((side, i) => (flyer.style[side] = start[i]));
  const picture = view.querySelector(`.p${pane} img`).cloneNode();
  picture.alt = '';
  ['width', 'left', 'top'].forEach((side, i) => (picture.style[side] = image[i]));
  flyer.append(picture);
  view.append(flyer);
  flyer.style.transformOrigin = '0 0';
  const [x, y, size] = move;
  const at = (dx, dy, scale) => `translate(${dx}%, ${dy}%) scale(${scale})`;
  await flyer.animate(
    [
      { transform: at(0, 0, 1), opacity: 0 },
      { transform: at(0, -4, 1.03), opacity: 1, offset: 0.16 },
      { transform: at(x, y, size), opacity: 1 },
    ],
    { duration: 1250, easing: 'cubic-bezier(0.5, 0, 0.2, 1)', fill: 'forwards' },
  ).finished;
  view.querySelector(`.p${target}`).classList.remove('empty');
  await flyer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 420, fill: 'forwards' }).finished;
  flyer.remove();
}

/** 先把标注收起来，看到哪一句再画哪一句，前一句没画完后一句等着。 */
function prepare(view) {
  const says = [...view.querySelectorAll('.say')];
  view.querySelectorAll('.draw').forEach(hide);
  view.querySelector('.waits')?.classList.add('empty');
  let queue = Promise.resolve();
  let told = 0;
  const tell = async (say) => {
    await rest(160);
    for (const line of say.querySelectorAll('.draw')) await draw(line);
    if (say.dataset.fly) await deliver(view, JSON.parse(say.dataset.fly));
  };
  const seen = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries) {
        if (!isIntersecting) continue;
        seen.unobserve(target);
        // 从中间看起时，前面的也补上
        const upTo = says.indexOf(target.parentElement) + 1;
        for (; told < upTo; told++) {
          const say = says[told];
          queue = queue.then(() => tell(say));
        }
      }
    },
    { rootMargin: '0px 0px -12% 0px' },
  );
  for (const say of says) seen.observe(say.querySelector('.watch'));
}

if (!still) document.querySelectorAll('.marked .view').forEach(prepare);

// 点图看原大，标注跟着一起放大。手机上看到的是截出来的一段，点开是整张
const shots = document.querySelectorAll('.shot:not(.film)');
const zoom = document.createElement('dialog');
zoom.className = 'zoom';
zoom.setAttribute('aria-label', '看大图');
document.body.append(zoom);
zoom.addEventListener('click', () => zoom.close());
for (const link of shots) {
  link.addEventListener('click', (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    const big = link.querySelector('.on-wide .view').cloneNode(true);
    for (const inked of big.querySelectorAll('[mask]')) inked.removeAttribute('mask');
    for (const extra of big.querySelectorAll('mask, .flyer')) extra.remove();
    big.querySelector('.waits')?.classList.remove('empty');
    const [, , w, h] = big.querySelector('.marks').getAttribute('viewBox').split(' ').map(Number);
    const size = Math.max(1, Math.min(1.5, (innerWidth - 80) / w));
    Object.assign(big.style, { width: `${w * size}px`, height: `${h * size}px`, maxWidth: 'none' });
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '关闭';
    zoom.replaceChildren(big, close);
    zoom.showModal();
    // 点在哪里，放大后就停在哪里；手机上点的是截出来的一段，从头看起
    const small = link.querySelector('.on-wide .view').getBoundingClientRect();
    const y = small.height && event.detail ? (event.clientY - small.top) / small.height : 0;
    zoom.scrollTo(0, y * h * size - innerHeight / 2);
  });
}
