// 复制按钮：和文档站同一种
for (const code of document.querySelectorAll('pre > code, .cmd > code')) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '复制';
  button.setAttribute('aria-live', 'polite');
  code.parentElement.classList.add('cmd');
  code.after(button);
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code.textContent.replace(/\n$/, ''));
      button.textContent = '已复制';
    } catch {
      button.textContent = '选中再复制';
      window.getSelection().selectAllChildren(code);
    }
    setTimeout(() => {
      button.textContent = '复制';
    }, 2000);
  });
}

// 点图看原大。没有脚本时，链接直接打开图片文件
const pictures = document.querySelectorAll('.pic:not(.video)');
if (pictures.length) {
  const zoom = document.createElement('dialog');
  zoom.className = 'zoom';
  zoom.setAttribute('aria-label', '看大图');
  const big = document.createElement('img');
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = '关闭';
  zoom.append(big, close);
  document.body.append(zoom);
  zoom.addEventListener('click', () => zoom.close());

  for (const link of pictures) {
    link.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey) return;
      event.preventDefault();
      const small = link.querySelector('img');
      const box = small.getBoundingClientRect();
      // 手机上另有一张竖图的，放大的也是那一张
      const tall = link.querySelector('source');
      const shown = tall && matchMedia(tall.media).matches ? tall : small;
      big.src = small.currentSrc || small.src;
      big.alt = small.alt;
      big.width = shown.getAttribute('width');
      big.height = shown.getAttribute('height');
      zoom.showModal();
      // 点在图的哪里，放大后就停在哪里；用键盘打开时停在左上角
      const byPointer = event.detail > 0;
      const x = byPointer ? (event.clientX - box.left) / box.width : 0;
      const y = byPointer ? (event.clientY - box.top) / box.height : 0;
      zoom.scrollLeft = x * big.width - zoom.clientWidth / 2;
      zoom.scrollTop = y * big.height - zoom.clientHeight / 2;
    });
  }
}

// 点了封面才取视频，整段取完再放：官网不答分段请求，Safari 直接放会放不出来。没有脚本时，链接直接打开视频文件
async function download(address, progress) {
  const answer = await fetch(address);
  if (!answer.ok) throw Error(`HTTP ${answer.status}`);
  const size = Number(answer.headers.get('content-length'));
  const reader = answer.body.getReader();
  const parts = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new Blob(parts, { type: 'video/mp4' });
    parts.push(value);
    got += value.length;
    if (size) progress(Math.min(100, Math.round((got / size) * 100)));
  }
}

for (const link of document.querySelectorAll('.pic.video, .shot.film')) {
  const cover = link.querySelector('img');
  // 带标注的视频，宽屏和手机各有一张封面、一个按钮
  const labels = link.querySelectorAll('.pic.video > span, .play');
  const say = (words) => labels.forEach((label) => (label.textContent = words));
  let loading = false;
  link.addEventListener('click', async (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    if (loading) return;
    loading = true;
    say('正在载入');
    try {
      const file = await download(link.href, (percent) => {
        say(`正在载入 ${percent}%`);
      });
      const video = document.createElement('video');
      Object.assign(video, { controls: true, muted: true, playsInline: true, poster: cover.src });
      video.setAttribute('width', cover.getAttribute('width'));
      video.setAttribute('height', cover.getAttribute('height'));
      video.setAttribute('aria-label', cover.alt);
      video.src = URL.createObjectURL(file);
      link.replaceWith(video);
      // 用键盘点开的，焦点留在播放器上
      if (event.detail === 0) video.focus({ preventScroll: true });
      // 浏览器不让自动放时，画面和播放键都在，再点一次就行
      video.play().catch(() => {});
    } catch {
      say('没有载入，点一下再试');
      loading = false;
    }
  });
}
