#!/usr/bin/env python3
"""生成落地页：python3 landing-design/site/build.py

读 src/ 的页面和 copy.toml 的文字，写出三个文件：
  index.html   正式页面，自带全部资源，直接用浏览器打开
  review.html  同一个页面，每段文字标出编号和想传达什么
  copy.md      全部文字的清单，交给润色的人

产品演示的样式直接读 apps/web 现在的 CSS（Coordinator 和 Deck），图标读 lucide-react，
字体读 @fontsource，所以产品的样子改了，重跑一次就跟上。需要先在仓库里装好依赖。
"""

import base64
import html
import json
import re
import tomllib
from pathlib import Path

HERE = Path(__file__).resolve().parent
WEB = HERE.parents[1] / 'apps' / 'web'
SRC = HERE / 'src'

PRODUCT_CSS = [
    'coordinator/coordinator.css',
    'coordinator/answer-panel.css',
    'coordinator/recap.css',
    'coordinator/worker-steps.css',
    'coordinator/mobile.css',
    'deck/deck.css',
    'deck/lists.css',
    'deck/issue-groups.css',
    'deck/start-composer.css',
]


def strip_css(text: str) -> str:
    text = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
    return re.sub(r'\s*\n\s*', '\n', text).strip()


def product_css() -> str:
    """只带演示用到的产品样式。单页没有 Tailwind 主题和 Radix 的弹层定位脚本。"""
    sheets = []
    for name in PRODUCT_CSS:
        path = WEB / 'src/features' / name
        css = strip_css(path.read_text())
        if name == 'coordinator/coordinator.css':
            ring = strip_css(path.with_name('working-ring.css').read_text())
            css = css.replace("@import './working-ring.css';", ring)
        sheets.append(css)

    theme = strip_css((WEB / 'src/index.css').read_text())
    fonts = re.findall(r'(?m)^--crd-(?:font|mono)\s*:[^;{}]+;', theme)
    # 共享控件用演示区的配色，弹层的可用范围以视口为限。
    defaults = """
.crd {
  --color-input: var(--conn);
  --color-card: var(--pop);
  --color-secondary: var(--fill);
  --color-danger-ink: var(--red);
  --color-muted-foreground: var(--text-2);
  --color-primary: var(--blue);
  --radix-popover-content-available-width: 100vw;
  --radix-popover-content-available-height: 100vh;
  --radix-dropdown-menu-content-available-width: 100vw;
  --radix-dropdown-menu-content-available-height: 100vh;
}
"""
    return '\n'.join([':root {', *fonts, '}', defaults, *sheets])


def check_css(css: str, script: str) -> None:
    """在写文件前检查拼好的样式。var(--name, fallback) 可以不声明 --name。"""
    if match := re.search(r'@import\b[^;]*', css, re.I):
        raise SystemExit(f'单页还有没嵌入的样式：{match[0]}')
    defined = set(re.findall(r'(?:^|[;{])\s*(--[\w-]+)\s*:', css))
    defined.update(re.findall(r"""\.setProperty\(\s*['"](--[\w-]+)['"]""", script))
    required = set(re.findall(r'\bvar\(\s*(--[\w-]+)\s*\)', css, re.I))
    if missing := sorted(required - defined):
        raise SystemExit(f'单页缺少 CSS 变量：{", ".join(missing)}')


def icon(name: str) -> str:
    source = (WEB / 'node_modules/lucide-react/dist/esm/icons' / f'{name}.mjs').read_text()
    body = source[source.index('node:') :]
    out = []
    for tag, attrs in re.findall(r'\[\s*"(\w+)",\s*\{(.*?)\}\s*\]', body, flags=re.S):
        pairs = re.findall(r'(\w+): "([^"]*)"', attrs)
        out.append(f'<{tag} ' + ' '.join(f'{k}="{v}"' for k, v in pairs if k != 'key') + '/>')
    return ''.join(out)


def data_uri(path: Path, mime: str) -> str:
    return f'data:{mime};base64,' + base64.b64encode(path.read_bytes()).decode()


def fonts_css() -> str:
    faces = [
        ('Overpass Variable', 'overpass/files/overpass-latin-wght-normal.woff2', '100 900'),
        ('Overpass Mono Variable', 'overpass-mono/files/overpass-mono-latin-wght-normal.woff2', '300 700'),
    ]
    return '\n'.join(
        f'@font-face{{font-family:"{name}";'
        f'src:url({data_uri(WEB / "node_modules/@fontsource-variable" / path, "font/woff2")}) format("woff2");'
        f'font-weight:{weight};font-display:swap}}'
        for name, path, weight in faces
    )


def plain(text: str) -> str:
    """标题里的 | 只标换行的地方。"""
    return text.replace('|', '')


def slots(facts: dict[str, str], copy: dict[str, dict[str, str]]) -> dict[str, str]:
    """静态文字里的 {词}：链接和命令在这里拼，答案先按建议填，访客选了再由脚本改。"""
    return {
        'releases': f'<a class="lnk-t" href="{facts["repo"]}/releases">GitHub Releases</a>',
        'command': f'<code class="mono">{facts["upgrade"]}</code>',
        'contact': f'<a class="lnk-t" href="{facts["contact"]}">{copy["install.contact"]["text"]}</a>',
        'discord': (
            f'<a class="lnk-t" href="{facts["discord"]}" target="_blank" rel="noopener">'
            f'{copy["install.copied.link"]["text"]}</a>'
        ),
        'agents': (
            '<button type="button" id="agents" aria-expanded="false" aria-controls="agents-note">'
            f'<span>{html.escape(copy["hero.agents"]["text"])}</span><sup aria-hidden="true">*</sup></button>'
        ),
        'q1': copy['demo.q1.big']['text'],
    }


def fill(text: str, values: dict[str, str]) -> str:
    """一段文字变成 HTML：| 分开的几截各自不拆行，长句的最后五个字不拆开，免得末行只剩一两个字。"""
    text = re.sub(r'\{(\w+)\}', lambda m: values.get(m[1], m[0]), html.escape(text, quote=False))
    if '|' not in text:
        return re.sub(r'(?<=.{20})([^<>&;]{5})$', r'<span class="end5">\1</span>', text)
    parts = [re.sub(r'\s+$', '&nbsp;', part) for part in text.split('|')]
    return ''.join(f'<span class="nb">{part}</span>' for part in parts)


def place(page: str, copy: dict[str, dict[str, str]], values: dict[str, str], review: bool) -> str:
    """<h2 copy="编号"></h2> 换成文字，校对页多带编号和意图。"""

    def one(m: re.Match[str]) -> str:
        key = m[1]
        entry = copy[key]
        label = f' data-k="{key}" data-intent="{html.escape(entry["intent"])}"' if review else ''
        text = entry['text']
        if key == 'hero.lead':
            # 首屏两句分别保护句尾，窄屏也不拆开「编成一队。」。
            first, stop, rest = text.partition('。')
            return f'{label}>{fill(first + stop, values)}{fill(rest, values)}</'
        return f'{label}>{fill(text, values)}</'

    return re.sub(r'\s+copy="([\w.]+)"\s*></', one, page)


def render(review: bool, copy: dict[str, dict[str, str]], facts: dict[str, str]) -> str:
    product = product_css()
    css = '\n'.join(
        [fonts_css(), product, *(strip_css((SRC / name).read_text()) for name in ('kit.css', 'page.css', 'hero.css'))]
    )
    script = ''.join((SRC / name).read_text() for name in ('kit.js', 'page.js', 'hero.js'))
    page = (SRC / 'index.html').read_text()
    names = sorted(set(re.findall(r"K\.lu\('([\w-]+)'", script)) | set(re.findall(r'data-lu="([\w-]+)"', page)))
    icons = json.dumps({name: icon(name) for name in names}, ensure_ascii=False)
    texts = json.dumps({key: plain(entry['text']) for key, entry in copy.items()}, ensure_ascii=False)
    head = f'const LUCIDE={icons};\nconst COPY={texts};\n'
    if review:
        css += '\n' + strip_css((SRC / 'review.css').read_text())
        script += (SRC / 'review.js').read_text()
    check_css(css, script)
    page = place(page, copy, slots(facts, copy), review)
    for key, value in {
        'css': css,
        'js': head + script,
        'scene': (SRC / 'dusk.svg').read_text().strip(),
        'icon': data_uri(WEB / 'public/icons/favicon.svg', 'image/svg+xml'),
        'title': plain(copy['meta.title']['text']),
        'description': plain(copy['meta.description']['text']),
        'image_alt': html.escape(plain(copy['meta.image_alt']['text'])),
        **facts,
    }.items():
        page = page.replace(f'[[{key}]]', value)
    left = re.findall(r'\[\[\w+\]\]|copy="[\w.]+"', page)
    if left:
        raise SystemExit(f'还有没填的位置：{left}')
    return page


def copy_groups(source: str) -> list[tuple[str, list[str]]]:
    """copy.toml 里 # ───── 名字 ───── 下面是哪几条。"""
    groups: list[tuple[str, list[str]]] = []
    for line in source.splitlines():
        if title := re.match(r'# ─+ (.+?) ─+$', line):
            groups.append((title[1], []))
        elif key := re.match(r'\["([\w.]+)"\]', line):
            groups[-1][1].append(key[1])
    return groups


def copy_md(source: str, copy: dict[str, dict[str, str]]) -> str:
    out = [
        '# 落地页文案清单',
        '',
        f'> 由 `landing-design/site/build.py` 从 `copy.toml` 生成，共 {len(copy)} 条，不要直接改这个文件。',
        '> 润色改 `copy.toml` 里的 `text`，再运行 `python3 landing-design/site/build.py`，页面和这份清单一起更新。',
        '> 对照位置：打开 `review.html`，页面上每段文字下面标着编号和想传达什么。',
        '',
        '- **守住「想传达什么」**，说法随便改。「不能变的」是事实或界面上的词。',
        '- 标题里的 ` | ` 是允许换行的地方，不会显示。改了标题，重新标一下。',
        '- `{大括号}` 里的词由页面填，要留着。',
        '- 「演示」几组是产品界面里的对话和记录，要像 Agent 和人真的会说的话；长度尽量别变，太长会被截断。',
        '- 界面文字写 Coordinator 和 Worker，不写 Router。产品自己的按钮和栏名（开工、等你处理、Workers……）不在这里，跟着产品走。',
        '',
    ]
    for title, keys in copy_groups(source):
        out += [f'## {title}', '', '| 编号 | 初稿 | 想传达什么 | 不能变的 |', '|---|---|---|---|']
        for key in keys:
            entry = copy[key]
            cells = [f'`{key}`', entry['text'], entry['intent'], entry.get('keep', '')]
            out.append('| ' + ' | '.join(cell.replace('|', '\\|') for cell in cells) + ' |')
        out.append('')
    return '\n'.join(out)


def build() -> None:
    source = (HERE / 'copy.toml').read_text()
    data = tomllib.loads(source)
    facts = data.pop('facts')
    files = {
        'index.html': render(False, data, facts),
        'review.html': render(True, data, facts),
        'copy.md': copy_md(source, data),
    }
    used = files['index.html'] + (SRC / 'index.html').read_text()
    for key in data:
        if not re.search(rf'copy="{re.escape(key)}"|T\(\W?{re.escape(key)}', used) and key not in DYNAMIC:
            print(f'没有用到：{key}')
    for name, text in files.items():
        (HERE / name).write_text(text)
        print(f'landing-design/site/{name}', f'{len(text.encode()) / 1024:.0f} KB')


# 由脚本拼出编号来取的，或者填进别的文字里的
DYNAMIC = {
    'meta.title',
    'meta.description',
    'meta.image_alt',
    'hero.agents',
    'install.contact',
    'install.copied.link',
    'night.1x',
    *(f'demo.{name}' for name in ('send2_yes', 'send2_no', 'd2_yes', 'd2_no', 'd3_fill', 'd3_skip')),
    *(f'demo.recap.done2_{name}' for name in ('fill', 'skip')),
    *(f'demo.talk.{name}' for name in ('reply', 'reply_any', 'more_reply')),
    *(f'demo.plan.{name}' for name in ('how1', 'how2', 'how3', 'ask1', 'ask2')),
    *(f'final.c.{name}' for name in ('syn_yes', 'syn_no', 'fill1', 'fill2', 'skip1', 'skip2')),
    *(f'final.n.{name}' for name in ('commits', 'away', 'workers', 'you')),
}


if __name__ == '__main__':
    build()
