import { afterEach, describe, expect, it, vi } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { ATTACHMENT_MAX_BYTES, ATTACHMENTS_PER_ISSUE } from '@vibench/connection/attachments';
import { ApiError } from '../src/lib/api/client.ts';
import {
  attachmentCount,
  attachmentRef,
  classifyPaste,
  descriptionParts,
  insertPlaceholders,
  longPaste,
  MESSAGE_PLACE,
  pastedFile,
  pickedAttachments,
  planAdditions,
  removePlaceholders,
  unreferenced,
  uploadFailure,
} from '../src/lib/attachments.ts';

// Issue attachments in the description (kb/plans/2026-11-04-issue-attachments.md): what a paste
// brings, which files can be added and under what names, where the placeholders go and how they
// leave, and how a description reads with them. The rules for names and placeholders are the
// server's, from @vibench/connection/attachments.

const file = (name: string, size = 10) => ({ name, size });
const paste = (types: string[], files: (File | string)[] = []) => ({
  types,
  files: files.map((file) => (typeof file === 'string' ? new File(['x'], file) : file)) as unknown as FileList,
});

// The types are what Chromium's paste event carried in the attachments walkthrough (W8, 2026-11-05), the
// clipboard written with the async clipboard API and pasted with the real shortcut: a screenshot
// (image/png) brings [Files], 复制图片 (image/png + text/html) [text/html, Files], a rich copy (text, html
// and an image) [text/plain, text/html, Files]; the image comes as image.png, re-encoded. Finder's file
// copy and Safari were not measured.
describe('粘贴：剪贴板里是文件还是文字', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('截图和浏览器复制的图片用粘贴时的本地时间，同一秒连续粘贴和一批多张都不重名', () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 15, 3, 2, 11) });
    const first = classifyPaste(paste(['Files'], ['image.png', 'image.png']));
    const next = classifyPaste(paste(['text/html', 'Files'], ['image.png']));
    vi.advanceTimersByTime(1000);
    const later = classifyPaste(paste(['Files'], ['image.png']));
    expect([...first, ...next, ...later].map((f) => f.name)).toEqual([
      'image-20261215-030211.png',
      'image-20261215-030211-2.png',
      'image-20261215-030211-3.png',
      'image-20261215-030212.png',
    ]);
    const taken = ['image.png', first[0]!.name];
    const plan = planAdditions(first, taken, taken.length, MESSAGE_PLACE);
    const names = plan.accepted.map((a) => a.name);
    expect(new Set([...taken, ...names]).size).toBe(4);
    expect(insertPlaceholders('![[image.png]]', { start: 14, end: 14 }, names).text).toBe(
      `![[image.png]]![[${names[0]}]]\n![[${names[1]}]]`,
    );
  });

  it('无扩展名的剪贴板图片按类型补扩展名，保留内容、类型和修改时间', async () => {
    vi.useFakeTimers({ now: new Date(2026, 0, 5, 13, 9, 8) });
    const jpeg = new File(['pixels'], 'image', { type: 'image/jpeg', lastModified: 123 });
    const webp = new File(['x'], '', { type: 'image/webp' });
    const files = classifyPaste(paste(['Files'], [jpeg, webp]));
    expect(files[0]!.name).toBe('image-20260105-130908.jpg');
    expect(files[1]!.name).toBe('image-20260105-130908-2.webp');
    expect(files[0]!.type).toBe(jpeg.type);
    expect(files[0]!.lastModified).toBe(jpeg.lastModified);
    expect(await files[0]!.text()).toBe('pixels');
  });

  it('保留自带的名字，包括 Finder 带文件名的粘贴、选择或拖入的 image.png', () => {
    const named = ['截图.png', 'image-2.jpg', 'image.txt', 'notes.txt'];
    expect(classifyPaste(paste(['Files'], named)).map((f) => f.name)).toEqual(named);
    const image = new File(['x'], 'image.png', { type: 'image/png' });
    expect(classifyPaste(paste(['text/plain', 'Files'], [image]))[0]).toBe(image);
    expect(planAdditions([image], [], 0).accepted[0]!.name).toBe('image.png');
  });

  it('任意多批同一时刻的粘贴都保留扩展名、互不重名', () => {
    vi.useFakeTimers({ now: new Date(2026, 3, 2, 10, 20, 30) });
    const batch = fc.array(fc.constantFrom('png', 'jpg', 'jpeg', 'gif', 'webp'), { minLength: 1, maxLength: 5 });
    fc.assert(
      fc.property(fc.array(batch, { minLength: 1, maxLength: 4 }), (batches) => {
        const sequence = { stamp: '', count: 0 };
        const names = batches.flatMap((extensions) => {
          const images = extensions.map((ext) => `image.${ext}`);
          return classifyPaste(paste(['Files'], images), sequence).map((f) => f.name);
        });
        expect(new Set(names).size).toBe(names.length);
        expect(names.every((name) => name.startsWith('image-20260402-102030'))).toBe(true);
        expect(names.map((name) => name.split('.').at(-1))).toEqual(batches.flat());
      }),
      { seed: 121505 },
    );
  });

  it.each([
    ['普通文字', ['text/plain'], []],
    ['Excel、Word 这类富文本（文字、html 和图片都有）', ['text/plain', 'text/html', 'Files'], ['image.png']],
  ])('%s：照常粘贴文字', (_label, types, files) => {
    expect(classifyPaste(paste(types, files))).toEqual([]);
  });
});

describe('「＋」选文件和拍照', () => {
  const iphone = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)', maxTouchPoints: 5 };
  const mac = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', maxTouchPoints: 0 };
  const photo = (name: string) => new File(['photo'], name, { type: 'image/jpeg', lastModified: 123 });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('iPhone 拍照和粘贴共用同一秒的序号，兼顾同批、连续添加与已有附件', async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 15, 4, 8, 6) });
    const camera = photo('image.jpg');
    const batch = pickedAttachments([camera, camera], iphone);
    const pasted = classifyPaste(paste(['Files'], [camera]));
    const next = pickedAttachments([photo('image.jpeg')], iphone);
    expect([...batch, ...pasted, ...next].map((f) => f.name)).toEqual([
      'image-20261215-040806.jpg',
      'image-20261215-040806-2.jpg',
      'image-20261215-040806-3.jpg',
      'image-20261215-040806-4.jpeg',
    ]);
    expect(batch[0]!.type).toBe(camera.type);
    expect(batch[0]!.lastModified).toBe(camera.lastModified);
    expect(await batch[0]!.text()).toBe('photo');
    const taken = ['image.jpg', 'image-20261215-040806.jpg'];
    const names = planAdditions(batch, taken, taken.length).accepted.map((a) => a.name);
    expect(new Set([...taken, ...names]).size).toBe(4);
  });

  it('只给 iOS 选择器的通用 JPEG 名加时间戳，保留明确文件名、其他类型和其他平台的文件', () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 15, 4, 9, 6) });
    const generic = photo('image.jpg');
    const png = new File(['x'], 'image.png', { type: 'image/png' });
    const mismatch = new File(['x'], 'image.jpg', { type: 'text/plain' });
    expect(pickedAttachments([generic], mac)[0]).toBe(generic);
    expect(pickedAttachments([generic], { userAgent: 'Android', maxTouchPoints: 5 })[0]).toBe(generic);
    for (const named of [photo('IMG_1234.JPG'), photo('我的 image.jpg'), photo('image-2.jpg'), png, mismatch]) {
      expect(pickedAttachments([named], iphone)[0]).toBe(named);
    }
    expect(pickedAttachments([generic], { ...mac, maxTouchPoints: 5 })[0]!.name).toBe('image-20261215-040906.jpg');
  });

  it('同秒任意批次只有通用名占用序号，明确命名的照片原样保留', () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 15, 4, 10, 6) });
    const name = fc.oneof(
      fc.constant('image.jpg'),
      fc.string().map((prefix) => `${prefix}-image.jpg`),
    );
    fc.assert(
      fc.property(fc.array(name, { minLength: 1, maxLength: 12 }), (names) => {
        const sequence = { stamp: '', count: 0 };
        const files = names.map(photo);
        const picked = pickedAttachments(files, iphone, sequence);
        let n = 0;
        files.forEach((file, i) => {
          if (file.name !== 'image.jpg') expect(picked[i]).toBe(file);
          else expect(picked[i]!.name).toBe(`image-20261215-041006${++n === 1 ? '' : `-${n}`}.jpg`);
        });
      }),
      { seed: 121510 },
    );
  });
});

describe('添加文件：名字、重名和上限', () => {
  it('名字按规则规整，与已有的和同一批的重名时在扩展名前加序号', () => {
    const plan = planAdditions([file('image.png'), file('image.png'), file('a/b.log')], ['image.png'], 1);
    expect(plan.accepted.map((a) => a.name)).toEqual(['image-2.png', 'image-3.png', 'a-b.log']);
    expect(plan.refused).toEqual([]);
  });

  it(`超过 16 MB 的不收，同一批其他的照常`, () => {
    const plan = planAdditions(
      [file('big.mov', ATTACHMENT_MAX_BYTES + 1), file('ok.png', ATTACHMENT_MAX_BYTES)],
      [],
      0,
    );
    expect(plan.accepted.map((a) => a.name)).toEqual(['ok.png']);
    expect(plan.refused).toEqual([{ file: file('big.mov', ATTACHMENT_MAX_BYTES + 1), reason: '超过 16 MB' }]);
  });

  it(`一个 Issue 最多 ${ATTACHMENTS_PER_ISSUE} 个：多出来的不收，并说明`, () => {
    const plan = planAdditions([file('a.png'), file('b.png'), file('c.png')], [], ATTACHMENTS_PER_ISSUE - 2);
    expect(plan.accepted.map((a) => a.name)).toEqual(['a.png', 'b.png']);
    expect(plan.refused).toEqual([{ file: file('c.png'), reason: `一个 Issue 最多 ${ATTACHMENTS_PER_ISSUE} 个附件` }]);
  });

  it(`对 Coordinator 说的一句话同样最多 ${ATTACHMENTS_PER_ISSUE} 个，说的是一句话`, () => {
    const plan = planAdditions([file('a.png'), file('b.png')], [], ATTACHMENTS_PER_ISSUE - 1, MESSAGE_PLACE);
    expect(plan.accepted.map((a) => a.name)).toEqual(['a.png']);
    expect(plan.refused).toEqual([{ file: file('b.png'), reason: `一句话最多 ${ATTACHMENTS_PER_ISSUE} 个附件` }]);
  });

  it('被拒的文件不占名字', () => {
    const plan = planAdditions([file('a.png', ATTACHMENT_MAX_BYTES + 1), file('a.png')], [], 0);
    expect(plan.accepted.map((a) => a.name)).toEqual(['a.png']);
  });

  it('「添加附件」旁的数量：有附件时写出有几个、最多几个，没有时不写', () => {
    expect(attachmentCount(0)).toBeUndefined();
    expect(attachmentCount(3)).toBe(`3 个附件，最多 ${ATTACHMENTS_PER_ISSUE} 个`);
  });
});

describe('插入占位符', () => {
  it('替换选中的文字，光标停在插入的内容后面', () => {
    expect(insertPlaceholders('看 这里 改', { start: 2, end: 4 }, ['a.png'])).toEqual({
      text: '看 ![[a.png]] 改',
      caret: 12,
    });
  });

  it('一次插入多个，每个一行', () => {
    expect(insertPlaceholders('', { start: 0, end: 0 }, ['a.png', 'b.log']).text).toBe('![[a.png]]\n![[b.log]]');
  });

  it('其余的文字原样，包括首尾空白', () => {
    expect(insertPlaceholders('  前\n后  ', { start: 4, end: 4 }, ['a.png']).text).toBe('  前\n![[a.png]]后  ');
  });
});

describe('删掉一个附件的占位符', () => {
  it('删掉每一处；整行只剩它时连同这一行删掉', () => {
    expect(removePlaceholders('看 ![[a.png]] 和 ![[a.png]]\n![[a.png]]\n![[b.png]]\n尾', 'a.png')).toBe(
      '看  和 \n![[b.png]]\n尾',
    );
  });

  it('只剩它的最后一行、第一行都连同换行删掉', () => {
    expect(removePlaceholders('前\n![[a.png]]', 'a.png')).toBe('前');
    expect(removePlaceholders('  ![[a.png]]  \n后', 'a.png')).toBe('后');
  });

  it('别的名字、大小写不同的、对不上附件的都不动', () => {
    const text = '![[A.png]] ![[a.png.bak]] ![[foo]]\n';
    expect(removePlaceholders(text, 'a.png')).toBe(text);
  });
});

describe('描述和附件的对应', () => {
  it('没在描述里出现的附件', () => {
    expect(unreferenced('看 ![[a.png]] ![[A.png]]', ['a.png', 'A.png', 'b.log'])).toEqual(['b.log']);
  });

  it('只读的描述：对得上的占位符成为附件，其余照原文', () => {
    expect(descriptionParts('  看 ![[a.png]] 和 ![[foo]]![[a.png]]\n', ['a.png'])).toEqual([
      { kind: 'text', text: '  看 ' },
      { kind: 'attachment', name: 'a.png' },
      { kind: 'text', text: ' 和 ![[foo]]' },
      { kind: 'attachment', name: 'a.png' },
      { kind: 'text', text: '\n' },
    ]);
    expect(descriptionParts('没有附件', [])).toEqual([{ kind: 'text', text: '没有附件' }]);
  });
});

describe('附件当作文件来看', () => {
  it('按它的文件读，存在 Server 上，不问设备，不是哪个产物的一版', () => {
    const attachment = {
      id: 'ii_1',
      fileId: 'fil_1',
      name: 'a.png',
      mime: 'image/png',
      size: 3,
      width: 2,
      height: 1,
      createdAt: 't',
    };
    expect(attachmentRef(attachment)).toEqual({
      id: 'fil_1',
      name: 'a.png',
      mime: 'image/png',
      size: 3,
      stored: true,
      deviceId: null,
      path: null,
      artifact: null,
    });
  });
});

// The caller's uploads not saved on an issue yet are capped (429 upload_limit, API 62): a browser's
// count too, and a tile taken out of the form still holds its upload until it expires.
describe('上传失败时附件上写什么', () => {
  it('暂存额度满了：说是没保存的附件太多，删掉的也算，保存 Issue 或过一天再加', () => {
    const limit = new ApiError(
      429,
      'upload_limit',
      '暂存附件最多 40 个、共 320 MiB。保存 Issue 绑定附件后可继续上传，未绑定的附件暂存 24 小时。',
    );
    expect(uploadFailure(limit)).toBe('传过还没保存的附件太多（删掉的也算），保存 Issue 后再加，或过一天再试');
  });

  it('对 Coordinator 说的话：说的是还没发出、发出后再加', () => {
    const limit = new ApiError(429, 'upload_limit', '暂存附件最多 40 个');
    expect(uploadFailure(limit, MESSAGE_PLACE)).toBe('传过还没发出的附件太多（删掉的也算），发出后再加，或过一天再试');
  });

  it('别的失败照 Server 或浏览器说的', () => {
    expect(uploadFailure(new ApiError(413, 'request_too_large', '请求体太大'))).toBe('请求体太大');
    expect(uploadFailure(new Error('连不上 Server'))).toBe('连不上 Server');
    expect(uploadFailure('boom')).toBe('boom');
  });
});

// kb/plans/2026-12-25-long-paste/index.md「什么时候问」: 1000 characters (code points) or 20 lines.
describe('粘贴长文字：什么时候问，存成什么文件', () => {
  const text = (value: string) => ({ getData: (type: string) => (type === 'text/plain' ? value : '<b>rich</b>') });
  const asked = (value: string, held = 0) => longPaste(text(value), held);
  const lines = (count: number) => Array.from({ length: count }, (_, n) => `${n}`).join('\n');

  afterEach(() => {
    vi.useRealTimers();
  });

  it('满 1000 字或满 20 行才问，末尾的空行不算行，字数按码点数', () => {
    expect(asked('')).toBeNull();
    expect(asked('字'.repeat(999))).toBeNull();
    expect(asked('字'.repeat(1000))).toEqual({ text: '字'.repeat(1000), lines: 1, chars: 1000 });
    expect(asked('🦊'.repeat(999))).toBeNull();
    expect(asked('🦊'.repeat(1000))).toMatchObject({ chars: 1000 });
    expect(asked(lines(19))).toBeNull();
    expect(asked(`${lines(19)}\n\n \n`)).toBeNull();
    expect(asked(`${lines(20)}\n\n`)).toMatchObject({ lines: 20 });
  });

  it('换行和输入框里的一样；带格式的内容按其中的纯文字算', () => {
    expect(asked(lines(20).replaceAll('\n', '\r\n'))).toEqual({ text: lines(20), lines: 20, chars: lines(20).length });
    expect(asked(lines(20).replaceAll('\n', '\r'))).toMatchObject({ text: lines(20) });
    expect(asked('短')).toBeNull();
  });

  it('附件放不下时不问：已经满了，或者这段文字比一个附件能有的还大', () => {
    const long = lines(20);
    expect(asked(long, ATTACHMENTS_PER_ISSUE - 1)).not.toBeNull();
    expect(asked(long, ATTACHMENTS_PER_ISSUE)).toBeNull();
    expect(asked('a'.repeat(ATTACHMENT_MAX_BYTES))).not.toBeNull();
    expect(asked('a'.repeat(ATTACHMENT_MAX_BYTES + 1))).toBeNull();
    expect(asked('字'.repeat(ATTACHMENT_MAX_BYTES / 3 + 1))).toBeNull();
  });

  it('存成 txt，名字是粘贴的时间，同一秒的加序号，和截图各数各的', () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 25, 17, 33, 8) });
    const names = [pastedFile('a'), pastedFile('b')].map((f) => f.name);
    const shot = classifyPaste(paste(['Files'], ['image.png']));
    vi.advanceTimersByTime(1000);
    const later = pastedFile('c');
    expect([...names, shot[0]!.name, later.name]).toEqual([
      'paste-20261225-173308.txt',
      'paste-20261225-173308-2.txt',
      'image-20261225-173308.png',
      'paste-20261225-173309.txt',
    ]);
    expect(later.type).toBe('text/plain');
  });

  it('文件里的文字和粘贴的一字不差，只有换行统一成 \\n', async () => {
    const piece = fc.constantFrom('字', '🦊', 'e\u0301', '\r\n', '\r', '\n', '\t', ' ', '\u2028', '![[a.png]]', '$&');
    await fc.assert(
      fc.asyncProperty(fc.array(piece, { minLength: 1, maxLength: 30 }), async (pieces) => {
        const pasted = pieces.join('').repeat(40) + '尾'.repeat(1000);
        const held = longPaste(text(pasted), 0)!;
        expect(held.text).toBe(pasted.replace(/\r\n/g, '\n').replace(/\r/g, '\n'));
        expect(held.chars).toBe([...held.text].length);
        expect(await pastedFile(held.text).text()).toBe(held.text);
      }),
      { seed: 122501, numRuns: 100 },
    );
  });
});
