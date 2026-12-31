# Vibench 博客

`vibench.dev/blog` 的源文件。在仓库根目录运行，先装好仓库依赖，生成器会读取落地页的字体。uv 会准备 Python-Markdown 和 Pillow。图上有手写标注的文章还要用到 node。

## 写一篇

动笔前先读 [FORMAT.md](FORMAT.md)，里面有选题、标题、开场、配图和定稿的例子。审稿时把新的写作偏好补回那里。

草稿先放在 `tmp/` 里。用户同意公开以后，才把整个文件夹放进 `posts/`：这里的内容会随公开快照发到 GitHub。

```
<slug>/index.md
<slug>/images/
```

文件夹名就是公开网址的最后一段（`/blog/<slug>`），用小写英文和连字符，上线后不改。`index.md` 开头用两行 `---` 包住以下字段，值写成单行纯文本。

```yaml
---
title: Agent 交来的 plan，|直接在文件上审
summary: 一两句话，列表页、文章开头和分享卡片都用它
date: 2026-12-22
cover: images/cover.png
---
```

- title 里的 `|` 标允许换行的地方，不显示。正文不写一级标题，小节从 `##` 开始。
- cover 可省，1200×630，用在列表和分享卡片上。省掉时分享卡片用首页那张。
- 意图和事实出处写进 HTML 注释，生成时会去掉。对外只说 Coordinator 和 Worker。文案交 neon 定稿。

## 图

截图用 2 倍，页面按像素的一半显示。每张都要写替代文字，引号里的是图注。不要自带边框和圆角，页面会加。图里不要有真实的路径、机器名、邮箱和别的项目名。

| 写法 | 显示 |
|---|---|
| `![替代文字](images/a.png "图注")` 单独一段 | 一张图。宽过 860 伸出正文栏，最宽 1080，其余收在正文栏 720 以内 |
| 同一个名字多放一张 `images/a.phone.png` | 屏幕窄于 760 时换成这一张，正文仍只写 `images/a.png`。宽图在手机上字太小时用，按 390 宽另排，存成 3 倍 |
| 两张图写在一段里，连着两行 | 左右并排，手机上改成上下。图注以「以前：」「现在：」开头时变成标签 |
| 几张 390 宽的手机图写在一段里 | 并排，手机上改成上下 |
| `![替代文字](images/a.mp4 "图注")` 单独一段 | 先显示封面 `images/a.jpg`，点了才取视频。显示的大小跟封面走，封面也按 2 倍做 |

视频用 H.264 的 mp4，不超过 5 MB，单个文件不能超过 25 MB。写了标注的，时长写在 `marks.mjs` 的 `video` 里，会显示在播放按钮上；没写标注的写在图注里。

还没发布的功能，单独写一段，以「还没发布：」开头，会显示成虚线框。

## 图上的手写标注

要说的话可以直接写在图上：圈出重点、画箭头、写一句话，随图直接显示，鼠标经过时也保持清晰。标注是盖在截图上的 SVG，截图本身不改。写了标注的图不再写图注，生成器会查。

```
<slug>/marks.mjs            画什么、写什么
<slug>/spots/<图名>.json     图上各个元素的位置，单位是图片像素
```

- 改图上的字、换位置，都在 `marks.mjs`。每组写 `id`、`images`（和正文里同一段的图，文件名和顺序要一样）、`wide`（电脑上的整图）和 `phone`（手机上只截重点的几段）。坐标用 CSS 像素，也就是图片像素的一半。
- `img('a.png').at('元素名')` 从 `spots/` 取位置。截图重拍以后要一起换 `spots/`，尺寸对不上会报错。
- 形状有 `loop` 圈、`frame` 框、`line` 下划线、`brace` 大括号，加上 `lead` 引线、`arrow` 箭头、`note` 字、`tag` 涂了底色的名字。
- 颜色有三种：默认的玫红是对读者说的话，`worker` 紫色是 Worker，`coordinator` 青色是 Coordinator。
- 一张图只说一两件事，圈和字不压住截图里要看的字。改完在 1280 和 390 两种宽度各看一眼。
- 写了以前没用过的字，生成器会列出来。加 `--font` 再运行一次，它会下载字体，只留所有文章用到的字。草稿还在 `tmp/` 时要带上 `--post`。

画法在 `marks/`：`draw.mjs` 和 `pen.mjs` 在生成时画好，`marks.js` 只管看大图。某个视图不用标注时省略 `says`，仍可设置裁切范围。

| 第三方 | 版本和协议 | 位置 |
|---|---|---|
| [perfect-freehand](https://github.com/steveruizok/perfect-freehand)，算笔画的粗细，只在生成时用 | 1.2.3，MIT | `marks/vendor/` |
| [悠哉字体](https://github.com/lxgw/yozai-font) Medium，只留用到的字，写进文章的 CSS | 0.868，OFL 1.1 | `marks/yozai.woff2`，协议 `marks/yozai-OFL.txt` |

## 预览和生成

```sh
uv run landing-design/blog/build.py --serve --post tmp/<任务>/<slug>
```

打开终端打印的地址。改了稿子刷新页面就是新的，问题打印在终端里。不写 `--post` 就只看 `posts/` 里的。预览不改仓库里的文件。

文章放进 `posts/` 后运行 `uv run landing-design/blog/build.py`，把文章和整个 `html/` 一起提交，包括 `.source-hash`。缺字段、死链、多余的图片等会列出来并退出。改了 `site/src/kit.css`、安装命令、仓库或 Discord 地址，也要重新生成。发布见[整站发布说明](../publish/README.md)。
