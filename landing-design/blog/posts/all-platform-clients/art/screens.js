/* 各台设备屏幕上的画面，封面和架构图共用：电脑上是一个 Coordinator 的对话，手机上是按项目分组的列表。
   界面是真的，由 shots.py 拍成 shots/ 里的两张图。页面里没有的系统部分（状态栏、窗口顶栏）在这里补画。 */
(() => {
  const SHOTS = 'shots/';
  const LIST = '#f2f2f1'; // 手机列表的底色
  const load = (name) =>
    new Promise((done, fail) => {
      const img = new Image();
      img.onload = () => done(img);
      img.onerror = () => fail(Error(`${name} 没有载入`));
      img.src = SHOTS + name;
    });
  /** paper：底色，状态栏要和它下面的页面连成一片 */
  const sheet = (w, h, paper = '#fff') => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const c = canvas.getContext('2d');
    c.fillStyle = paper;
    c.fillRect(0, 0, w, h);
    c.textBaseline = 'middle';
    c.fillStyle = '#1b1d1e';
    return [canvas, c];
  };
  const pill = (c, x, y, w, h, r = h / 2) => {
    c.beginPath();
    c.roundRect(x, y, w, h, r);
    c.fill();
  };
  /** 右上角的信号和电池 */
  const battery = (c, right, y) => {
    c.globalAlpha = 0.35;
    pill(c, right - 50, y - 12, 50, 24, 7);
    c.globalAlpha = 1;
    pill(c, right - 47, y - 9, 36, 18, 5);
    for (let i = 0; i < 4; i++) pill(c, right - 104 + i * 11, y + 11 - (10 + i * 4), 7, 10 + i * 4, 2);
  };

  const iphone = (shot) => {
    const bar = 96;
    const [canvas, c] = sheet(774, 1678, LIST);
    c.font = '600 32px "Overpass Variable", sans-serif';
    c.textAlign = 'center';
    c.fillText('9:41', 118, 54);
    c.fillStyle = '#0c0d0e';
    pill(c, 387 - 118, 22, 236, 66);
    c.fillStyle = '#1b1d1e';
    battery(c, 722, 52);
    c.drawImage(shot, 0, bar, 774, 1594);
    return canvas;
  };
  const android = (shot) => {
    const bar = 72;
    const [canvas, c] = sheet(774, 1666, LIST);
    c.font = '600 28px "Overpass Variable", sans-serif';
    c.fillText('9:41', 44, 42);
    c.beginPath();
    c.arc(387, 40, 17, 0, Math.PI * 2);
    c.fill();
    battery(c, 730, 40);
    c.drawImage(shot, 0, bar, 774, 1594);
    return canvas;
  };
  /** 装成 App 以后的窗口，铺满屏幕。lights：苹果的红黄绿，另一台电脑画成右边三个键 */
  const desktop = (shot, lights) => {
    const bar = 64;
    const [canvas, c] = sheet(2474, 1546);
    c.fillStyle = '#eef1f0';
    c.fillRect(0, 0, 2474, bar);
    if (lights)
      ['#ff5f57', '#febc2e', '#28c840'].forEach((color, i) => {
        c.fillStyle = color;
        c.beginPath();
        c.arc(44 + i * 42, bar / 2, 13, 0, Math.PI * 2);
        c.fill();
      });
    else {
      c.strokeStyle = '#4b5356';
      c.lineWidth = 3;
      c.beginPath();
      c.moveTo(2262, 33);
      c.lineTo(2284, 33);
      c.rect(2342, 22, 20, 20);
      c.moveTo(2420, 22);
      c.lineTo(2441, 43);
      c.moveTo(2441, 22);
      c.lineTo(2420, 43);
      c.stroke();
    }
    c.fillStyle = '#4b5356';
    c.font = '600 30px "Overpass Variable", sans-serif';
    c.textAlign = 'center';
    c.fillText('Vibench', 1237, bar / 2 + 3);
    c.drawImage(shot, 0, bar);
    return canvas;
  };

  window.screens = async () => {
    await document.fonts.load('600 30px "Overpass Variable"');
    const [phone, wide] = await Promise.all([load('phone.png'), load('desktop.png')]);
    return {
      iphone: iphone(phone),
      android: android(phone),
      mac: desktop(wide, true),
      other: desktop(wide, false),
    };
  };
})();
