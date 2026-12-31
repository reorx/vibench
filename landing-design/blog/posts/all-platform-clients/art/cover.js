/* 封面：官网分享图那支船队的续集。航母换成你的 Mac，护卫舰换成手机和另一台电脑，蓝线都从 Mac 出发。
   颜色、光照、海和浪照抄 landing-design/site/src/hero.js，设备在这里拼。
   坐标：x 向右、y 向上、z 朝镜头，海面 y = 0。每台设备先在自己的坐标里拼好，再转、再放到海上。 */
const W = 1200,
  H = 630,
  SCALE = 3;

const add = (a, b) => a.map((v, i) => v + b[i]);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const mul = (a, k) => a.map((v) => v * k);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a) => mul(a, 1 / Math.hypot(...a));
const mix = (a, b, t) => a + (b - a) * t;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const mid = (ps) => mul(ps.reduce(add), 1 / ps.length);

const canvas = document.querySelector('canvas');
canvas.width = W * SCALE;
canvas.height = H * SCALE;
const ctx = canvas.getContext('2d');
ctx.scale(SCALE, SCALE);
ctx.lineJoin = 'round';
ctx.lineCap = 'round';
ctx.imageSmoothingQuality = 'high';

/* ── 镜头 ── */
const cam = { eye: [0, 7.4, 34], look: [0, 3.4, 0], F: 1180, cx: 600, cy: 420 };
cam.f = unit(sub(cam.look, cam.eye));
cam.r = unit(cross(cam.f, [0, 1, 0]));
cam.u = cross(cam.r, cam.f);
const P = (p) => {
  const d = sub(p, cam.eye),
    z = dot(d, cam.f);
  return [cam.cx + (cam.F * dot(d, cam.r)) / z, cam.cy - (cam.F * dot(d, cam.u)) / z, z];
};
const flat = unit([cam.f[0], 0, cam.f[2]]);
const horizon = cam.cy - (cam.F * dot(flat, cam.u)) / dot(flat, cam.f);

/* ── 颜色 ── */
const MAT = {
  hull: [0.6, 0.018, 215],
  deck: [0.82, 0.01, 200],
  deck2: [0.72, 0.012, 205],
  key: [0.36, 0.02, 230],
  pad: [0.9, 0.008, 200],
  shell: [0.32, 0.018, 225],
};
const LIGHT = unit([-0.55, 0.8, 0.5]);
const tone = (name, n) => {
  const [l, c, h] = MAT[name];
  return `oklch(${clamp(l + dot(n, LIGHT) * 0.13 - 0.03, 0, 1)} ${c} ${h})`;
};
const WORK = 'oklch(0.62 0.15 250)';

const trace = (pts) => {
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.closePath();
};

/* ── 零件 ── */
/** 圆角矩形，四角各 8 段。返回 [u, v] 的点，中心在原点 */
const rounded = (w, h, r) => {
  const pts = [];
  [
    [w / 2 - r, h / 2 - r, 0],
    [-w / 2 + r, h / 2 - r, 1],
    [-w / 2 + r, -h / 2 + r, 2],
    [w / 2 - r, -h / 2 + r, 3],
  ].forEach(([x, y, q]) => {
    for (let i = 0; i <= 8; i++) {
      const a = ((q + i / 8) * Math.PI) / 2;
      pts.push([x + Math.cos(a) * r, y + Math.sin(a) * r]);
    }
  });
  return pts;
};
/** 一块板：plan 是平面上的一圈点，at(u, v, w) 把它放进设备坐标，w 从 0 到 t 是厚度，t 那一面朝外 */
const plate = (plan, at, t, side, face) => {
  const faces = plan.map(([u, v], i) => {
    const [u2, v2] = plan[(i + 1) % plan.length];
    return { ps: [at(u, v, 0), at(u2, v2, 0), at(u2, v2, t), at(u, v, t)], mat: side, thin: true };
  });
  faces.push({ ps: plan.map(([u, v]) => at(u, v, t)), mat: face });
  return faces;
};
/** 把图贴到四边形上：切成小格，每格两个三角形，各用一次仿射变换 */
const paste = (full, at, w, h, r, N = 36) => {
  // 先缩到接近落笔的大小，细线才不会断
  const span = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]) * SCALE;
  const wide = Math.round(Math.max(span(P(at(-w / 2, h / 2)), P(at(w / 2, h / 2))), span(P(at(-w / 2, -h / 2)), P(at(w / 2, -h / 2)))));
  const image = document.createElement('canvas');
  image.width = Math.min(full.width, wide);
  image.height = Math.round((full.height * image.width) / full.width);
  const small = image.getContext('2d');
  small.imageSmoothingQuality = 'high';
  small.drawImage(full, 0, 0, image.width, image.height);
  ctx.save();
  trace(rounded(w, h, r).map(([u, v]) => P(at(u, v))));
  ctx.clip();
  const grid = [];
  for (let j = 0; j <= N; j++)
    for (let i = 0; i <= N; i++)
      grid.push([...P(at((i / N - 0.5) * w, (0.5 - j / N) * h)), (i / N) * image.width, (j / N) * image.height]);
  const tri = (a, b, c) => {
    const [x0, y0, , u0, v0] = a,
      [x1, y1, , u1, v1] = b,
      [x2, y2, , u2, v2] = c;
    const k = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
    const m = (p0, p1, p2) => [
      ((p1 - p0) * (v2 - v0) - (p2 - p0) * (v1 - v0)) / k,
      ((p2 - p0) * (u1 - u0) - (p1 - p0) * (u2 - u0)) / k,
    ];
    const [ax, bx] = m(x0, x1, x2),
      [ay, by] = m(y0, y1, y2);
    // 往外撑一点，盖住相邻两块之间的缝
    const c0 = [(x0 + x1 + x2) / 3, (y0 + y1 + y2) / 3];
    const grow = ([x, y]) => [x + Math.sign(x - c0[0]) * 0.7, y + Math.sign(y - c0[1]) * 0.7];
    ctx.save();
    trace([a, b, c].map(grow));
    ctx.clip();
    ctx.transform(ax, ay, bx, by, x0 - ax * u0 - bx * v0, y0 - ay * u0 - by * v0);
    ctx.drawImage(image, 0, 0);
    ctx.restore();
  };
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const q = j * (N + 1) + i;
      tri(grid[q], grid[q + 1], grid[q + N + 1]);
      tri(grid[q + 1], grid[q + N + 2], grid[q + N + 1]);
    }
  ctx.restore();
};

/** 一台设备：放在哪、朝哪边转 */
const place = ({ x, z, yaw = 0, y = 0 }) => {
  const c = Math.cos(yaw),
    s = Math.sin(yaw);
  return ([a, b, d]) => [x + a * c + d * s, y + b, z - a * s + d * c];
};
const paint = (faces) => {
  const seen = faces
    .map((f) => {
      const c = mid(f.ps);
      // 面的顶点顺序不保证朝外，朝向按「离设备中心更远的一侧」算
      let n = unit(cross(sub(f.ps[1], f.ps[0]), sub(f.ps[f.ps.length > 4 ? 12 : 2], f.ps[0])));
      if (dot(n, sub(c, f.from)) < 0) n = mul(n, -1);
      return { f, n, c, d: P(c)[2] };
    })
    .filter(({ n, c }) => dot(n, sub(cam.eye, c)) > 0)
    .sort((a, b) => (a.f.layer || 0) - (b.f.layer || 0) || b.d - a.d);
  for (const { f, n } of seen) {
    trace(f.ps.map(P));
    ctx.fillStyle = tone(f.mat, n);
    ctx.fill();
    ctx.strokeStyle = f.thin ? tone(f.mat, n) : 'oklch(0.23 0.022 215 / 0.55)';
    ctx.lineWidth = f.thin ? 0.5 : 0.9;
    ctx.stroke();
  }
};
const solid = (faces, put, layer = 0) => {
  const world = faces.map((f) => ({ ...f, layer, ps: f.ps.map(put) }));
  const from = mid(world.flatMap((f) => f.ps));
  return world.map((f) => ({ ...f, from }));
};

/** 船底：上口贴着设备的底，下口收进水里 */
const hull = (w, d, y, tuck = 0.78) => {
  const top = rounded(w, d, Math.min(w, d) * 0.16),
    low = top.map(([u, v]) => [u * (0.5 + tuck / 2), v * tuck]);
  return top.map((p, i) => {
    const j = (i + 1) % top.length;
    return {
      ps: [
        [p[0], y, p[1]],
        [top[j][0], y, top[j][1]],
        [low[j][0], -0.3, low[j][1]],
        [low[i][0], -0.3, low[i][1]],
      ],
      mat: 'hull',
      thin: true,
    };
  });
};
/** 贴着水线的一圈白浪和倒影 */
const foam = (put, w, d) => {
  const ring = (k) => rounded(w * k, d * k, Math.min(w, d) * 0.2).map(([u, v]) => P(put([u, 0, v])));
  ctx.save();
  ctx.filter = 'blur(5px)';
  ctx.fillStyle = 'oklch(0.36 0.05 235 / 0.38)';
  trace(ring(1.12).map(([x, y]) => [x, y + 7]));
  ctx.fill();
  ctx.restore();
  ctx.strokeStyle = 'oklch(0.985 0.008 200 / 0.75)';
  ctx.lineWidth = 2.2;
  trace(ring(0.98));
  ctx.stroke();
  ctx.strokeStyle = 'oklch(0.985 0.008 200 / 0.28)';
  ctx.lineWidth = 1.2;
  trace(ring(1.2));
  ctx.stroke();
};

/** 笔记本：键盘面是甲板，屏幕立在后沿 */
const laptop = (spec, screen) => {
  const { w, d, h, tilt = 0.2 } = spec;
  const put = place(spec);
  const y0 = 0.62,
    t = 0.34,
    y1 = y0 + t;
  foam(put, w * 0.95, d * 0.92);
  paint(solid(hull(w * 0.97, d * 0.97, y0), put));
  const deck = plate(rounded(w, d, 0.6), (u, v, k) => [u, y0 + k, v], t, 'deck2', 'deck');
  paint(solid(deck, put));
  // 键盘和触控板，占甲板的后三分之二和前面中间
  const rows = 5,
    cols = 13,
    kw = (w * 0.84) / cols,
    kd = (d * 0.5) / rows;
  const top = [];
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      if (j === rows - 1 && i > 3 && i < 9 && i !== 4) continue;
      const wide = j === rows - 1 && i === 4 ? 5 : 1;
      const x = -w * 0.42 + (i + wide / 2) * kw,
        z = -d * 0.36 + (j + 0.5) * kd;
      top.push({ x, z, w: kw * wide * (wide > 1 ? 0.96 : 0.82), d: kd * 0.78, mat: 'key', r: 0.08 });
    }
  top.push({ x: 0, z: d * 0.33, w: w * 0.34, d: d * 0.24, mat: 'pad', r: 0.12 });
  for (const k of top) {
    trace(rounded(k.w, k.d, k.r).map(([u, v]) => P(put([k.x + u, y1 + 0.01, k.z + v]))));
    ctx.fillStyle = tone(k.mat, [0, 1, 0]);
    ctx.fill();
    if (k.mat === 'pad') {
      ctx.strokeStyle = 'oklch(0.23 0.022 215 / 0.3)';
      ctx.lineWidth = 0.7;
      ctx.stroke();
    }
  }
  // 屏幕：绕后沿往后仰
  const back = -d / 2 + 0.25,
    c = Math.cos(tilt),
    s = Math.sin(tilt);
  const at = (u, v, k = 0) => [u, y1 + (v + h / 2) * c + k * s, back - (v + h / 2) * s + k * c];
  paint(
    solid(
      plate(rounded(w, h, 0.5), (u, v, k) => at(u, v, k - 0.22), 0.22, 'shell', 'shell'),
      put,
    ),
  );
  const bezel = spec.bezel ?? 0.26;
  paste(screen, (u, v) => put(at(u, v, 0.005)), w - bezel * 2, h - bezel * 2, 0.26);
  return { mast: put(at(0, h / 2, -0.11)), put, at };
};
/** 手机：立在一只小浮筒上 */
const phone = (spec, screen) => {
  const { w, h, r, tilt = 0.1 } = spec;
  const put = place(spec);
  const y0 = 0.55;
  foam(put, w * 1.12, 1.5);
  paint(solid(hull(w * 1.16, 1.5, y0, 0.7), put));
  paint(
    solid(
      plate(rounded(w * 1.16, 1.5, 0.35), (u, v, k) => [u, y0 + k, v], 0.16, 'deck2', 'deck'),
      put,
    ),
  );
  const c = Math.cos(tilt),
    s = Math.sin(tilt);
  const at = (u, v, k = 0) => [u, y0 + 0.1 + (v + h / 2) * c + k * s, 0.1 - (v + h / 2) * s + k * c];
  paint(
    solid(
      plate(rounded(w, h, r), (u, v, k) => at(u, v, k - 0.3), 0.3, 'shell', 'shell'),
      put,
    ),
  );
  const bezel = 0.11;
  paste(screen, (u, v) => put(at(u, v, 0.005)), w - bezel * 2, h - bezel * 2, r - bezel, 24);
  return { mast: put(at(0, h / 2, -0.15)) };
};

/* ── 海 ── */
let seed = 11;
const rand = (a, b) => ((seed = (seed * 16807) % 2147483647) / 2147483647) * (b - a) + a;
const water = () => {
  const haze = ctx.createLinearGradient(0, horizon - 150, 0, horizon + 2);
  haze.addColorStop(0, 'oklch(0.96 0.03 95 / 0)');
  haze.addColorStop(1, 'oklch(0.95 0.035 95 / 0.95)');
  ctx.fillStyle = haze;
  ctx.fillRect(0, horizon - 150, W, 152);
  const sea = ctx.createLinearGradient(0, horizon, 0, H);
  sea.addColorStop(0, 'oklch(0.86 0.025 205)');
  sea.addColorStop(0.2, 'oklch(0.76 0.038 218)');
  sea.addColorStop(1, 'oklch(0.56 0.058 235)');
  ctx.fillStyle = sea;
  ctx.fillRect(0, horizon, W, H - horizon);
  for (let i = 0; i < 150; i++) {
    const z = rand(-150, 26),
      x = rand(-1, 1) * (40 - z) * 0.6,
      len = rand(0.8, 3.4);
    const a = P([x, 0, z]),
      b = P([x + len, 0, z]);
    ctx.strokeStyle = `oklch(0.98 0.01 200 / ${0.1 + clamp(1 - a[2] / 120, 0, 1) * rand(0.1, 0.3)})`;
    ctx.lineWidth = clamp((cam.F * 0.06) / a[2], 0.6, 2.2);
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
  }
};

/* ── 天线、灯和连线 ── */
const lampOf = (mast, h) => add(mast, [0, h, 0]);
const stick = (a, b, w) => {
  const p = P(a),
    q = P(b);
  ctx.strokeStyle = tone('shell', [0, 1, 0]);
  ctx.lineWidth = w;
  ctx.beginPath();
  ctx.moveTo(p[0], p[1]);
  ctx.lineTo(q[0], q[1]);
  ctx.stroke();
};
const glow = (p, r, color, halo = 3) => {
  ctx.save();
  ctx.shadowColor = color;
  ctx.shadowBlur = r * halo * SCALE;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(p[0], p[1], r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
};
const link = (a, b, lift, beats) => {
  const top = add(mul(add(a, b), 0.5), [0, lift, 0]);
  const on = (u) => P(add(add(mul(a, (1 - u) ** 2), mul(top, 2 * u * (1 - u))), mul(b, u * u)));
  ctx.strokeStyle = 'oklch(0.62 0.15 250 / 0.7)';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  for (let i = 0; i <= 48; i++) {
    const p = on(i / 48);
    i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]);
  }
  ctx.stroke();
  for (const [u, color] of beats) glow(on(u), 4, color);
};
const tag = (text, p, gap, lead) => {
  const el = document.createElement('div');
  el.className = lead ? 'tag lead' : 'tag';
  el.innerHTML = text;
  el.style.left = `${p[0]}px`;
  el.style.top = `${p[1] - gap}px`;
  el.style.setProperty('--stem', `${gap - 7}px`);
  document.querySelector('.card').append(el);
};

screens().then(async (screen) => {
  await document.fonts.ready;
  water();
  const S = window.SPEC;
  const other = laptop(S.other, screen.other);
  const android = phone(S.android, screen.android);
  const iphone = phone(S.iphone, screen.iphone);
  const mac = laptop(S.mac, screen.mac);
  const lamps = [
    [mac, 1.0, 11],
    [other, 0.7, 6],
    [android, 0.6, 6.5],
    [iphone, 0.6, 7],
  ].map(([d, h, r]) => {
    const at = lampOf(d.mast, h);
    stick(d.mast, at, r / 3);
    return { at, r };
  });
  const [m, o, a, i] = lamps;
  link(m.at, o.at, S.lift.other, [[0.45, WORK]]);
  link(m.at, a.at, S.lift.android, [[0.62, WORK]]);
  link(m.at, i.at, S.lift.iphone, [[0.38, WORK]]);
  lamps.forEach(({ at, r }, k) => glow(P(at), r, WORK, k ? 2 : 2.6));
  tag('你的 Mac<span>Vibench Server</span>', P(m.at), 24, true);
  tag('另一台电脑', P(o.at), 17);
  tag('Android', P(a.at), 18);
  tag('iPhone', P(i.at), 18);
  document.body.dataset.ready = '1';
});
