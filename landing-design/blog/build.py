# /// script
# requires-python = ">=3.11"
# dependencies = ["markdown==3.10.2", "pillow==12.0.0"]
# ///
"""Build /blog. The publisher imports published() without Markdown and Pillow."""

import argparse
import hashlib
import json
import re
import subprocess
import sys
import tempfile
import tomllib
from datetime import date, datetime, timezone
from email.utils import format_datetime
from html import escape, unescape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from string import Template
from urllib.parse import unquote, urlsplit
from urllib.request import urlretrieve

HERE = Path(__file__).resolve().parent
LANDING = HERE.parent
SITE = LANDING / 'site'
SRC = HERE / 'src'
POSTS = HERE / 'posts'
OUT = HERE / 'html'
MARKS = HERE / 'marks'
ICON = LANDING.parent / 'apps/web/public/icons/favicon.svg'
ORIGIN = 'https://vibench.dev'
sys.dont_write_bytecode = True
sys.path.insert(0, str(LANDING))
from docs.build import References, broken  # Also puts site/ on the path.
from build import data_uri, fonts_css, strip_css

NAME = 'Vibench 博客'
INTRO_LINES = '写 Vibench 的新做法，|也写我们自己怎么用它做事。'
INTRO = INTRO_LINES.replace('|', '')
# Image widths in CSS pixels, half of the file's: a phone screenshot, the text column, the first width worth
# leaving the column for.
PHONE, COLUMN, WIDE = 430, 720, 860
# The handwriting on marked pictures: only the letters in use are kept.
YOZAI = 'https://github.com/lxgw/yozai-font/releases/download/v0.868/Yozai-Medium.ttf'
YOZAI_SHA256 = '05f50f252b45197d0d6148a4abc3e37c7cd4cfdf03c955b57c25d53d924f835f'
LETTERS = MARKS / 'yozai.txt'
TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.xml': 'application/rss+xml; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.mp4': 'video/mp4',
}


def facts():
    """Only what the pages show: the version changes with every release and must not make them stale."""
    values = tomllib.loads((SITE / 'copy.toml').read_text())['facts']
    return {key: values[key] for key in ('install', 'repo', 'discord')}


def source_hash():
    digest = hashlib.sha256(repr(facts()).encode() + fonts_css().encode())
    shared = [HERE / 'build.py', *sorted(SRC.glob('*.*')), SITE / 'src/kit.css', ICON]
    drawn = sorted(p for p in MARKS.rglob('*') if p.is_file())
    for path in [*shared, *drawn, *sorted(p for p in POSTS.rglob('*') if p.is_file() and p.name != '.DS_Store')]:
        name = str(path.relative_to(LANDING.parent))
        digest.update(name.encode() + b'\0' + hashlib.sha256(path.read_bytes()).digest())
    return digest.hexdigest()


def phrases(text):
    """| marks where a line may break, as in site/copy.toml."""
    return ''.join(f'<span class="nb">{escape(part)}</span>' for part in text.split('|'))


def published():
    """The public files as {path under /blog/: file}, or None while there is no post or the pages are stale."""
    stamp = OUT / '.source-hash'
    if not stamp.exists() or stamp.read_text().strip() != source_hash():
        return None
    files = {p.name: p for p in OUT.iterdir() if p != stamp}
    return files | {f'{p.parents[1].name}/images/{p.name}': p for p in POSTS.glob('*/images/*.*')}


def poster(video):
    """The picture that stands for a video until it is played."""
    return video.removesuffix('.mp4') + '.jpg'


class Post:
    def __init__(self, folder):
        self.folder = folder
        self.slug = folder.name
        self.href = '/blog/' + self.slug
        self.errors = []
        self.used = set()
        text = re.sub(r'<!--.*?-->', '', (folder / 'index.md').read_text(), flags=re.S).lstrip()
        header = re.match(r'---\n(.*?)\n---[ \t]*\n', text, re.S)
        meta = {}
        for line in header[1].splitlines() if header else []:
            key, _, value = line.partition(':')
            meta[key.strip()] = value.strip().strip('"\'')
        for key in ('title', 'summary', 'date'):
            if not meta.get(key):
                self.errors.append(f'开头缺少 {key}')
        if not re.fullmatch(r'[a-z0-9]+(-[a-z0-9]+)*', self.slug):
            self.errors.append('文件夹名会成为网址，只用小写英文、数字和连字符')
        self.title = meta.get('title', '')
        self.summary = meta.get('summary', '')
        self.date = self.read_date(meta.get('date', ''))
        self.cover = self.image(meta['cover'], '封面') and f'{self.href}/{meta["cover"]}' if meta.get('cover') else ''
        self.marks, self.marks_css, self.letters = self.read_marks()
        self.body = self.render(text[header.end() :] if header else text)
        self.errors += [f'marks.mjs 标注了 {"、".join(names)}，文章里没有这样写的一段' for names in self.marks]
        for path in sorted((folder / 'images').glob('*')):
            if path.name not in self.used | {'.DS_Store'}:
                self.errors.append(f'images/{path.name} 没有用到，会跟着公开，请删掉')

    @property
    def plain_title(self):
        return self.title.replace('|', '')

    def read_date(self, value):
        if re.fullmatch(r'\d{4}-\d\d-\d\d', value):
            return date.fromisoformat(value)
        if value:
            self.errors.append(f'日期写成 2026-12-22 这样，现在是 {value}')
        return date.today()

    def image(self, src, label):
        """The file's size in CSS pixels; screenshots are taken at 2x. A video has the size of its poster."""
        from PIL import Image

        if src.endswith('.mp4'):
            if not (self.folder / src).is_file():
                self.errors.append(f'视频 {src} 找不到，视频要放在 images/ 里')
            self.used.add(Path(src).name)
            return self.image(poster(src), f'视频 {src} 的封面')
        path = self.folder / src
        if not re.fullmatch(r'images/[\w.-]+', src) or path.suffix not in TYPES or not path.is_file():
            self.errors.append(f'{label} {src} 找不到，图片要放在 images/ 里')
            return None
        self.used.add(path.name)
        with Image.open(path) as image:
            return round(image.width / 2), round(image.height / 2)

    def read_marks(self):
        """The marked figures by the names of their pictures, their CSS, and the letters written on them."""
        from PIL import Image

        if not (self.folder / 'marks.mjs').is_file():
            return {}, '', ''
        sizes = {}
        for path in (self.folder / 'images').glob('*.*'):
            if TYPES.get(path.suffix, '').startswith('image/'):
                with Image.open(path) as image:
                    sizes[path.name] = [image.width / 2, image.height / 2]
        run = subprocess.run(
            ['node', MARKS / 'render.mjs', self.folder],
            input=json.dumps({'base': self.href, 'images': sizes}),
            capture_output=True,
            text=True,
        )
        if run.returncode:
            self.errors.append(f'标注画不出来：{run.stderr.strip()}')
            return {}, '', ''
        drawn = json.loads(run.stdout)
        if missing := set(drawn['letters']) - set(LETTERS.read_text() if LETTERS.exists() else ''):
            self.errors.append(f'手写字体里没有「{"".join(sorted(missing))}」，加上 --font 再运行一次')
        return {tuple(each['images']): each['html'] for each in drawn['figures']}, drawn['css'], drawn['letters']

    def render(self, text):
        import markdown
        from markdown.extensions.toc import slugify_unicode

        body = markdown.markdown(
            text, extensions=['tables', 'fenced_code', 'toc'], extension_configs={'toc': {'slugify': slugify_unicode}}
        )
        body = re.sub(r'<p>((?:<img [^>]*>\s*)+)</p>', lambda m: self.figures(m[1]), body)
        if re.search(r'<img (?![^>]*loading=)', body):
            self.errors.append('有图片和文字写在同一段里，图片要自己占一段')
        return re.sub(
            r'<p>还没发布：(.*?)</p>', r'<p class="soon"><b>还没发布</b><span>\1</span></p>', body, flags=re.S
        )

    def figures(self, tags):
        """Images written in one paragraph stand side by side."""
        shots = []
        written = []
        for tag in re.findall(r'<img [^>]*>', tags):
            attrs = {key: unescape(value) for key, value in re.findall(r'(\w+)="([^"]*)"', tag)}
            written.append(attrs)
            if not attrs.get('alt'):
                self.errors.append(f'{attrs["src"]} 缺少替代文字')
            if size := self.image(attrs['src'], '图片'):
                shots.append((attrs, *size))
        if marked := self.marks.pop(tuple(Path(attrs['src']).name for attrs in written), None):
            self.errors += [f'{a["src"]} 的话写在图上（marks.mjs），去掉图注' for a in written if a.get('title')]
            return marked.replace('{{alt}}', escape('；'.join(attrs.get('alt', '') for attrs in written)))
        if len(shots) == 1:
            attrs, width, height = shots[0]
            kind = 'wide bleed' if width > WIDE else 'bleed' if width > COLUMN else ''
            return self.figure(attrs, width, height, kind)
        kind = 'phones' if all(width <= PHONE for _, width, _ in shots) else 'pair'
        parts = ''.join(self.figure(*shot, '') for shot in shots)
        return f'<figure class="wide"><div class="group {kind}">{parts}</div></figure>'

    def figure(self, attrs, width, height, kind):
        src = f'{self.href}/{escape(attrs["src"])}'
        video = src.endswith('.mp4')
        caption = escape(attrs.get('title', ''))
        caption = re.sub(r'^以前：', '<span class="when-tag">以前</span>', caption)
        caption = re.sub(r'^现在：', '<span class="when-tag now">现在</span>', caption)
        kind = kind or ('phone-shot' if width <= PHONE else '')
        img = (
            f'<img src="{poster(src) if video else src}" alt="{escape(attrs["alt"])}" width="{width}" '
            f'height="{height}" loading="lazy">'
        )
        # architecture.png with architecture.phone.png beside it: narrow screens get the second one
        tall = Path(attrs['src']).with_suffix('.phone.png')
        if (self.folder / tall).is_file() and (size := self.image(str(tall), '手机上的图')):
            img = (
                f'<picture><source media="(max-width: 760px)" srcset="{self.href}/{tall}" '
                f'width="{size[0]}" height="{size[1]}">{img}</picture>'
            )
        return (
            f'<figure class="{kind}"><a class="pic{" video" if video else ""}" href="{src}">'
            f'{img}{"<span>播放视频</span>" if video else ""}</a>'
            + (f'<figcaption>{caption}</figcaption>' if caption else '')
            + '</figure>'
        )


def marks_font():
    return (
        f'@font-face{{font-family:Yozai;src:url({data_uri(MARKS / "yozai.woff2", "font/woff2")}) format("woff2");'
        'font-display:swap}'
    )


def refresh_font(posts):
    """Cut the handwriting font down to the letters written on the pictures of these posts."""
    letters = ''.join(sorted(set(''.join(post.letters for post in posts))))
    with tempfile.TemporaryDirectory() as folder:
        whole = Path(folder) / 'yozai.ttf'
        urlretrieve(YOZAI, whole)
        if hashlib.sha256(whole.read_bytes()).hexdigest() != YOZAI_SHA256:
            sys.exit('下载的字体和登记的不一样')
        cut = ['pyftsubset', whole, f'--text={letters}', '--flavor=woff2', f'--output-file={MARKS / "yozai.woff2"}']
        subprocess.run(['uv', 'run', '--no-project', '--with', 'fonttools[woff]==4.61.1', *cut], check=True)
    LETTERS.write_text(letters)


def render_list(posts):
    items = []
    for post in posts:
        cover = f'<img class="cover" src="{post.cover}" alt="" width="1200" height="630">' if post.cover else ''
        items.append(
            f'<li class="post"><time datetime="{post.date}">{post.date}</time><i></i><a href="{post.href}">'
            f'<div class="words"><h2>{phrases(post.title)}</h2><p>{escape(post.summary)}</p></div>{cover}</a></li>'
        )
    return Template((SRC / 'list.html').read_text()).substitute(intro=phrases(INTRO_LINES), posts='\n'.join(items))


def render_article(post, older, newer, values):
    pager = [
        f'<a rel="{rel}" href="{target.href}"><small>{label}</small>{escape(target.plain_title)}</a>'
        for target, rel, label in [(older, 'prev', '上一篇'), (newer, 'next', '下一篇')]
        if target
    ]
    return Template((SRC / 'article.html').read_text()).substitute(
        title=phrases(post.title),
        summary=escape(post.summary),
        date=post.date,
        content=post.body,
        pager='\n'.join(pager),
        **values,
    )


def render_feed(posts):
    items = []
    for post in posts:
        day = datetime(post.date.year, post.date.month, post.date.day, tzinfo=timezone.utc)
        items.append(
            f'<item><title>{escape(post.plain_title)}</title><link>{ORIGIN}{post.href}</link>'
            f'<guid>{ORIGIN}{post.href}</guid><description>{escape(post.summary)}</description>'
            f'<pubDate>{format_datetime(day)}</pubDate></item>'
        )
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel>'
        f'<title>{NAME}</title><link>{ORIGIN}/blog/</link><description>{INTRO}</description>'
        f'<language>zh-CN</language>\n{"".join(items)}\n</channel></rss>\n'
    )


def render(posts):
    """Every text file under /blog/, by its name there."""
    values = {key: escape(value) for key, value in facts().items()}
    page = Template((SRC / 'page.html').read_text())
    frame = {'icon': data_uri(ICON, 'image/svg+xml'), **values}
    files = {
        'index.html': page.substitute(
            head_title=NAME,
            title=NAME,
            summary=INTRO,
            path='/blog/',
            image='/og.png',
            og_type='website',
            current='page',
            body_class='list',
            extra='',
            main=render_list(posts),
            **frame,
        ),
        'feed.xml': render_feed(posts),
        'blog.css': fonts_css()
        + '\n'.join(strip_css(path.read_text()) for path in (SITE / 'src/kit.css', SRC / 'blog.css')),
        'blog.js': (SRC / 'blog.js').read_text(),
    }
    if any(post.marks_css for post in posts):
        files['marks.js'] = (MARKS / 'marks.js').read_text()
    for index, post in enumerate(posts):
        extra = ''
        if post.marks_css:
            files[post.slug + '.css'] = '\n'.join([marks_font(), strip_css((MARKS / 'marks.css').read_text()), post.marks_css])
            extra = (
                f'<link rel="stylesheet" href="{post.href}.css">\n<script defer src="/blog/marks.js"></script>\n'
            )
        older = posts[index + 1] if index + 1 < len(posts) else None
        newer = posts[index - 1] if index else None
        title = escape(post.plain_title)
        files[post.slug + '.html'] = page.substitute(
            head_title=f'{title} · {NAME}',
            title=title,
            summary=escape(post.summary),
            path=post.href,
            image=post.cover or '/og.png',
            og_type='article',
            current='true',
            body_class='article',
            extra=extra,
            main=render_article(post, older, newer, values),
            **frame,
        )
    return files


def check(posts, files):
    errors = [f'{post.slug}：{error}' for post in posts for error in post.errors]
    refs = {name: References(html) for name, html in files.items() if name.endswith('.html')}
    redirects = (LANDING / 'publish/_redirects').read_text().splitlines()
    routes = {line.split()[0]: set() for line in redirects if line.strip()}
    routes |= {'/docs/' + p.stem: References(p.read_text()).ids for p in (LANDING / 'docs/html').glob('*.html')}
    routes |= {'/blog/' + name.removesuffix('.html'): refs[name].ids if name in refs else set() for name in files}
    routes |= {f'{post.href}/images/{name}': set() for post in posts for name in post.used}
    routes |= {
        '/': References((SITE / 'index.html').read_text()).ids,
        '/survey': References((LANDING / 'survey/src/index.html').read_text()).ids,
        '/docs/': routes['/docs/index'],
        '/blog/': refs['index.html'].ids,
    }
    for name, ref in refs.items():
        text = ''.join(ref.text)
        if '【待写' in text:
            errors.append(f'{name}：还有【待写】')
        if re.search('router', files[name], re.I):
            errors.append(f'{name}：禁止出现 Router')
        base = '/blog/' + name.removesuffix('.html').removesuffix('index')
        errors += [
            f'{name}：死链 {link}' for link in ref.links if not link.startswith('data:') and broken(link, base, routes)
        ]
    return errors


def load(folders):
    return sorted(map(Post, folders), key=lambda post: (post.date, post.slug), reverse=True)


def repository_posts():
    return [path.parent for path in POSTS.glob('*/index.md')]


def build():
    posts = load(repository_posts())
    if not posts:
        sys.exit('posts/ 里还没有文章')
    files = render(posts)
    if errors := check(posts, files):
        sys.exit('\n'.join(errors))
    OUT.mkdir(exist_ok=True)
    for old in OUT.iterdir():
        old.unlink()
    for name, text in files.items():
        (OUT / name).write_text(text)
    (OUT / '.source-hash').write_text(source_hash() + '\n')


class Preview(BaseHTTPRequestHandler):
    """Renders from the sources on every page request, with the security headers of the real site."""

    folders = []
    files = {}

    def route(self, path):
        if path.startswith('/blog/') and '/images/' in path:
            slug, _, name = path.removeprefix('/blog/').partition('/images/')
            folder = next((f for f in self.folders if f.name == slug), None)
            return (folder / 'images' / Path(name).name) if folder else None
        if path == '/':
            return SITE / 'index.html'
        return SITE / 'og.png' if path == '/og.png' else None

    def refresh(self):
        posts = load(self.folders)
        Preview.files = render(posts)
        for error in check(posts, Preview.files):
            print(error, flush=True)

    def do_GET(self):
        path = unquote(urlsplit(self.path).path)
        name = path.removeprefix('/blog/') or 'index.html'
        if path == '/blog' or path.startswith(('/docs', '/survey', '/install.sh', '/discord')):
            self.send_response(307)
            self.send_header('Location', '/blog/' if path == '/blog' else ORIGIN + path)
            self.end_headers()
            return
        if path.startswith('/blog/') and '/images/' not in path:
            if not self.files or not Path(name).suffix or name == 'index.html':
                self.refresh()
            name = name if Path(name).suffix else name + '.html'
            data = self.files.get(name, '').encode()
        else:
            file = self.route(path)
            name = file.name if file else ''
            data = file.read_bytes() if file and file.is_file() else b''
        if not data:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header('Content-Type', TYPES[Path(name).suffix])
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        if path.startswith('/blog/'):
            headers = (LANDING / 'publish/_headers').read_text()
            self.send_header(
                'Content-Security-Policy', re.search(r'^/blog/\*\n\s+Content-Security-Policy: (.*)', headers, re.M)[1]
            )
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(data)

    do_HEAD = do_GET

    def log_message(self, *args):
        pass


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--serve', nargs='?', type=int, const=0, help='预览，不写 html/')
    parser.add_argument('--post', type=Path, action='append', default=[], help='预览仓库外的草稿目录')
    parser.add_argument('--font', action='store_true', help='标注里用了新的字：下载手写字体，重新取要用的字')
    args = parser.parse_args()
    if args.font:
        refresh_font(load([*repository_posts(), *(path.resolve() for path in args.post)]))
    if args.serve is None:
        build()
    else:
        Preview.folders = repository_posts() + [path.resolve() for path in args.post]
        with ThreadingHTTPServer(('127.0.0.1', args.serve), Preview) as server:
            print(f'http://127.0.0.1:{server.server_port}/blog/', flush=True)
            server.serve_forever()
