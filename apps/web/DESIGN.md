---
name: Vibench
description: A remote signal box for the Claude Code and Codex sessions running on your own Mac.
---

# Design System: Vibench

## Overview

**Creative North Star: "The Signal Box"**

Vibench is a railway signal-box panel with the train register lying on the desk beside it. The chrome is the interlocking panel: pale gray-green enamel, paper label plates lettered in ink, small black engraved marks for numbers and names, round indication lamps, square push buttons that sink when pressed. A session's timeline is the register: white ruled paper, one vertical track through every entry, a ruled time column on the right. While the agent works, the track to the newest entry is lit blue and a pulse of current travels down it.

State is signalling, not decoration. Every state is a lamp with one meaning on every page, and the panel stays calm until the user is needed: enamel, paper and ink carry the structure; colour arrives only as lamps and square signal marks, the red of a fault, the amber of a caution and the frame of 待你处理 in its category's colour. Black is rationed like colour: it fills only the small engraved marks, never what is chosen, a button or a status. Density is an instrument's, not a feed's. By night the panel turns blue-black and the lit lamps glow.

This file holds what the code does not say in one place: what each token is for, the type scale, the breakpoints, the shape and depth vocabularies, the shared components and the rules every page follows. How a part looks is its code; what a page shows and how it behaves is `kb/docs/web/`.

## Colors

A low-chroma gray-green and blue-green enamel family carries all structure; six signal hues carry all state. Values are OKLCH custom properties in `src/index.css`, day on `:root`, night under `:root[data-theme='dark']`. Use the tokens (`bg-card`, `text-muted-foreground`), never literal colours, so night follows on its own.

| Token | Name | For |
|---|---|---|
| `plate` / `plate-ink` | Engraving Black / Plate Ink | the small engraved marks alone: an ordinal (`VersionMark`, a question's or an annotation's number, the sidebar's count), the user's marker on the register and in the activity, the account's initial, the wordmark; and the holder's block on the queue strip, the one mark that is an issue rather than a number. Never what is chosen, a button or a status plate (The Black Is Rationed Rule) |
| `action` / `action-ink` | Deep Enamel / Action Ink | the primary button's face and its lettering, nothing else (shadcn's `primary` aliases them) |
| `pressed` | Pressed Enamel | the ground of what is chosen or held down: the chosen segment or tab, the latch while on, a held key, a checked box. Always under an ink rim (The Chosen Is Pressed Rule) |
| `lamp-white` | Route-Set White | a draft, idle (the process is there and nothing waits on you), Agent 已就绪, 会话已恢复, a message delivered |
| `lamp-off` | Unlit | stopped, gone, cancelled, offline, a usage limit the server will continue by itself, a finished call, a turn you interrupted |
| `danger` | Danger Red | the edge (mixed 45% into transparency) of fault boxes, an undelivered message and the composer in a fault |
| `danger-fill` | Danger Fill | red under white lettering: only the 打断 button and the 出错 plate |
| `danger-ground` / `danger-ink` | Fault Ground / Fault Ink | fault boxes, an undelivered message, the whole composer in a fault |
| `destructive` | Field Error Red | only an invalid field's border and ring |
| `caution-ground` / `caution-ink` | Caution Ground / Caution Ink | what the user should know that is not a fault; its edge is `hand` |
| `hand` | Hand Amber | where the user puts a hand: the caret, the selection, plan annotations, a caution's edge, a board column that takes a drop. Not a signal: it stays when the signal colours change |
| `plate-amber` | Plate Amber | the amber plate (a device 未登录 or 不就绪) |
| `ring` | Signal Focus Amber | focus rings and a focused field's border |
| `background` | Panel Enamel | the page ground, the top bar, the gaps between register sheets |
| `desk` | Desk Enamel | the composer, the main session's bar, action strips, save bars |
| `panel-edge` | Panel Seam | the seams of bars, cards and sheets, and between panes |
| `card` | Register Paper | register sheets, list cards, fields, menus, previews |
| `rule` | Register Rule | the rule between register lines and list rows, markdown rules |
| `track` | Track Grey | the track line, the prose node, the white lamp's rim |
| `foreground` / `muted-foreground` | Ink / Faded Ink | primary text / system lines, hints, times, counts, paths, second lines |
| `secondary` | Pressed Paper | the secondary button's face, the user-message tint, row hover, code and detail blocks |
| `muted` | Worn Enamel | skeletons, inline code |
| `accent` | Touched Enamel | hover of secondary and ghost buttons, pressed rows, a pending request's tint, the selected card |
| `input` | Field Rim | the borders of fields and secondary buttons, dashed empty states, link underlines |
| `border` | Default Border | the global fallback, rarely seen |

### Signal colours
State colour comes in three layers, so a page says what it means and never which hue:
- **Palette** `--hue-<hue>-<use>`: twelve hues (red, orange, amber, yellow, lime, green, teal, blue, indigo, purple, pink, grey), each in four uses: `lamp` (a lit lamp, a band, a mark's fill), `edge` (a frame), `ground` (the tint under text), `ink` (text on that ground). Every value has a day and a night form (`-light`, `-dark`).
- **Assignment** `--sig-<slot>-<use>`: which hue each meaning takes (`DEFAULT_SCHEME` in `lib/signal-scheme.ts`, mirrored in `index.css`; the test `test/signal-scheme.test.ts` keeps the two equal). The account's appearance (a preset and the slots the user repainted, chosen on the 外观 page) is laid over it as CSS by `schemeCss`; with the default it adds nothing.
- **Slot class** `.sig-<slot>` (`slotClass(slot)`): sets `--s-lamp`, `--s-edge`, `--s-ground`, `--s-ink` for everything inside it, painted with `bg-s-lamp`, `border-s-edge`, `bg-s-ground`, `text-s-ink`. `.sig-neutral` is the grey of what the web does not know.

| Slot | Default | For |
|---|---|---|
| `work` | blue | the agent working, starting or reporting, a call running, a message sending; the current on the live track; herdr working |
| `ask` | amber | waiting for your answer or approval (the question, plan and permission in the timeline, an older session that asks); the issues that wait on you counted together (the 轮到你 tab's lamp, the 轮到你 readout, 在等你); an issue that waits for a reason the web does not know; herdr's waiting agents and group |
| `done` | green | completed (a turn, an accepted issue), a device online, herdr done |
| `fault` | red | a fault: an error, a send or a start that failed, a session that failed; an issue in error that no longer waits on you (shelved) |
| `cat-fault` / `cat-decide` / `cat-stopped` / `cat-wrapup` | red / amber / yellow / green | the categories of 待你处理 (出了问题, 要你决定, 停下来了, 可以收尾): its frame, its square mark, the chips and lines that lead back to it; and the round lamp of an issue that waits on you and of its main session (`Lamp tone="cat-<category>"`, The Waiting Lamp Rule) |
| `wf-backlog` … `wf-cancelled` | grey dashed, grey ring, blue, amber, green, green check, grey cross | the square mark of a workflow state, by the column's type, never its name |
| `verdict-pass` / `verdict-fail` / `verdict-needs-user` | green / red / amber | a verdict tag's band, rim and lettering |

The Default column is the 信号楼 preset. 色弱友好 paints `work` and `wf-in-progress` teal and `done`, `cat-wrapup`, `wf-to-merge`, `wf-done`, `verdict-pass` blue; 高对比 keeps the hues and draws them stronger (a 待你处理 frame edged in its lamp colour, its text deeper). The presets live in `PRESETS` (`lib/signal-scheme.ts`).

### Named Rules
**The Meaning Stays Rule.** The colours can change, the meanings cannot: the user may give any slot another hue (a lamp never grey; idle white and unlit off never change) and may move a reason to another category, but a slot always says the same thing. So new code picks a slot (`slotClass`, `Lamp tone`, `SignalMark slot`, `useCategoryOf()`), never a hue or a `--hue-*` token, and never assumes that two slots look alike or apart: done and the 可以收尾 frame are both green only by default. Only the 外观 page's swatches name hues.

**The One Meaning Rule.** A signal slot means the same thing on every page: blue is the agent working, amber is waiting for your answer or approval, an issue that waits on you is the colour of its reason's category, green is completed or online, red is a fault, white is a draft, idle or ready, unlit is stopped, gone, cancelled or a turn you interrupted. Code names the slot (`sig-ask`, `Lamp tone="ask"`), never the hue: which hue a meaning takes is decided once, in the assignment layer.

**The Waiting Lamp Rule.** (2026-11-11) The lamp of an issue that waits on you, and of its main session, is lit in the category of why it waits, so that the lamp and 待你处理 say the same: by default 回合结束 and 等待额度 yellow, 提问 and plan amber, 出错 red, 可以收尾 green, and a reason the user moved to another category on the 外观 page follows it. The words beside the lamp stay. While the agent is at work the lamp is `work` and breathes, whatever waits. Without anything waiting the lamps are as before: at work blue, a draft or an idle process white, ended, cancelled and interrupted unlit. A reason the web does not know keeps `ask`, never the neutral grey, which cannot be told from unlit. The lamps that count waiting issues (the 轮到你 tab, the readout, 在等你) and the lamps of the requests themselves (the question, plan and permission in the timeline) stay `ask`. Code: `attentionLamp` (`lib/attention.ts`), `issueLamp` (`components/issue-state.tsx`), `sessionRowLamp` and `mainSessionStanding` (`lib/session-card.ts`), each given `useCategoryOf()`.

**The Category Frame Rule.** 待你处理 is framed in the colour of its reason's category: 出了问题 red, 要你决定 amber, 停下来了 yellow, 可以收尾 green, a reason the web does not know neutral grey. Edge and the reason's text come from that one slot, and the mark in its label is a square of it. Label and sheet are plain paper (2026-11-11): the slot's ground tints only what the Reporter said inside, its conclusion and the items to confirm, in a box of its own with a softer edge, so that it reads apart from claude's last words, which stand on the sheet with no frame, right under the box. Every task that shows the end of a turn lays it out in that order, the verdict of a verification included (2026-11-12): the box, then claude's words, then the report and the files; folded past a screenful they fade out above a light button the width of the sheet, 展开全文（N 字）. The frame is not a lamp: never round, never a glow. Only 待你处理, what leads back to it (the header's block navigation while it reads 待你处理, the activity's waiting line, the home page's reason) and the lamp of the issue that waits (The Waiting Lamp Rule) wear a category's colour, and which category a reason falls in comes from `useCategoryOf()` (`app/signal-scheme.ts`), never from a component reading the reason.

**The Lamps Are Not Ornaments Rule.** A lamp shows only the state of a session, an issue's agent or a device, or a fault. A caution gets an icon (TriangleAlert, Unplug), never a lamp; what sorts things (a category, a workflow state) gets a square `SignalMark`, never a lamp (the lamp of an issue that waits borrows its category's colour, but still shows that issue's state); and the hand amber of the caret, the selection, the focus ring and the annotations never takes a lamp's shape. The home page's readouts are the one key: their lamp names what the readout counts (等你, 工作中, online), so it stays lit in that meaning whatever the number, 0 included, and never goes unlit or white; the number says how many, and only the working lamp breathes, while any is at work. A readout that counts no state (今天结束) has no lamp.

**The Red Is Danger Rule.** Red is only for faults: the fault lamp, the `danger` edges and the grounds of faults, the 出了问题 frame, and `danger-fill` under the white lettering of 打断 and 出错. A stop you set is not a fault: a turn you interrupted has an unlit lamp and plain ink. Red is never emphasis, a count, brand colour or a destructive action (removing a device, deleting a passkey, disconnecting a host are not red), and the lamp red is never a surface under text. A usage limit is not a fault either: no red, no fault box. One verdict borrows red: the tag of a verdict that did not pass has a red band, rim and lettering (green when it passed, amber when it waits for you); the band itself carries no lettering.

**The Chosen Is Pressed Rule.** (2026-11-11) What is chosen is pressed in, never filled dark: `pressed` enamel under ink lettering, a 1px ink rim inside its edge and a shallow shadow under its top edge (the `pressed-in` utility); the lettering keeps its weight, so nothing moves. It is the one look of whatever is chosen in a strip or toggles in place: a segment, a tab, the latch while on, a held key. A checked box is the same in small: pressed ground, a 2px ink rim, an ink check. A chosen option keeps its face and takes the ink rim alone (a question's option, a swatch), so nothing in it moves. A row of cards to choose one from (the initial session's kinds, the agent picker's preset cards) takes the `accent` ground under the ink rim and a 1px ink rim inside it, the same in both, and no hover tint on the chosen one. The tint alone is too faint to tell the chosen from the rest, so the ink rim is never left off; by night the ground is a lighter enamel and the rim the light ink.

**The Black Is Rationed Rule.** (2026-11-11) What is chosen, the way forward and a status each have a look of their own, and none borrows another's: the chosen is pressed in, the way forward is the deep-enamel button, one to a place, and a status is a paper plate with an ink rim. Engraving black fills only marks about 20px high, and the wordmark. So on a calm page the strongest thing is what waits for the user, not what is chosen or finished, and a button is never mistaken for a setting that is on.

## Typography

The Coordinator interface (every page outside `/v1`, the shared account, connection and device pages there too) is set in the system's own fonts; its greys, wrapping and document sizes are in `kb/docs/coordinator/ui/00-layout.md`「文字」. What follows is Signal Box's. `--font-sans` and `--font-mono` in `src/index.css` are the faces of the interface on screen (`--face-*`, by `<html data-palette>`), so a shared part never names a font.

Overpass for everything a person reads (PingFang SC or Noto Sans SC for Chinese), Overpass Mono for everything a machine printed. Hierarchy comes from weight (400, 600, 700) and plates, not size: the working ramp spans 11 to 17px. The scale is written inline in Tailwind classes, not as utilities, so this table is where it lives:

| Style | Spec | For |
|---|---|---|
| Title | 17px 700, tracking 0.01em | a page's own title, the largest type on a working screen |
| Body | 15px 400, line-height 1.625 | the user's words, questions, previews; at 700 row titles and the desk indication |
| Prose | 15px 400, line-height 1.7 | the agent's markdown (`Markdown.tsx`) |
| Note | 13px 400, line-height 1.625 | system lines, hints under fields, second lines, notices |
| Section heading | 14px 700, Faded Ink | a group on a page, with its count beside it |
| Label | 12px 700 | block and fact labels |
| Plate | 12px 700, line-height 1, tracking 0.08em | plate lettering |
| Field | 16px 400 | every input and textarea, so iOS never zooms |
| Code | mono 13px; 12px for paths, model names, raw errors | tool calls, paths, exit codes |
| Time | mono 11px, tabular digits | the register's time column |

### Named Rules
**The No Display Type Rule.** No hero or headline sizes. Importance is carried by weight 700, a plate or a lamp, never by size past 17px.

**The Mono Is Machinery Rule.** Mono is only for what a machine printed: code, paths, tool, model and session names, times, durations, exit codes, raw error text. The agent's prose, the user's words and all UI copy are in the sans; measurements use tabular digits.

## Layout

Mobile first at 390px: one hand, the controls at the bottom. A page is one centred column (`Page`); the home page, the project list, a project's issue list and its board's toolbar, the prompts, the agents and the devices pages, the plan review and a prompt's page use the wider `WIDE_PAGE` (`<Page wide>`, with `<TopBar wide>`). The top bar spans the window by default (the way home is 8px from its left edge on every page); `VIBENCH_TOP_BAR=column` at build time makes it follow the page's width again. The Workbench and the issue page fill the window instead: panes side by side, each scrolling on its own, the window never scrolling.

| From | What changes |
|---|---|
| below 640px | the phone: a deeper page's trail is only the way up, the menu is a bottom sheet, the question card shows one question at a time, session rows take two lines |
| 640px | the full trail with 提示词 and Agents in the top bar; the menu drops as a card |
| 768px | the Workbench is offered (below it, a note and 回到首页) |
| 960px | the plan review sets its annotation column beside the plan |
| 1024px | the issue page's two columns, the home page's two columns, Workbench in the top bar; the Workbench's session pane stops being a drawer |
| 1280px | the Workbench's sidebar stops being a strip |

Touch targets are at least 40px, 44px for fields, large buttons and the send button. Sticky bottom bars add the bottom safe-area inset. Two actions sharing a bar split 1 : 1.4, the primary on the right.

### Named Rules
**The One Axis Rule.** One vertical track rules the whole register, the gaps between sheets included, and every entry hangs its node on it: a dot for the agent's prose, a black square for the user, a monospace `>` for tool calls (muted when finished, pulsing blue while running, red on error), a lamp for system lines, a lamp crossed by a bar of track for turn signals, a dashed circle for an entry the web does not know.

**The Thumb Reach Rule.** What the agent is doing now and everything done to a session (send, interrupt, resume, retry) live in the composer at the bottom of the session pane; what is done to the issue (start, edit, accept, end) is in the issue column's header. The top bar holds only where the page is on the left, and on the right the ways elsewhere: no back button, no status plate, no actions of the page. On a phone its right edge reads, from the outside in, the menu, the house and the ＋, in the same place on every page, within a one-handed thumb's reach. One exception to "no actions": the ＋ of a new issue, on the right of every top bar but the new issue page's (from 640px a labelled 新建 Issue button before a seam and 首页, Workbench, 项目), in the page's project or the one the picker leads with; a plain click writes it in place (the pinned window, or the quick sheet below 1024px).

## Elevation & Depth

Flat. Surfaces lie side by side, separated by 1px seams and rules, never floated: menus, popovers, sheets, the issue header and drag targets included. Depth exists only where the mechanics need it, and each component draws its own: a push button's lip that sinks when pressed, the latch pressed in, a recessed field, an unlit lamp's dead bulb, and lit lamps glowing at night.

The docked Issue window is an exception to Flat: it floats beside the reserved 40px right strip so the user can refer to another Issue while writing. Use a 1px `border-panel-edge`, no shadow, and keep its own title bar and scrolling content. It sits below menus and sheets (`z-40` versus `z-50`). Tooltip content uses the shared `ui/tooltip.tsx`: a near-square popover with a 1px seam and no shadow. Tooltip information must also be available on the trigger's accessible label and in the window; hover never owns information.

**The Mechanical Depth Rule.** No drop shadows, blur or glass. The only gradient is the current on the live track.

## Shapes

Near-square, 1px borders. 2px corners for plates, tags, small marks and checkboxes; 3px for buttons, toggles, fields and notices; 4px for cards, sheets, boxes and menus (`--radius-sm`, `--radius-md`, `--radius-lg`). A dashed 1px edge marks what is empty or unknown.

**The Round Means Signal Rule.** A circle on screen is a lamp or a track node. Everything else is a rectangle with 2 to 4px corners, the activity's marks of who did something and the square signal marks of categories and workflow states included. The one exception is the ⓘ of `EnumInfo` and `FieldLabel`: a line icon in faded ink, never filled and never in a signal colour, so it is not read as a lamp (2026-11-19).

## Components

What there is to build with and what each is for; how it looks is in its file. Paths are under `src/`.

### Shared parts (`components/`)
| Part | For |
|---|---|
| `Button` (`ui/button.tsx`) | push buttons: `default` (deep enamel, `action`) for the forward action of a place, `secondary`, `ghost` for the top bar, 取消 and 先不, `danger` only for 打断. A pending action renames itself (启动中…) instead of showing a spinner. A key that stays held (the terminal's Ctrl) is not a `default` button: it is pressed in |
| `Lamp` (`signals.tsx`) | the state of a session or a device, or a fault, by tone (`work`, `ask`, `done`, `fault`, `cat-<category>` for an issue that waits, `idle`, `off`); needs `label` when it stands without text. `swatch` is for the 外观 page's swatch sheet alone: the lamp takes its container's colour, not its slot's |
| `SignalMark` (`signals.tsx`) | a square in a slot's colour for what sorts things: 待你处理's category, a workflow state. Shapes `fill`, `dashed`, `ring`, `check`, `cross`; needs `label` when it stands without text; `swatch` as for `Lamp` |
| `CategoryFilter`, `CategoryTag` (`attention-filter.tsx`) | looking at one category of 待你处理. The strip: 全部, then the four categories, each its square and count (`compact` in the sidebar: square and count only), a category with none greyed. The tag: a row's reason in its category's ground, edge and ink after its square, pressed to look at that category alone and outlined in its ink while it is looked at; a reason the web does not know is a grey tag that does nothing |
| `WorkflowMark`, `WorkflowPlate` (`workflow-state.tsx`) | a workflow state's square, by its category's type and never its name: alone before a board column's name (the column's 3px top band in the same colour), or on the state's plate wherever it is shown: `ink` for a state under way or done, `faint` for Backlog, To Do and Cancelled |
| `Plate` (`signals.tsx`) | a state on a label plate. `ink` (paper, ink lettering, an ink rim) for a state in force or a limit; `faint` (no face, faded lettering, a thin rim) for what is inactive, default, void or offline; amber when the user has something to do; red for a fault; `unknown` shows a value the web does not know, raw; `empty` is 无描述. No plate is filled black |
| `IssueStatusPlate`, `NoDescriptionPlate` (`issue-state.tsx`) | an issue's status, and 无描述 standing left of it |
| `VersionMark` (`panel.tsx`) | an ordinal (V2, a question's number) on a small black mark, leading what it numbers; never beside the status plate, which closes the line |
| `FaultBox`, `ApiFault` | a fault: what went wrong, the code, the raw text exactly as it came, what the user can do |
| `CautionBox` | what the user should know that is not a fault; also where a confirmation is asked (The Ask In Place Rule) |
| `NoticeLine` (`desk-notice.tsx`) | the outcome of the last action, kept under its buttons until the next one; it can ask to go on |
| `ConnectionSignals` (`app/`) | the connection or the push channel in trouble: a floating notice, the top bar's edge and the menu's dot in amber or red (a line on a page with no bar); nothing moves |
| `LatchButton` (`panel.tsx`) | a yes/no setting, instead of a switch; on, it is pressed in |
| `ToggleGroup` (`ui/toggle-group.tsx`) | every segmented strip (工作区, 列表 / 看板, 外观, tabs, version strips; 待你处理's category strip is the same Radix group in `CategoryFilter`); the chosen segment, and only it, is pressed in. A strip built by hand (a row of tabs that are links) paints its chosen segment with the same `pressed-in` utility, never with classes of its own |
| `Input`, `Textarea`, `Checkbox` (`ui/`) | fields; a checked box is pressed in small; a list to pick from is a native select styled as a field |
| `StateFilter` (`features/issue-list/`) | 工作流状态 as three groups (全部, 常用, 已结束) and their states: a row is pressed to look at it alone, the checkbox in a state's indent adds or takes it off; the row that equals the selection is pressed in, and the checkboxes show on hover or focus (always in the phone's sheet) |
| `Sheet` (`ui/sheet.tsx`) | the bottom sheet for whatever picks, adds or confirms; its footer: a refusal, one status line, the buttons |
| `DropdownMenu` (`ui/dropdown-menu.tsx`) | the 「⋯」 menu; each item its title and what it does |
| `EnumInfo` (`enum-info.tsx`) | the ⓘ that explains every category and status, one pair beside the list / board switch |
| `FieldLabel` (`field-info.tsx`) | a field's label; with `info`, the ⓘ after it that opens the field's note in place, between the label and the field (The Hint Earns Its Line Rule). The field names the note (`fieldInfoId`) in its `aria-describedby` |
| `useHoverOpen` (`use-hover-open.ts`) | a popover a mouse opens by resting on its trigger (250ms) and closes by leaving it and the card (200ms); a click or a tap opens it and keeps it, a second click, a click outside or Esc closes it. Opened by hovering it gives no focus back on closing. `EnumInfo` and the worktree tag |
| `STRETCHED_LINK` (`issue-summary.tsx`) | a row or a card that opens its issue: the title is the link, stretched over the row (`after:absolute after:inset-0`, the row `relative`), its focus ring drawn on the stretch; the tags in the row are buttons above it (`relative z-10`) and open their own cards. Never a whole row inside an `<a>`, which cannot hold a button; never a clickable `<div>`, which loses middle and ⌘ click. The list's rows, the board's cards, the sidebar's cards |
| `RowsSkeleton` (`panel.tsx`) | loading, shaped like the rows it stands for |
| `TopBar`, `Page`, `WIDE_PAGE` (`panel.tsx`) | the top bar with its trail, and the page column |
| `Wordmark`, `QrCode` | VIBENCH on its plate; a QR code |

### Domain parts (`features/`)
| Part | For |
|---|---|
| `IssueSection` (`workbench/`) | a block of the issue column: a label standing out of a sheet. Three looks: paper for every block, pending for 待你处理 alone (in its category's slot, `signal`), history for 动态 alone. What acts on a whole block stands at the foot of its sheet |
| `Composer` (`workbench/`) | a session's desk: the indication row with 打断, the field and the send button |
| `QuestionCard`, `PlanCard` (`timeline/`) | the agent's questions and plans on the register |
| `AgentPicker` (`agents/`) | every choice of an agent, a model and an effort: one row of preset cards, the ones used last, small cards in the mono face (a name and an effort are what the machine printed), each as wide as its own name, the row's room left over shared out: its model's name, led by its maker's mark (`ProviderLogo`: Anthropic, OpenAI; in the name's ink, never a brand colour, for the eye only), over a five-bar effort gauge (`EffortGauge`, square bars, a size smaller on the cards), the chosen one on the `accent` ground under an ink rim, as the initial session's kinds; a dashed 更多 at the end, pressed in while the list of them all (`PresetList`, grouped by agent, each row's name led by the same mark, 移除 always shown and never red) is open under the row |
| `FileGrid`, `FileDialog` (`files/FileViewer.tsx`) | the files of a submission (a verification's or a Code Review's report and evidence, an artifacts submission) and of the attachments, as tiles and a viewer |
| `VerdictTag`, `ReviewTag` (`submissions/`), `WorktreeBadge` (`worktree/`), `QueueBadge`, `HoldBadge` (`queue/`) | tags: something about a row that is not its status, so never a plate |
| `WorktreeBadge`, `WorktreeDetail`, `WorktreeLines` (`worktree/`) | the worktree tag (a tag, never a plate): a 1px rimmed button, the branch icon then ↑ahead ↓behind and * in mono figures (ink on the rimmed tag), amber ground when merging would conflict, fault ground when the directory is missing or recycling failed, a dashed rim before it is made, faded once recycled. It stands above the row's stretched link and stops dnd-kit's mousedown and touchstart; `inert` is its face alone (the board's drag overlay). Hovered or pressed it opens its detail card (`useHoverOpen`): a 330px popover without shadow, a head (使用 worktree and a faint state plate), the branches, `WorktreeLines` (a glyph column, then the sentence; caution, fault and faded lines in their ink), a desk-ground foot with when the master last looked. `WorktreeLines` is also the issue column's 提交 |
| `QueueBadge`, `HoldBadge`, `QueueStrip`, `QueueCard` (`queue/`) | the main-branch queue (tags, never plates): an hourglass, then 排队 and a small `VersionMark` with its place (sm, on the lists) or 排队中 · 第 2 位 ⌄ (lg, the issue header), a 1px rim in faded words; 占用 (占用主分支 · 3 小时 ⌄ in the header) in bold under the ink rim, the heaviest tag of its row. The strip is one borderless button after the issue count: an hourglass, then per place blocks of numbers joined in a row, the holder solid `plate` (the black's only use as a block), the queued hollow under a muted rim, a dashed blank when nobody holds, +N past five. Each opens the queue card in place: a 23rem popover without shadow, a head (主分支排队, then the device and the path cut from the left), 占用 and 排队 rows that are links (the holder's slot an ink-rimmed hourglass, the queued one's a `VersionMark`; the row it opened from under the ink rim with a 这个 Issue tag), a desk-ground foot with the rule or 释放主分支, which asks in place as a caution notice. The badges stand above the row's stretched link and stay while their card is open |
| `WorkflowStatePlate`, `WorkflowStatePicker` (`workflow-state.tsx`) | project-list workflow label; editable workflow label and six-option menu in the Issue header |
| `ReadinessPlate`, `Fact` (`devices/device-parts.tsx`) | a device's readiness; a ruled row of facts (issue details, the worktree, a device) |
| `SaveBar` (`prompts/PromptEditor.tsx`) | the sticky save bar of a prompt, a template and the Agents page |
| `SessionPromptField`, `TemplateTextField` (`prompt-text/`) | the variable tags in a prompt (Issue #100), CodeMirror loaded on first use. In the merge, rebase and new-session dialogs: each value the server filled in is a tag on the secondary ground under the input rim, rounded-sm, the name (or with 「标签：值」 the value's start) in the mono face; an empty value a dashed rim; a long value on lines of its own a block with its length above. Pressed, a hint popover (docked at the bottom under 480px). Expanded, the text on the accent ground behind a small head (name, 收起); changed, the ground turns amber (`--hand` at 32%) and the head says 已改 · 还原. Over the toolbar 「标签：名称 \| 值」「编辑 \| 全文」 (`ToggleGroup`); under the editor the 其余也改 bar, stuck to the scroll's bottom. On the prompts page the `{{name}}`s listed are the same tags, unknown ones a wavy `destructive` line (a fault: it cannot be saved). `EditedTag` (`timeline/parts.tsx`): 你改过 after a server-sent line, a rimmed tag in muted ink |

### Named Rules
**The Hint Earns Its Line Rule.** (2026-11-19) The line under a field says, in a sentence, only what the user must know before filling it in. Every hint is one of three: what is not needed before filling in is cut; what is wordy or tells how the system does it is cut down to what it means to the user; what stays long and is looked up only now and then goes behind the field's ⓘ (`FieldLabel` with `info`). The ⓘ is a 28px key in a 40px target, so the label's row keeps its height; pressed, it is pressed in (`pressed-in`) and the note opens in place under the label, above the field, on Pressed Paper in a 1px seam with 4px corners, 13px in ink, a list's markers square. The same key closes it. Never on hover, never a popover over the form, never remembered: the form opens with every note closed. A fault, a caution or a limit that causes a mistake when not known (a name that cannot be changed once made) never goes behind it.

**The Ask In Place Rule.** A second thought is asked where the action was pressed, never in a modal dialog: a caution box saying what will happen, a primary that names it (打断并确认通过, 仍然启动) and a ghost 先不. Leaving with changes not saved asks the same way at the top of the save bar. Executing a plan asks by turning its button into a full-width confirmation that says what it does. Removing a device, deleting a passkey, disconnecting a host, and starting, cancelling or shelving an Issue confirm in a bottom sheet (cancelling and shelving carry an optional comment box). Workflow changes that can be taken back (确认通过, 完成, 标记为完成, 重新打开) and moves between Backlog and To Do take effect immediately, their failures said under the buttons. Interrupting and unmerged-work confirmations are steps in that same sheet, opened by them too when the agent is at work or the server refuses; failures in the sheet stay there.

Deleting one session confirms in a CautionBox inside its card or below the session header's first line. Clearing all sessions from the Issue menu confirms in a bottom sheet, with its scope and failures kept there. Both use ordinary buttons, never red.

**The Whole Desk Rule.** In a fault the entire composer turns to Fault Ground and Fault Ink, not just its lamp.

## Page Rules

Decisions on single pages that the code does not explain by itself.
- **Issue column header:** one line, as wide as the column's text, whatever the scroll: at its left the block navigation (the block being read; on 待你处理 its reason in the category's colour and square, the worktree's fault red), at its right ⓘ, one clickable workflow state plate, only what is to be done now as buttons, then 「⋯」 for everything else. Short of room it gives way in order (the navigation's note, ⓘ's day, then a phone's line: no plate, at most 启动 or 重新打开). The title is in the top bar, or the pinned window's; only the Workbench tops the line with it. The current session's lamp in the issue brief and the 会话 row of Issue 信息 say how the Agent is doing; workflow plates never say error or usage limit.
- **What waits is said once:** in the pending action at the top of the issue column. Elsewhere (the activity, the header's block navigation, the home page) a line or chip in the category's colour only leads back to it.
- **Session list:** a session's name is shown exactly as given, never translated or cut. Short of room, a row's info gives way from its end, how long first, then the model; the context usage never, and it shows only there.
- **Activity:** cards after Trello's, newest first, with no track or time column, so it never reads like the register beside it.
- **Question card:** an option's description is as large and as dark as its label, because it is what the choice is weighed on. A chosen option keeps its face and only its rim changes, so nothing moves and the descriptions read the same.
- **Plan review:** annotations mark the text, never replace it. The marks are `hand` amber because the caret, the selection and focus already are: it is where the user put a hand. The annotation library's stylesheet stays unloaded, since its multiply blend drowns the marks by night.
- **Trail:** it starts at the feature (the house is the root) and is text only; the page's own crumb is its h1.
- **外观 page** (`/appearance`, from the menu's 颜色和分类 under the 明暗 strip): 明暗, then 方案, then each slot's row with a button naming its colour, then 「全部恢复默认」. Every change is applied and saved at once; there is no save bar. A colour is picked in a bottom sheet of swatches, each split into its day and night halves in the slot's own shape (lamp, square, tag), marked 当前 or with the slots it shares. Changing the preset over repainted slots and resetting all ask in place (The Ask In Place Rule). From 1024px a sticky 样张 on the right paints real parts (session lamps, the lamps of an issue list, one per category and a draft, 待你处理 frames, home rows, workflow plates, verdict tags) in the current theme; the phone has none. Code in `pages/AppearancePage.tsx`, `features/appearance/`, `lib/appearance-page.ts`.

## Do's and Don'ts

Beyond the named rules above:

### Do:
- **Do** show the user's text and raw errors exactly as they came: `white-space: pre-wrap`, nothing trimmed, raw error text in mono.
- **Do** render server values the web does not know in the generic style: the raw value on the unknown plate, the dashed unknown node, never a blank.
- **Do** print system events as register lines or notices, not toasts.
- **Do** honour `prefers-reduced-motion`: the live track turns solid and lamps stop breathing.

### Don't:
- **Don't** build a neutral card dashboard or a black terminal with neon green; those are the category defaults this world refuses.
- **Don't** hide anything behind hover.
- **Don't** add a dark fill for emphasis: what is chosen, a status and a count each have a look already, and none of them is a black block.
