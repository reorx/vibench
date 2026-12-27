# /// script
# requires-python = ">=3.11"
# dependencies = ["markdown==3.10.2"]
# ///
"""Build /docs. The publisher imports the fingerprint without Markdown."""

import argparse
import hashlib
import re
import sys
import tomllib
from dataclasses import dataclass
from html import escape
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from string import Template
from urllib.parse import unquote, urljoin, urlsplit

HERE = Path(__file__).resolve().parent
SITE = HERE.parent / 'site'
SRC = HERE / 'src'
OUT = HERE / 'html'
COMMANDS = HERE.parents[1] / 'apps/cli/src/admin/commands.ts'
# Client commands the pages may mention, from CLIENT_USAGE in apps/cli/src/client-args.ts, and `perf`
# (apps/cli/src/perf, runs in and outside a session, so it is in neither list of commands.ts).
CLIENT_COMMANDS = {'login', 'perf'}
sys.dont_write_bytecode = True
sys.path.insert(0, str(SITE))
from build import fonts_css, strip_css


def source_hash():
    digest = hashlib.sha256()
    for path in [
        HERE / 'build.py',
        *sorted(SRC.glob('*.*')),
        *sorted((HERE / 'pages').glob('*.md')),
        SITE / 'copy.toml',
        SITE / 'src/kit.css',
        SITE / 'build.py',
        COMMANDS,
    ]:
        digest.update(path.name.encode() + b'\0' + hashlib.sha256(path.read_bytes()).digest())
    digest.update(fonts_css().encode())
    return digest.hexdigest()


def url(slug):
    return '/docs/' + (slug if slug != 'index' else '')


@dataclass
class Page:
    file: Path
    title: str
    summary: str
    order: int
    group: str
    content: str
    toc: str

    @property
    def href(self):
        return url(self.file.stem)


def render_toc(tokens):
    items = []
    for h2 in tokens:
        if h2.get('level') == 2:
            items.append(f'<a href="#{escape(h2["id"])}">{escape(h2["name"])}</a>')
            for h3 in h2.get('children', []):
                if h3.get('level') == 3:
                    items.append(f'<a href="#{escape(h3["id"])}" class="sub">{escape(h3["name"])}</a>')
    if len(items) < 2:
        return ''
    links = '\n'.join(items)
    return (
        '<aside class="toc" aria-label="本页目录">\n'
        '  <button type="button" class="toc-toggle" aria-expanded="false" aria-controls="page-toc">'
        '<span class="toc-label">本页目录</span><span class="toc-current"></span></button>\n'
        f'  <nav id="page-toc" class="toc-nav">\n{links}\n  </nav>\n'
        '</aside>'
    )


def read_page(path, facts):
    import markdown
    from markdown.extensions.toc import slugify_unicode

    text = re.sub(r'<!--.*?-->', '', path.read_text(), flags=re.S)
    text = re.sub(r'\{(install|upgrade|repo)\}', lambda m: facts[m[1]], text)
    header = re.match(r'---\n(.*?)\n---[ \t]*\n', text, re.S)
    if not header:
        sys.exit(f'{path.name} 缺少 frontmatter')
    meta = {}
    for line in header[1].splitlines():
        key, _, value = line.partition(':')
        meta[key.strip()] = value.strip().strip('"\'')
    if not meta.get('title') or not meta.get('order', '').isdigit():
        sys.exit(f'{path.name} 需要 title 和数字 order')
    md = markdown.Markdown(
        extensions=['tables', 'fenced_code', 'toc'],
        extension_configs={'toc': {'slugify': slugify_unicode}},
    )
    body = md.convert(text[header.end() :])
    body = re.sub(r'(<a\b[^>]*?\bhref=")(?:\./)?([\w-]+)\.md(?=[?#"])', lambda m: m[1] + url(m[2]), body)
    return Page(
        path,
        escape(meta['title']),
        escape(meta.get('summary', '')),
        int(meta['order']),
        escape(meta.get('group', '')),
        body,
        render_toc(md.toc_tokens),
    )


def render(pages, template, facts):
    for index, page in enumerate(pages):
        nav = []
        group = ''
        for target in pages:
            if target.group != group:
                group = target.group
                nav.append(f'<strong>{group}</strong>')
            current = ' aria-current="page"' if target is page else ''
            nav.append(f'<a href="{target.href}"{current}>{target.title}</a>')
        pager = []
        for pos, label, rel in [(index - 1, '上一篇', 'prev'), (index + 1, '下一篇', 'next')]:
            if 0 <= pos < len(pages):
                target = pages[pos]
                pager.append(f'<a rel="{rel}" href="{target.href}"><small>{label}</small>{target.title}</a>')
        yield (
            page,
            template.substitute(
                title=page.title,
                summary=page.summary,
                repo=escape(facts['repo']),
                nav='\n'.join(nav),
                content=page.content,
                pager='\n'.join(pager),
                toc=page.toc,
                toc_class=' has-toc' if page.toc else '',
            ),
        )


class References(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.ids = set()
        self.links = []
        self.text = []
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        for key, value in attrs:
            if key == 'id':
                self.ids.add(value)
            if key in ('href', 'src'):
                self.links.append(value or '')

    def handle_data(self, data):
        self.text.append(data)


def broken(link, base, routes):
    target = urlsplit(urljoin('https://vibench.dev' + base, link))
    if target.hostname != 'vibench.dev':
        return False
    path = unquote(target.path)
    if path == '/docs':
        path += '/'
    return path not in routes or bool(target.fragment and unquote(target.fragment) not in routes[path])


def check(files, draft):
    commands = re.search(r'ADMIN_COMMANDS\s*=\s*\[(.*?)\]', COMMANDS.read_text(), re.S)[1]
    allowed = CLIENT_COMMANDS | set(re.findall(r"""['"]([\w-]+)['"]""", re.sub(r'//.*', '', commands)))
    refs = {p.href: References(html) for p, html in files}
    routes = {path: ref.ids for path, ref in refs.items()}
    routes.update(
        {
            '/': References((SITE / 'index.html').read_text()).ids,
            '/survey': References((HERE.parent / 'survey/src/index.html').read_text()).ids,
            '/blog/': set(),
            '/docs/docs.css': set(),
            '/docs/docs.js': set(),
        }
    )
    errors = []
    for page, html in files:
        ref = refs[page.href]
        prefix = page.file.name + '：'
        if '【待写' in html and not draft:
            errors.append(prefix + '还有【待写】')
        if re.search('router', html + ''.join(ref.text), re.I):
            errors.append(prefix + '禁止出现 Router')
        for link in ref.links:
            if broken(link, page.href, routes):
                errors.append(prefix + '死链 ' + link)
        for cmd in re.findall(r'(?<![a-zA-Z0-9_-])vibench[ \t]+([a-zA-Z0-9_][a-zA-Z0-9_-]*)', ''.join(ref.text)):
            if cmd not in allowed:
                errors.append(prefix + '未知命令 vibench ' + cmd)
    if errors:
        sys.exit('\n'.join(errors))


def build(draft):
    fingerprint = source_hash()
    copy = tomllib.loads((SITE / 'copy.toml').read_text())
    pages = sorted((read_page(p, copy['facts']) for p in (HERE / 'pages').glob('*.md')), key=lambda page: page.order)
    if not any(p.file.stem == 'index' for p in pages):
        sys.exit('缺少 pages/index.md')
    files = list(render(pages, Template((SRC / 'page.html').read_text()), copy['facts']))
    check(files, draft)
    OUT.mkdir(exist_ok=True)
    (OUT / '.source-hash').unlink(missing_ok=True)
    for old in OUT.glob('*.html'):
        old.unlink()
    for page, html in files:
        if draft:
            html = re.sub(r'【待写[^】<\n]*】?', r'<mark>\g<0></mark>', html)
        (OUT / page.file.with_suffix('.html').name).write_text(html)
    css = fonts_css() + strip_css((SITE / 'src/kit.css').read_text()) + '\n' + (SRC / 'docs.css').read_text()
    (OUT / 'docs.css').write_text(css)
    (OUT / 'docs.js').write_text((SRC / 'docs.js').read_text())
    (OUT / '.source-hash').write_text(('draft ' if draft else '') + fingerprint + '\n')


class Preview(BaseHTTPRequestHandler):
    def do_GET(self):
        path = urlsplit(self.path).path
        if path == '/docs':
            self.send_response(307)
            self.send_header('Location', '/docs/')
            self.end_headers()
            return
        routes = {url(f.stem): f for f in OUT.glob('*.html')}
        routes.update({'/docs/docs.css': OUT / 'docs.css', '/docs/docs.js': OUT / 'docs.js', '/': SITE / 'index.html'})
        if path not in routes:
            if path == '/survey':
                self.send_response(307)
                self.send_header('Location', 'https://vibench.dev/survey')
                self.end_headers()
                return
            self.send_error(404)
            return
        file = routes[path]
        data = file.read_bytes()
        self.send_response(200)
        self.send_header(
            'Content-Type',
            {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css'}[file.suffix] + '; charset=utf-8',
        )
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(data)

    do_HEAD = do_GET


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--draft', action='store_true')
    parser.add_argument('--serve', nargs='?', type=int, const=0)
    args = parser.parse_args()
    build(args.draft)
    if args.serve is not None:
        with ThreadingHTTPServer(('127.0.0.1', args.serve), Preview) as server:
            print(f'http://127.0.0.1:{server.server_port}/docs/', flush=True)
            server.serve_forever()
