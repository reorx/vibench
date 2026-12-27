"""Build only the public files."""

import json
import shutil
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
site = here.parent / 'site'
survey = here.parent / 'survey'
src = survey / 'src'
sys.dont_write_bytecode = True
sys.path.insert(0, str(here.parent))
from blog.build import published
from docs.build import OUT, source_hash

stamp = OUT / '.source-hash'
docs = ['docs.css', 'docs.js', *(p.stem + '.html' for p in (OUT.parent / 'pages').glob('*.md'))]
if not stamp.exists() or stamp.read_text().strip() != source_hash() or not all((OUT / name).is_file() for name in docs):
    sys.exit('文档缺失、过期或仍为 draft，请先运行 uv run landing-design/docs/build.py')

blog = published()
if blog is None:
    sys.exit('博客还没有文章或已过期：先运行 uv run landing-design/blog/build.py。没有文章时不能拼站，首页和文档的「博客」会点开空页')

sys.path.insert(0, str(site))
from build import fonts_css, strip_css

home = (site / 'index.html').read_text()
if 'href="/survey"' not in home or 'id="install"' not in home:
    sys.exit('Rebuild site/index.html with /survey and #install')
if 'og.png"' not in home or not (site / 'og.png').is_file():
    sys.exit('首页的分享图缺失：先运行 uv run landing-design/og/render.py b，再重新生成 site/index.html')
form = json.loads((survey / 'form.json').read_text())
del form['mail']  # Only the Worker needs the delivery templates.
del form['notices']
html = (src / 'index.html').read_text().replace('?v=VERSION', f'?v={form["version"]}')
css = fonts_css() + strip_css((site / 'src/kit.css').read_text() + '\n' + (src / 'page.css').read_text())
js = 'const form = ' + json.dumps(form, ensure_ascii=False) + ';\n' + (src / 'page.js').read_text() + '\n' + (src / 'status.js').read_text()
dist = here / 'dist'
if dist.exists():
    shutil.rmtree(dist)
dist.mkdir()
(dist / 'docs').mkdir()
for name in docs:
    shutil.copyfile(OUT / name, dist / 'docs' / name)
for name, file in blog.items():
    (dist / 'blog' / name).parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(file, dist / 'blog' / name)
(dist / 'index.html').write_text(home)
(dist / 'survey.html').write_text(html.replace('NOSCRIPT', form['copy']['noscript']['text']))
(dist / 'survey.css').write_text(css)
(dist / 'survey.js').write_text(js)
(dist / '404.html').write_text('<title>404</title>404')
shutil.copyfile(site / 'og.png', dist / 'og.png')  # 首页 og:image、twitter:image 指向的分享图
for name in ['_headers', '_redirects']:
    shutil.copyfile(here / name, dist / name)
