# /// script
# dependencies = ["playwright"]
# ///
"""拍各台设备屏幕上的画面，存成 shots/ 里的两张图，screens.js 再拼进封面和架构图。

产品的界面变了就重拍：把 shots.stories.tsx 复制成 apps/web/src/pages/BlogShots.stories.tsx，在 apps/web 里运行
`pnpm storybook -p <空闲端口>`，再在仓库根目录运行

    uv run landing-design/blog/posts/all-platform-clients/art/shots.py <端口>

拍完删掉复制过去的那一份，然后运行 render.py 重画。用本机 Chrome 的 headless，不抢焦点。
"""

import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

OUT = Path(__file__).resolve().parent / 'shots'
# 名字：故事、CSS 宽高、成图的像素宽
SHOTS = {
    'desktop': ('blog-shots--wide', 1120, 671, 2474),
    'phone': ('blog-shots--phone', 387, 797, 774),
}


def main() -> None:
    port = sys.argv[1]
    OUT.mkdir(exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(channel='chrome')
        for name, (story, width, height, pixels) in SHOTS.items():
            phone = name == 'phone'
            page = browser.new_page(
                viewport={'width': width, 'height': height},
                device_scale_factor=pixels / width,
                is_mobile=phone,
                has_touch=phone,
                timezone_id='Asia/Shanghai',
                locale='zh-CN',
            )
            page.clock.set_fixed_time('2026-12-03T08:36:00Z')
            page.on('pageerror', lambda error: print(error))
            page.goto(f'http://localhost:{port}/iframe.html?id={story}&viewMode=story&globals=theme:light')
            page.get_by_text('Issue 全文搜索').first.wait_for(timeout=10_000)
            page.wait_for_load_state('networkidle')
            page.wait_for_timeout(2000)  # 头像、字体和滚到底都停下来
            page.screenshot(path=str(OUT / f'{name}.png'))
            print(OUT / f'{name}.png', page.evaluate('[innerWidth, innerHeight]'))
            page.close()
        browser.close()


if __name__ == '__main__':
    main()
