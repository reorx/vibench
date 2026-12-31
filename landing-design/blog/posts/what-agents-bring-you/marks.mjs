// What each picture should make the reader look at, and the words written on it. How to write it: ../../README.md. Boxes are in the picture's own CSS pixels (half of the file's);
// lines and words are placed on the figure, which may be larger than the picture.
export default (img) => {
  const scaled = (n) => (...box) => box.map((each) => Math.round(each * n));
  const plan = scaled(1.122);
  const again = scaled(1.057);
  const M = 1080 / 1237;

  const video = { img: img('comparison.jpg'), at: [0, 0] };
  const two = img('02-two-places.png');
  const asked = img('06-worker-proposed.png');
  const panel = img('06-answer-panel.png');
  const page = img('03-plan-page.png');
  const spot = img('03-mark.png');
  const next = img('03-again.png');
  const blues = [140, 596, 777, 230];
  const both = img('03-review-together.png');
  const shelf = img('05-overview-shelved.png');
  const now = img('08-now-page.png');
  const made = img('09-result-page.png');
  const phones = ['04-phone-row.png', '04-phone-file.png', '04-phone-mark.png'].map(img);

  const Q1 = [36, 73, 450, 160];
  const Q1_PANEL = [16, 176, 448, 178];

  return [
    {
      id: 'video',
      images: ['comparison.mp4'],
      video: '播放视频，36 秒',
      wide: {
        w: 1080,
        h: 832,
        panes: [video],
      },
      phone: [
        {
          w: 354,
          h: 207,
          panes: [{ ...video, crop: [0, 200, 1080, 632], scale: 354 / 1080 }],
        },
      ],
    },

    {
      id: 'two',
      images: ['02-two-places.png'],
      wide: {
        w: 860,
        h: 736,
        panes: [{ img: two, at: [40, 5] }],
        says: [
          { shape: 'loop', box: two.at('去审阅'), lead: [[543, 250], [596, 240]], note: { at: [608, 248], text: '文件：打开来审' } },
          { shape: 'loop', box: two.at('去回答'), lead: [[543, 434], [596, 424]], note: { at: [608, 432], text: '问题：点开来答' } },
        ],
      },
      phone: [
        {
          w: 354,
          h: 272,
          type: 20,
          pen: 3.6,
          panes: [{ img: two, at: [0, 0], crop: [0, 82, 507, 386], scale: 354 / 507 }],
          says: [
            { shape: 'loop', box: two.at('去审阅'), pad: [6, 5], lead: [[284, 116], [246, 116]], bow: 0.1, note: { at: [110, 122], text: '文件：打开来审' } },
            { shape: 'loop', box: two.at('去回答'), pad: [6, 5], lead: [[284, 246], [246, 246]], bow: 0.1, note: { at: [110, 252], text: '问题：点开来答' } },
          ],
        },
        {
          w: 354,
          h: 128,
          panes: [{ img: two, at: [0, 0], crop: [0, 545, 507, 181], scale: 354 / 507 }],
        },
      ],
    },

    {
      id: 'flow',
      images: ['06-worker-proposed.png', '06-answer-panel.png'],
      words: 'Worker 写好题目；Coordinator 先和你定过的事对一遍，没定过的，原话发给你',
      wide: {
        w: 1080,
        h: 596,
        pen: 3.5,
        panes: [
          { img: asked, at: [18, 72], scale: 0.86, crop: [0, 0, 507, 582], kind: 'bare' },
          { img: panel, at: [626, 72], scale: 0.86, kind: 'bare' },
        ],
        says: [
          { ink: 'worker', tag: { at: [24, 36], text: 'Worker 写好题目', size: 27 } },
          { shape: 'frame', ink: 'worker', pane: 0, box: Q1, pad: 2, thick: 0.8 },
          { ink: 'coordinator', arrow: [[474, 212], [604, 212]], bow: -0.06, head: 15 },
          { shape: 'frame', ink: 'worker', pane: 1, box: Q1_PANEL, pad: 2, thick: 0.8 },
          { ink: 'coordinator', tag: { at: [632, 36], text: 'Coordinator 来问你', size: 27 } },
        ],
      },
      phone: [
        {
          w: 354,
          h: 612,
          type: 20,
          pen: 2.9,
          panes: [
            { img: asked, at: [14, 48], scale: 326 / 507, crop: [0, 0, 507, 240], kind: 'bare' },
            { img: panel, at: [14, 286], scale: 326 / 507, crop: [0, 74, 507, 486], kind: 'bare' },
          ],
          says: [
            { ink: 'worker', tag: { at: [16, 25], text: 'Worker 写好题目', size: 21 } },
            { shape: 'frame', ink: 'worker', pane: 0, box: Q1, pad: 0, thick: 0.8 },
            { ink: 'coordinator', arrow: [[176, 211], [176, 234]], bow: 0.01, head: 9 },
            { shape: 'frame', ink: 'worker', pane: 1, box: Q1_PANEL, pad: 0, thick: 0.8 },
            { ink: 'coordinator', tag: { at: [16, 264], text: 'Coordinator 来问你', size: 21 } },
          ],
        },
      ],
    },

    {
      id: 'plan',
      images: ['03-plan-page.png'],
      wide: {
        w: 1080,
        h: 1122,
        panes: [{ img: page, at: [0, 0] }],
        says: [
          { shape: 'brace', box: blues, pad: [6, -4], note: { at: [950, 688], text: '要你看的重点\n都标成蓝色', size: 19 } },
        ],
      },
      phone: [
        {
          w: 354,
          h: 115,
          panes: [{ img: page, at: [0, 0], crop: plan(126, 212, 706, 256), scale: 354 / 792 }],
        },
        {
          w: 354,
          h: 124,
          type: 20,
          pen: 3.6,
          panes: [{ img: page, at: [0, 0], crop: plan(126, 527, 480, 104), scale: 354 / 539 }],
          says: [{ shape: 'loop', box: page.at('要你看'), pad: [6, 5], lead: [[236, 62], [250, 90]], bow: -0.16, note: { at: [20, 110], text: '要你看的重点，都标成蓝色' } }],
        },
        {
          w: 354,
          h: 54,
          panes: [{ img: page, at: [0, 0], crop: plan(108, 946, 400, 54), scale: 354 / 449 }],
        },
      ],
    },

    {
      id: 'mark',
      images: ['03-mark.png'],
      wide: {
        w: 1080,
        h: 609,
        panes: [{ img: spot, at: [0, 0], scale: M }],
      },
      phone: [
        {
          w: 354,
          h: 247,
          panes: [{ img: spot, at: [0, 0], crop: [0, 257, 520, 362], scale: 354 / 520 }],
        },
        {
          w: 354,
          h: 244,
          panes: [{ img: spot, at: [0, 0], crop: [909, 401, 328, 226], scale: 354 / 328 }],
        },
      ],
    },

    {
      id: 'again',
      images: ['03-again.png'],
      wide: {
        w: 1080,
        h: 412,
        panes: [{ img: next, at: [0, 0] }],
        says: [
          { shape: 'loop', box: [168, 260, 294, 17], pad: [10, 8], lead: [[474, 268], [560, 262]], note: { at: [572, 270], text: '你的原话，贴在改动旁边' } },
        ],
      },
      phone: [
        {
          w: 354,
          h: 176,
          type: 20,
          pen: 3.6,
          panes: [{ img: next, at: [0, 0], crop: again(134, 192, 440, 158), scale: 354 / 465 }],
          says: [{ shape: 'loop', box: [168, 260, 294, 17], pad: [6, 5], lead: [[254, 58], [300, 132]], bow: -0.24, note: { at: [92, 158], text: '你的原话，贴在改动旁边' } }],
        },
      ],
    },

    {
      id: 'phones',
      images: ['04-phone-row.png', '04-phone-file.png', '04-phone-mark.png'],
      wide: {
        w: 1080,
        h: 708,
        panes: phones.map((each, i) => ({ img: each, at: [22 + i * 368, 0], scale: 300 / 387, kind: 'device' })),
        says: [
          { shape: 'loop', pane: 1, box: [10, 740, 367, 47], pad: [-2, 1], lead: [[476, 616], [464, 654]], bow: 0.2, note: { at: [418, 684], text: '四个按钮，拇指够得着' } },
          { shape: 'line', pane: 2, box: [128, 561, 118, 20], lead: [[954, 456], [1010, 652]], bow: -0.12, note: { at: [836, 684], text: '写一句，就说清了' } },
        ],
      },
      phone: [
        {
          w: 354,
          h: 221,
          panes: [{ img: phones[0], at: [0, 0], crop: [0, 556, 387, 241], scale: 354 / 387 }],
        },
        {
          w: 354,
          h: 262,
          type: 20,
          pen: 3.6,
          panes: [{ img: phones[1], at: [0, 0], crop: [0, 556, 387, 241], scale: 354 / 387 }],
          says: [{ shape: 'loop', box: [10, 740, 367, 47], pad: [-9, 1], lead: [[120, 214], [116, 232]], bow: 0.2, note: { at: [90, 252], text: '四个按钮，拇指够得着' } }],
        },
        {
          w: 354,
          h: 394,
          type: 20,
          pen: 3.6,
          panes: [{ img: phones[2], at: [0, 0], crop: [0, 368, 387, 429], scale: 354 / 387 }],
          says: [
            { shape: 'line', box: [128, 561, 118, 20], lead: [[200, 204], [208, 222]], bow: -0.1, note: { at: [150, 244], text: '写一句，就说清了' } },
          ],
        },
      ],
    },

    {
      id: 'together',
      images: ['03-review-together.png'],
      wide: {
        w: 1080,
        h: 744,
        panes: [{ img: both, at: [0, 46], scale: M, crop: [0, 0, 1237, 800] }],
        says: [
          { shape: 'loop', box: both.at('Send2份'), pad: [8, 7], lead: [[944, 54], [858, 24]], bow: 0.14, note: { at: [608, 28], text: '都处理完后，一起发走' } },
        ],
      },
      phone: [
        {
          w: 354,
          h: 30,
          panes: [{ img: both, at: [0, 0], crop: [10, 56, 574, 48], scale: 354 / 574 }],
        },
        {
          w: 354,
          h: 146,
          type: 20,
          pen: 3.6,
          panes: [{ img: both, at: [0, 0], crop: [860, 0, 377, 104], scale: 354 / 377 }],
          says: [
            { shape: 'loop', box: both.at('Send2份'), pad: [3, 5], lead: [[296, 52], [286, 108]], bow: -0.24, note: { at: [94, 130], text: '都处理完后，一起发走' } },
          ],
        },
      ],
    },

    {
      id: 'shelved',
      images: ['05-overview-shelved.png'],
      wide: {
        w: 780,
        h: 400,
        panes: [{ img: shelf, at: [40, 5] }],
        says: [
          { shape: 'brace', box: [17.5, 208.5, 456, 126], pad: [20, -2], note: { at: [564, 265], text: '等它的先停着，\n别的照常做' } },
        ],
      },
      phone: [
        {
          w: 354,
          h: 346,
          type: 20,
          pen: 3.6,
          panes: [{ img: shelf, at: [0, 0], scale: 354 / 491 }],
          says: [
            { shape: 'line', box: [66, 311, 190, 17], pad: 0, lead: [[128, 246], [116, 306]], bow: 0.12, note: { at: [50, 326], text: '等它的先停着，别的照常做' } },
          ],
        },
      ],
    },

    {
      id: 'result',
      images: ['08-now-page.png'],
      wide: {
        w: 1000,
        h: 712,
        panes: [{ img: now, at: [60, 5] }],
        says: [
          { shape: 'loop', box: [18, 213, 286, 21], pad: [17, 9], lead: [[392, 230], [448, 224]], note: { at: [458, 231], text: '没验到的，排在最前' } },
          { shape: 'brace', box: now.at('C1两张对比图'), pad: [22, 0], note: { at: [858, 408], text: '以前和现在\n对着看' } },
        ],
      },
      phone: [
        {
          w: 354,
          h: 92,
          type: 20,
          pen: 3.6,
          panes: [{ img: now, at: [6, 0], crop: [0, 200, 413, 48], scale: 354 / 420 }],
          says: [{ shape: 'loop', box: [18, 213, 286, 21], pad: [12, 7], lead: [[190, 36], [204, 58]], bow: -0.14, note: { at: [120, 78], text: '没验到的，排在最前' } }],
        },
        {
          w: 354,
          h: 380,
          type: 20,
          pen: 3.6,
          panes: [
            { img: now, at: [0, 0], crop: [38, 318, 349, 171], scale: 354 / 349 },
            { img: now, at: [0, 186], crop: [393, 318, 349, 156], scale: 354 / 349 },
          ],
          says: [{ shape: 'line', pane: 1, box: [396, 318, 24, 14], arrow: [[128, 360], [58, 346]], bow: 0.14, note: { at: [138, 368], text: '以前和现在，对着看' } }],
        },
      ],
    },

    {
      id: 'done',
      images: ['09-result-page.png'],
      wide: {
        w: 1080,
        h: 817,
        panes: [{ img: made, at: [0, 0] }],
        says: [
          { shape: 'loop', box: [245, 98, 154, 17], pad: [16, 7], lead: [[420, 108], [446, 112]], note: { at: [456, 118], text: '点开，对照当初的方案', size: 20 } },
        ],
      },
      phone: [
        {
          w: 354,
          h: 108,
          type: 20,
          pen: 3.6,
          panes: [{ img: made, at: [0, 0], crop: [10, 66, 480, 80], scale: 354 / 480 }],
          says: [{ shape: 'loop', box: [245, 98, 154, 17], pad: [12, 6], lead: [[232, 42], [222, 72]], bow: 0.16, note: { at: [104, 94], text: '点开，对照当初的方案' } }],
        },
        {
          w: 354,
          h: 83,
          panes: [{ img: made, at: [0, 0], crop: [140, 555, 500, 116], scale: 354 / 500 }],
        },
      ],
    },
  ];
};
