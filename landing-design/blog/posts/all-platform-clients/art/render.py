# /// script
# dependencies = ["pillow==12.0.0", "playwright"]
# ///
"""把封面和架构图导出到 ../images/。

    uv run landing-design/blog/posts/all-platform-clients/art/render.py [cover wide phone] [--out <目录>]

不写名字就全部重画。先在 apps/web 装好依赖（要用它的字体），用本机 Chrome 的 headless，不抢焦点。
"""

import argparse
import functools
import io
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from PIL import Image
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[4]
# 名字：页面、CSS 宽高、截图倍数、成图的像素宽（比截图小就缩下来，线条更细腻）、文件名
SHEETS = {
    'cover': ('cover.html', 1200, 630, 3, 1200, 'cover.png'),
    'wide': ('architecture.html', 1080, 660, 2, 2160, 'architecture.png'),
    'phone': ('architecture.html?phone', 390, 900, 3, 1170, 'architecture.phone.png'),
}


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args) -> None:
        pass


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument('names', nargs='*', choices=[*SHEETS, []])
    parser.add_argument('--out', type=Path, default=HERE.parent / 'images')
    args = parser.parse_args()
    server = ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=str(REPO)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{server.server_port}/{HERE.relative_to(REPO)}'
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome')
        for name in args.names or SHEETS:
            address, width, height, scale, pixels, file = SHEETS[name]
            page = browser.new_page(viewport={'width': width, 'height': height}, device_scale_factor=scale)
            page.on('pageerror', lambda error: print(error))
            page.goto(f'{base}/{address}')
            page.wait_for_selector('body[data-ready]')
            shot = Image.open(io.BytesIO(page.locator('.card').screenshot())).convert('RGB')
            if shot.width != pixels:
                shot = shot.resize((pixels, round(shot.height * pixels / shot.width)), Image.LANCZOS)
            args.out.mkdir(parents=True, exist_ok=True)
            shot.save(args.out / file, optimize=True)
            print(args.out / file, *shot.size)
            page.close()
        browser.close()
    server.shutdown()


if __name__ == '__main__':
    main()
