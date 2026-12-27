import { markWidth } from '@/lib/agent-picker.ts';

/**
 * A maker's mark: its own viewBox and one path, drawn in currentColor, and its box (its width is
 * `markWidth`'s, which the picker's cards are measured by). Anthropic's is as tall as the name's
 * capitals (0.7em in Overpass), OpenAI's round one and Antigravity's arch a little taller, all centred
 * on the capitals of the first line, which sit 0.167em above the middle of the line in Overpass:
 * `--logo-lift` says otherwise for another face (0.1em in Overpass Mono, the picker's cards).
 */
interface Mark {
  viewBox: string;
  d: string;
  /** Its height, in the name's em (its width is `markWidth`'s). */
  box: string;
  /** Floating, the top margin that centres it on the capitals of the first line. */
  lift: string;
}

/**
 * The marks of the agents' makers, Anthropic for Claude Code and OpenAI for Codex, and Antigravity's
 * own. The paths are `anthropic-icon.svg`, `openai-icon.svg` and the outline of `antigravity.svg` (the
 * one of https://antigravity.google/favicon.svg) of SVG Logos (https://github.com/gilbarbara/logos, as
 * Iconify's `logos` set has them), CC0-1.0, with their fill taken off so that they draw in
 * currentColor. The marks are Anthropic's, OpenAI's and Google's trademarks, their shapes unaltered and
 * in one colour only to say whose model a choice is (kb/docs/web/agent-config.md「怎么写」). Pi's is not a maker's: a
 * plain π drawn here, unlike Pi's own logo, to say that Pi runs the model, whoever made it.
 */
const MARKS: Record<string, Mark | undefined> = {
  claude: {
    viewBox: '0 0 256 176',
    box: 'h-[0.6875em]',
    lift: 'mt-[calc((1lh_-_0.6875em)/2_-_var(--logo-lift,0.167em))]',
    d: 'm147.487 0l70.081 175.78H256L185.919 0zM66.183 106.221l23.98-61.774l23.98 61.774zM70.07 0L0 175.78h39.18l14.33-36.914h73.308l14.328 36.914h39.179L110.255 0z',
  },
  codex: {
    viewBox: '0 0 256 260',
    box: 'h-[0.875em]',
    lift: 'mt-[calc((1lh_-_0.875em)/2_-_var(--logo-lift,0.167em))]',
    d: 'M239.184 106.203a64.72 64.72 0 0 0-5.576-53.103C219.452 28.459 191 15.784 163.213 21.74A65.586 65.586 0 0 0 52.096 45.22a64.72 64.72 0 0 0-43.23 31.36c-14.31 24.602-11.061 55.634 8.033 76.74a64.67 64.67 0 0 0 5.525 53.102c14.174 24.65 42.644 37.324 70.446 31.36a64.72 64.72 0 0 0 48.754 21.744c28.481.025 53.714-18.361 62.414-45.481a64.77 64.77 0 0 0 43.229-31.36c14.137-24.558 10.875-55.423-8.083-76.483m-97.56 136.338a48.4 48.4 0 0 1-31.105-11.255l1.535-.87l51.67-29.825a8.6 8.6 0 0 0 4.247-7.367v-72.85l21.845 12.636c.218.111.37.32.409.563v60.367c-.056 26.818-21.783 48.545-48.601 48.601M37.158 197.93a48.35 48.35 0 0 1-5.781-32.589l1.534.921l51.722 29.826a8.34 8.34 0 0 0 8.441 0l63.181-36.425v25.221a.87.87 0 0 1-.358.665l-52.335 30.184c-23.257 13.398-52.97 5.431-66.404-17.803M23.549 85.38a48.5 48.5 0 0 1 25.58-21.333v61.39a8.29 8.29 0 0 0 4.195 7.316l62.874 36.272l-21.845 12.636a.82.82 0 0 1-.767 0L41.353 151.53c-23.211-13.454-31.171-43.144-17.804-66.405zm179.466 41.695l-63.08-36.63L161.73 77.86a.82.82 0 0 1 .768 0l52.233 30.184a48.6 48.6 0 0 1-7.316 87.635v-61.391a8.54 8.54 0 0 0-4.4-7.213m21.742-32.69l-1.535-.922l-51.619-30.081a8.39 8.39 0 0 0-8.492 0L99.98 99.808V74.587a.72.72 0 0 1 .307-.665l52.233-30.133a48.652 48.652 0 0 1 72.236 50.391zM88.061 139.097l-21.845-12.585a.87.87 0 0 1-.41-.614V65.685a48.652 48.652 0 0 1 79.757-37.346l-1.535.87l-51.67 29.825a8.6 8.6 0 0 0-4.246 7.367zm11.868-25.58L128.067 97.3l28.188 16.218v32.434l-28.086 16.218l-28.188-16.218z',
  },
  agy: {
    viewBox: '0 1 24 22.125',
    box: 'h-[0.75em]',
    lift: 'mt-[calc((1lh_-_0.75em)/2_-_var(--logo-lift,0.167em))]',
    d: 'M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1S6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506c5.192-3.517 4.857-9.714 9.715-9.714s4.522 6.197 9.714 9.715',
  },
  pi: {
    viewBox: '1 0 22 20',
    box: 'h-[0.6875em]',
    lift: 'mt-[calc((1lh_-_0.6875em)/2_-_var(--logo-lift,0.167em))]',
    d: 'M1 0h22v4h-4.5v10.2c0 1.5.6 2 1.6 2 .8 0 1.5-.2 2.2-.6v3.5c-1 .6-2.2.9-3.6.9-2.9 0-4.4-1.7-4.4-5V4H9.7l-.9 16H4.6L5.5 4H1z',
  },
};

/** The mark alone, for a drawing that places it itself. */
export function providerMark(agent: string): Pick<Mark, 'viewBox' | 'd'> | undefined {
  return MARKS[agent];
}

/**
 * The mark of the agent's maker before a model's name, so a card or a row says whose model it is at
 * a glance: put it first inside the name's element. It takes the name's ink, faded with it when the
 * device lacks the model, and so follows the theme; its size follows the name's type, centred on the
 * first line. It floats rather than sitting in the line, so a name that wraps never leaves it alone
 * on the first line, and the lines after it have the full width. `inline`: an item of a centred flex
 * line instead, beside a name kept to one line (the phone's cards and list rows), raised as much
 * (`--logo-lift`) onto the capitals. For the eye only: the agent is in the label already. An agent
 * the web does not know has none.
 */
export function ProviderLogo({ agent, inline = false }: { agent: string; inline?: boolean }) {
  const mark = MARKS[agent];
  if (!mark) return null;
  return (
    <svg
      aria-hidden
      focusable="false"
      data-provider-logo={agent}
      viewBox={mark.viewBox}
      fill="currentColor"
      className={
        inline
          ? `relative top-[calc(-1*var(--logo-lift,0.167em))] shrink-0 ${mark.box}`
          : `float-left mr-[0.3em] ${mark.box} ${mark.lift}`
      }
      style={{ width: `${markWidth(agent)}em` }}
    >
      <path d={mark.d} />
    </svg>
  );
}
