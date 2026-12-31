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
