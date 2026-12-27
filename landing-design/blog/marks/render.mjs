// build.py runs this for a post that has marks: node render.mjs <post folder>, with the pictures' sizes on stdin.
// Out comes the HTML of each figure, their CSS and the letters the font needs.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { figure } from './draw.mjs';

const folder = resolve(process.argv[2]);
const { base, images } = JSON.parse(readFileSync(0, 'utf8'));

/** A picture by its file name; at() finds an element of it by the name the screenshot gave it, in CSS pixels. */
function img(name) {
  if (!images[name]) throw Error(`images/${name} 找不到`);
  const [w, h] = images[name];
  const file = join(folder, 'spots', name.replace(/\.\w+$/, '.json'));
  const spots = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { items: [] };
  if (spots.width && (spots.width !== w * 2 || spots.height !== h * 2)) throw Error(`spots/ 里 ${name} 的坐标是按另一个尺寸的图写的`);
  const at = (what) => {
    const spot = spots.items.find((each) => each.name === what);
    if (!spot) throw Error(`spots/ 里 ${name} 没有「${what}」`);
    return [spot.x, spot.y, spot.w, spot.h].map((n) => n / 2);
  };
  return { src: `${base}/images/${name}`, w, h, at };
}

try {
  const { default: marks } = await import(pathToFileURL(join(folder, 'marks.mjs')).href);
  const figures = marks(img).map((spec) => ({ images: spec.images, ...figure({ ...spec, href: `${base}/images/${spec.images[0]}` }) }));
  const written = figures.flatMap(({ html }) => [...html.matchAll(/<text [^>]*>([^<]*)</g)].map((found) => found[1]));
  console.log(
    JSON.stringify({
      figures: figures.map(({ images, html }) => ({ images, html })),
      css: figures.map(({ css }) => css).join('\n'),
      letters: [...new Set(written.join(''))].sort().join(''),
    }),
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
