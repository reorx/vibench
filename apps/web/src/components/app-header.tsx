import { useEffect } from 'react';
import { IssueNumber } from './issue-number.tsx';
import { cn } from 'cn';
import {
  Bell,
  Bot,
  Terminal,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Folder,
  House,
  LogOut,
  type LucideIcon,
  Monitor,
  Moon,
  Palette,
  PanelsTopLeft,
  ScrollText,
  Server,
  Sun,
  Link2Off,
  Waypoints,
} from 'lucide-react';
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui';
import { createContext, Fragment, type ReactNode, useContext, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useConnectionLevel, useConnectionMenuLine } from '@/app/connection-signal-context.ts';
import { useInterfacePaths } from '@/app/interface.ts';
import { paths, v1 } from '@/app/paths.ts';
import { useDevices, useIssue, useMe, useProject, useProjects } from '@/app/queries.ts';
import { HerdrCount, useHerdrEntry } from '@/features/herdr/HerdrEntry.tsx';
import { useTheme } from '@/app/theme.tsx';
import { hosted } from '@/app/runtime.ts';
import { useLogout } from '@/app/use-logout.ts';
import { ApiFault, Lamp } from '@/components/panel.tsx';
import { DisconnectSheet } from '@/features/account/DisconnectSheet.tsx';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useMediaQuery, WIDE_SCREEN } from '@/components/use-media-query.ts';
import { ApiError } from '@/lib/api/client.ts';
import type { MenuLine } from '@/lib/tunnel/connection-notice.ts';
import type { Device, Project } from '@/lib/api/types.ts';
import type { ThemeChoice } from '@/lib/theme.ts';

// The parts of the top bar every page but the login page and the Workbench shares (TopBar in
// panel.tsx puts them together), and the Workbench sidebar's header borrows: the trail of where the
// page is on the left; on the right the way home, the two places to go and the menu, after the ＋ of
// a new issue (features/issue-form/NewIssueButton.tsx).

/**
 * One level of the trail. The last is the page itself and does not link, but for the issue a plan
 * is reviewed under: the review is no level of its own, so the trail ends at the issue, linking back.
 * `project`: the level is a project, by its id; the top bar's ＋ makes a new issue there by default.
 */
export type Crumb = { label: ReactNode; text?: string; to?: string; project?: string };

export const PROJECTS_CRUMB: Crumb = { label: '项目', to: v1.projects() };

/** What a crumb says of a thing: its name once read, … while it is read, the kind of thing when it cannot be read. */
export function crumbLabel(name: string | undefined, error: unknown, kind: string): string {
  return name ?? (error ? kind : '…');
}

/**
 * The trail down to an issue: 项目 / 〈项目名〉 / 〈Issue 标题〉, the issue's crumb linking to it. The
 * pages under the issue add their own after it; the issue's page takes the link off (`asCurrent`).
 * Until the issue is read its crumbs are …; when it cannot be read the trail ends at Issue.
 */
export function useIssueCrumbs(issueId: string): Crumb[] {
  const issue = useIssue(issueId);
  const project = useProject(issue.data?.projectId);
  const to = v1.issue(issueId);
  const title = issue.data ? `#${issue.data.number} ${issue.data.title} · Vibench` : undefined;
  useEffect(() => {
    if (!title) return;
    const original = document.title;
    document.title = title;
    return () => { document.title = original; };
  }, [title]);
  if (issue.error) return [PROJECTS_CRUMB, { label: 'Issue', to }];
  if (!issue.data) return [PROJECTS_CRUMB, { label: '…' }, { label: '…', to }];
  return [
    PROJECTS_CRUMB,
    {
      label: crumbLabel(project.data?.name, project.error, '项目'),
      to: v1.project(issue.data.projectId),
      project: issue.data.projectId,
    },
    { label: <><IssueNumber number={issue.data.number} /> {issue.data.title}</>, text: `#${issue.data.number} ${issue.data.title}`, to },
  ];
}

/** The trail with its last crumb as the page itself. */
export function asCurrent(crumbs: Crumb[]): Crumb[] {
  const last = crumbs.at(-1)!;
  return [...crumbs.slice(0, -1), { label: last.label, text: last.text, project: last.project }];
}

/** The project the trail goes through: where the top bar's ＋ makes a new issue by default. */
export function trailProject(crumbs: Crumb[]): string | undefined {
  return crumbs.find((crumb) => crumb.project !== undefined)?.project;
}

/**
 * How the names of the top bar's buttons on the right (新建 Issue, 首页, 项目) give way between 640
 * and 768px: the icons stay, the names are left to the screen reader, and the trail keeps its room.
 */
export const NARROW_NAME = 'max-md:sr-only';

export function useHomePath(): string {
  return useInterfacePaths().home();
}

/**
 * The way home (`useHomePath`), always in the same place; pressed in on the home page. `labelled` (the top bar): the
 * house alone on a phone, beside the ＋, and from 640px 首页 after it, like the places beside it, the
 * house alone again when `compact`. Unlabelled (the Workbench sidebar): the house.
 */
export function HomeButton({
  labelled = false,
  compact = false,
}: {
  labelled?: boolean;
  compact?: boolean;
}) {
  const home = useHomePath();
  const current = useLocation().pathname === home;
  const named = labelled && !compact;
  return (
    <Button
      asChild
      variant="ghost"
      size={named ? 'sm' : labelled ? 'icon-sm' : 'icon'}
      className={cn(labelled && 'max-sm:size-10 max-sm:px-0', current && 'bg-accent')}
    >
      <Link
        to={home}
        aria-label="回到首页"
        title={named ? undefined : '回到首页'}
        aria-current={current ? 'page' : undefined}
      >
        <House className={labelled ? 'size-4.5 sm:size-4' : 'size-4.5'} />
        {named && <span className={NARROW_NAME}>首页</span>}
      </Link>
    </Button>
  );
}

/** The thin rule between the ＋ and the places to go. */
export function HeaderSeam({ className }: { className?: string }) {
  return <span aria-hidden className={cn('mx-1 h-5 w-px shrink-0 bg-panel-edge', className)} />;
}

/**
 * Where the page is, from the feature it belongs to down to the page itself, all in one size: the
 * levels above are faded links, the page itself is the h1. Only the last crumb is ever cut. On a
 * phone a deeper page keeps only the way up, ‹ and the name of the level above (the issue, on the
 * review of its plan), which goes there rather than back; the page's own title is left to the page:
 * its own header, or the line `PhoneTitle` puts at the top of a page without one (`phoneTitle`).
 * The issue page keeps it in the trail (`phoneTrail`): one line, ‹ the project cut at 7rem, /, and
 * the page's title cut to the rest.
 */
export function Breadcrumbs({
  crumbs,
  phoneTitle = false,
  phoneTrail = false,
}: {
  crumbs: Crumb[];
  phoneTitle?: boolean;
  phoneTrail?: boolean;
}) {
  const last = crumbs.at(-1)!;
  const above = crumbs.slice(0, -1);
  const up = above.length === 0 ? undefined : last.to !== undefined ? last : above.at(-1)!;
  const trail = phoneTrail && up !== undefined && last.to === undefined;
  // On a phone the h1 is in the trail, or the line at the top of the page, or else only for the screen reader.
  const onPhone =
    up && !trail && (titledOnPhone(crumbs, phoneTitle) ? 'max-sm:hidden' : 'max-sm:sr-only');
  return (
    <nav aria-label="位置" className="flex min-w-0 flex-1 items-center gap-0.5 text-[0.9375rem]">
      {above.map((crumb, index) => (
        <Fragment key={index}>
          <CrumbLink crumb={crumb} />
          <span aria-hidden className="hidden shrink-0 px-0.5 text-input sm:inline">
            /
          </span>
        </Fragment>
      ))}
      {trail && (
        <>
          <UpLink crumb={up} trail />
          <span aria-hidden className="shrink-0 pr-0.5 text-input sm:hidden">
            /
          </span>
        </>
      )}
      {last.to !== undefined ? (
        <CrumbLink crumb={last} last />
      ) : (
        <h1
          aria-current="page"
          title={last.text ?? (typeof last.label === 'string' ? last.label : undefined)}
          className={cn('min-w-0 truncate px-1.5 py-1 font-bold tracking-[0.01em]', trail && 'max-sm:pl-0.5', onPhone)}
        >
          {last.label}
        </h1>
      )}
      {up && !trail && <UpLink crumb={up} />}
    </nav>
  );
}

/** Whether a phone shows the page's title as a line at its top: a deeper page that is its last crumb, and asks for it. */
function titledOnPhone(crumbs: Crumb[], phoneTitle: boolean): boolean {
  return phoneTitle && crumbs.length > 1 && crumbs.at(-1)!.to === undefined;
}

/**
 * The page's title as a line at the top of a page with no header of its own, on a phone only, where
 * the top bar keeps just the way up: the h1 there instead of in the trail. It wraps, never cut.
 */
export function PhoneTitle({ crumbs, phoneTitle }: { crumbs: Crumb[]; phoneTitle: boolean }) {
  if (!titledOnPhone(crumbs, phoneTitle)) return null;
  return (
    <div className="mx-auto w-full max-w-2xl px-4 pt-4 sm:hidden">
      <h1 aria-current="page" className="text-[1.0625rem] leading-snug font-bold tracking-[0.01em] break-words">
        {crumbs.at(-1)!.label}
      </h1>
    </div>
  );
}

/**
 * A level above the page, on a screen wide enough for the whole trail. Never folded to …: a name too
 * long for the trail is cut at 12rem, the whole of it on hover; and every crumb gives way before the
 * trail would run under the navigation at its right.
 */
function CrumbLink({ crumb, last = false }: { crumb: Crumb; last?: boolean }) {
  const shape = cn(
    'hidden min-w-0 truncate rounded-[3px] px-1.5 py-1 font-semibold whitespace-nowrap text-muted-foreground sm:block',
    !last && 'max-w-[12rem]',
  );
  const title = crumb.text ?? (typeof crumb.label === 'string' ? crumb.label : undefined);
  if (crumb.to === undefined)
    return (
      <span className={shape} title={title}>
        {crumb.label}
      </span>
    );
  return (
    <Link to={crumb.to} title={title} className={cn(shape, 'transition-colors hover:bg-accent hover:text-foreground')}>
      {crumb.label}
    </Link>
  );
}

/**
 * ‹ and the name of the level above: a phone's whole trail on a deeper page; on the issue page
 * (`trail`) its start, at most 7rem, the page's title after it.
 */
function UpLink({ crumb, trail = false }: { crumb: Crumb; trail?: boolean }) {
  const inside = (
    <>
      <ChevronLeft className="size-4.5" />
      <span className="min-w-0 truncate">{crumb.label}</span>
    </>
  );
  const shape = cn(
    'min-w-0 justify-start gap-0.5 pl-0.5 sm:hidden',
    trail ? 'max-w-28 shrink-0 pr-1' : 'shrink pr-2',
  );
  if (crumb.to === undefined) {
    return (
      <span className={cn('inline-flex h-10 items-center font-semibold text-muted-foreground', shape)}>{inside}</span>
    );
  }
  return (
    <Button asChild variant="ghost" className={shape}>
      <Link to={crumb.to}>{inside}</Link>
    </Button>
  );
}

/**
 * The places to go, plain navigation buttons alike: the Workbench from 1024px (it needs the room),
 * the projects from 640px. A phone reaches all of them from the menu.
 * `compact` keeps only their icons, the name for the screen reader and the pointer's tooltip: the bar
 * leaves the trail the room its levels above need.
 */
export function PageNav({ compact = false }: { compact?: boolean }) {
  const { pathname } = useLocation();
  const onProjects = pathname.startsWith(v1.projects());
  const size = compact ? 'icon-sm' : 'sm';
  // Below 768px the names give way to the trail beside them, the ＋ and the house too (NARROW_NAME).
  const label = (text: string) => <span className={compact ? 'sr-only' : NARROW_NAME}>{text}</span>;
  const title = (text: string) => (compact ? text : undefined);
  return (
    <>
      <Button asChild variant="ghost" size={size} className="hidden lg:inline-flex">
        <Link to={v1.workbench()} title={title('Workbench')}>
          <PanelsTopLeft className="size-4" />
          {label('Workbench')}
        </Link>
      </Button>
      <Button asChild variant="ghost" size={size} className={cn('max-sm:hidden', onProjects && 'bg-accent')}>
        <Link to={v1.projects()} title={title('项目')} aria-current={onProjects ? 'page' : undefined}>
          <Folder className="size-4" />
          {label('项目')}
        </Link>
      </Button>
    </>
  );
}

export const AccountMenuContext = createContext<{
  open: boolean;
  setOpen: (open: boolean) => void;
  disconnect: () => void;
} | null>(null);

/**
 * What the account menu has open, held by the layout above the pages (AppLayout): the page bar's menu
 * and 断开这台主机's sheet. A page's bar is drawn anew when the page arrives in place of its stand-in
 * (PageLoading, whose bar has the same menu), and what the user opened in it stays open (KI-108).
 * The menu is open at the address it was opened at, so going elsewhere closes it; the sheet stays
 * until it is answered.
 */
export function AccountMenuScope({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  const [openAt, setOpenAt] = useState<string>();
  const [disconnecting, setDisconnecting] = useState(false);
  const scope = {
    open: openAt === pathname,
    setOpen: (open: boolean) => setOpenAt(open ? pathname : undefined),
    disconnect: () => setDisconnecting(true),
  };
  return (
    <AccountMenuContext value={scope}>
      {children}
      {disconnecting && <DisconnectSheet onClose={() => setDisconnecting(false)} />}
    </AccountMenuContext>
  );
}

/**
 * The menu behind the user's square: 设备 with how many and how many online, 外观 (the theme, and the
 * way to the appearance page, 颜色和分类), who is logged in
 * (the way to the account page) and 退出登录; herdr, 提示词 and Agents lead it, and in the Workbench sidebar and on a phone 项目 too. It drops from the
 * button on a screen from 640px (`side="right"` opens it beside the folded sidebar's strip) and
 * rises from the bottom on a phone, its rows within thumb reach.
 */
export function AccountMenu({
  variant,
  side = 'bottom',
}: {
  variant: 'page' | 'workbench';
  side?: 'bottom' | 'right';
}) {
  const phone = !useMediaQuery(WIDE_SCREEN);
  const herdr = useHerdrEntry();
  const scope = useContext(AccountMenuContext);
  const [ownOpen, setOwnOpen] = useState(false);
  // The page bar's menu is the layout's (AccountMenuScope). The Workbench's are each their own: a
  // narrow window has two at once, the strip's and the floating list's.
  const [open, setOpen] = variant === 'page' && scope ? [scope.open, scope.setOpen] : [ownOpen, setOwnOpen];
  const username = useMe().data?.username;
  const level = useConnectionLevel();
  // Only the hosted page has a host to disconnect from (PRD 功能 5); its sheet is the layout's.
  const disconnect =
    hosted.connection && scope
      ? () => {
          setOpen(false);
          scope.disconnect();
        }
      : undefined;
  const trigger = (
    <Button
      variant="ghost"
      aria-label="导航与账号"
      title="导航与账号"
      className={cn(
        'relative data-[state=open]:bg-accent',
        // A phone's is the same, at the phone's touch height.
        side === 'right' ? 'size-10 px-0' : 'h-8 gap-1 px-1.5 max-sm:h-10 max-sm:px-2',
      )}
    >
      <UserMark username={username} />
      <HerdrCount count={herdr.count} />
      {side === 'bottom' && <ChevronDown className="size-3.5" />}
      {/* Over the button, taking no room: a click on it is a click on the button. */}
      {level !== 'none' && (
        <span
          aria-hidden
          data-slot="connection-dot"
          className={cn(
            'pointer-events-none absolute top-0.5 right-0.5 size-2 rounded-full ring-2 ring-background',
            level === 'danger' ? 'bg-danger' : 'bg-hand',
          )}
        />
      )}
    </Button>
  );

  if (phone) {
    return (
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>{trigger}</SheetTrigger>
        <SheetContent
          aria-describedby={undefined}
          className="px-2 pt-2.5"
        >
          <SheetTitle className="sr-only">导航与账号</SheetTitle>
          <div aria-hidden className="mx-auto mb-2 h-1 w-9 shrink-0 rounded-full bg-input" />
          <div className="overflow-y-auto pb-3">
            <PhoneMenu username={username} onPick={() => setOpen(false)} onDisconnect={disconnect} />
          </div>
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent side={side} align={side === 'right' ? 'start' : 'end'} className="w-65">
        <DropMenu variant={variant} username={username} onDisconnect={disconnect} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The user's initial in a small black square. */
function UserMark({ username, large = false }: { username: string | undefined; large?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid shrink-0 place-items-center rounded-[2px] bg-plate leading-none font-bold text-plate-ink',
        large ? 'size-7 text-[0.8125rem]' : 'size-5 text-[0.6875rem]',
      )}
    >
      {username ? Array.from(username)[0]!.toUpperCase() : ''}
    </span>
  );
}

/** How many projects there are, beside 项目. */
function projectCount(projects: Project[] | undefined): string | undefined {
  return projects && `${projects.length} 个`;
}

/** How many devices there are and how many are online, beside 设备; nothing while they cannot be read. */
function deviceCount(devices: Device[] | undefined): string | undefined {
  if (!devices) return undefined;
  if (devices.length === 0) return '还没有设备';
  return `${devices.length} 台 · ${devices.filter((device) => device.online).length} 台在线`;
}

/** The three theme choices, as the menu and the appearance page offer them. */
export const THEMES: { value: ThemeChoice; label: string; Icon: LucideIcon }[] = [
  { value: 'auto', label: '自动', Icon: Monitor },
  { value: 'light', label: '浅色', Icon: Sun },
  { value: 'dark', label: '深色', Icon: Moon },
];

const META = 'ml-auto pl-3 text-xs font-normal whitespace-nowrap text-muted-foreground';
const LOGOUT_FAULT = '退出登录失败，请重试';

/** The menu's title for a logout that failed; the hosted page's login left on this device says its own (use-logout.ts). */
export function logoutFault(error: unknown): string | undefined {
  return error instanceof ApiError && error.code === 'storage_failed' ? undefined : LOGOUT_FAULT;
}

/** The menu's first line: a lamp, how the page is connected or what is wrong, and the round trip. */
function ConnectionRow({ line }: { line: MenuLine }) {
  return (
    <>
      {line.tone === 'ok' ? (
        <Lamp tone="done" size="sm" />
      ) : (
        <span aria-hidden className={cn('size-2.5 shrink-0 rounded-full', line.tone === 'danger' ? 'bg-danger' : 'bg-hand')} />
      )}
      <span className="min-w-0 truncate">{line.label}</span>
      {line.detail && <span className={META}>{line.detail}</span>}
    </>
  );
}

/** The menu that drops from the button. */
function DropMenu({
  variant,
  username,
  onDisconnect,
}: {
  variant: 'page' | 'workbench';
  username: string | undefined;
  onDisconnect: (() => void) | undefined;
}) {
  const devices = useDevices();
  const projects = useProjects();
  const logout = useLogout();
  const { choice, setChoice } = useTheme();
  const herdr = useHerdrEntry();
  const connection = useConnectionMenuLine();
  const row = 'font-semibold [&>svg]:text-muted-foreground';
  return (
    <>
      {connection && (
        <>
          <DropdownMenuItem asChild className={row}>
            <Link to={v1.connection()}>
              <ConnectionRow line={connection} />
            </Link>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      {herdr.visible && (
        <DropdownMenuItem asChild className={row}>
          <Link to={v1.herdr()}>
            <Terminal />
            herdr
            <HerdrCount count={herdr.count} />
          </Link>
        </DropdownMenuItem>
      )}
      <DropdownMenuItem asChild className={row}>
        <Link to={paths.coordinators()}>
          <Waypoints />
          Coordinator
          <small className={META}>新版</small>
        </Link>
      </DropdownMenuItem>
      {variant === 'workbench' && (
        <DropdownMenuItem asChild className={row}>
          <Link to={v1.projects()}>
            <Folder />
            项目
            <span className={META}>{projectCount(projects.data)}</span>
          </Link>
        </DropdownMenuItem>
      )}
      <DropdownMenuItem asChild className={row}>
        <Link to={v1.prompts()}>
          <ScrollText />
          提示词
        </Link>
      </DropdownMenuItem>
      <DropdownMenuItem asChild className={row}>
        <Link to={v1.agents()}>
          <Bot />
          Agents
        </Link>
      </DropdownMenuItem>
      <DropdownMenuItem asChild className={row}>
        <Link to={v1.devices()}>
          <Server />
          设备
          <span className={META}>{deviceCount(devices.data)}</span>
        </Link>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuLabel className="px-2.5 pt-1.5 pb-1">外观</DropdownMenuLabel>
      {/* Menu radio items, so that the arrow keys reach them like the rest; picking one keeps the menu open to show it. */}
      <DropdownMenuPrimitive.RadioGroup
        value={choice}
        onValueChange={(value) => setChoice(value as ThemeChoice)}
        aria-label="外观"
        className="mx-1.5 mt-0.5 mb-1.5 flex overflow-hidden rounded-[3px] border border-input bg-secondary"
      >
        {THEMES.map(({ value, label, Icon }) => (
          <DropdownMenuPrimitive.RadioItem
            key={value}
            value={value}
            onSelect={(event) => event.preventDefault()}
            className="flex h-7.5 flex-1 cursor-default items-center justify-center gap-1.5 text-[0.8125rem] font-semibold outline-hidden select-none not-first:border-l not-first:border-input data-[state=checked]:pressed-in data-[state=unchecked]:data-highlighted:bg-accent [&_svg]:size-3.5"
          >
            <Icon aria-hidden />
            {label}
          </DropdownMenuPrimitive.RadioItem>
        ))}
      </DropdownMenuPrimitive.RadioGroup>
      {/* The account's signal colours and the grouping of 待你处理: the appearance page. */}
      <DropdownMenuItem asChild className={row}>
        <Link to={v1.appearance()}>
          <Palette />
          颜色和分类
        </Link>
      </DropdownMenuItem>
      <DropdownMenuItem asChild className={row}>
        <Link to={v1.notifications()}>
          <Bell />
          通知
        </Link>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem asChild className="p-0">
        <Link to={v1.account()}>
          <UserRow username={username} />
        </Link>
      </DropdownMenuItem>
      <DropdownMenuItem
        className={row}
        disabled={logout.isPending}
        onSelect={(event) => {
          // Stays open: 退出中… and a failure show here.
          event.preventDefault();
          logout.mutate();
        }}
      >
        <LogOut />
        {logout.isPending ? '退出中…' : '退出登录'}
      </DropdownMenuItem>
      {onDisconnect && (
        <DropdownMenuItem className={row} onSelect={onDisconnect}>
          <Link2Off />
          断开这台主机
        </DropdownMenuItem>
      )}
      {logout.error && (
        <div className="p-1">
          <ApiFault error={logout.error} title={logoutFault(logout.error)} />
        </div>
      )}
    </>
  );
}

/**
 * Who is logged in, the way to the account page: the square, the name with 已登录 under it, and a
 * chevron. Both marks are aria-hidden, so the row is named「<name> 已登录」: the stories find it by that.
 */
function UserRow({ username, large = false }: { username: string | undefined; large?: boolean }) {
  return (
    <span
      className={cn(
        'flex w-full items-center gap-2.5 font-semibold',
        large ? 'px-3 py-3 text-[0.9375rem]' : 'px-2.5 py-2 text-sm',
      )}
    >
      <UserMark username={username} large={large} />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate">{username ?? '…'}</span>
        <span className="mt-0.5 block text-xs font-normal text-muted-foreground">已登录</span>
      </span>
      <ChevronRight aria-hidden className={cn('shrink-0 text-muted-foreground', large ? 'size-4.5' : 'size-4')} />
    </span>
  );
}

/** The menu risen from the bottom of a phone: the same, with 项目, 提示词 and Agents first and taller rows. */
function PhoneMenu({
  username,
  onPick,
  onDisconnect,
}: {
  username: string | undefined;
  onPick: () => void;
  onDisconnect: (() => void) | undefined;
}) {
  const devices = useDevices();
  const projects = useProjects();
  const logout = useLogout();
  const { choice, setChoice } = useTheme();
  const herdr = useHerdrEntry();
  const row =
    'flex min-h-11 w-full items-center gap-2.5 rounded-[3px] px-3 py-2.5 text-left text-[0.9375rem] font-semibold transition-colors outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring active:bg-accent disabled:opacity-45 [&>svg]:size-4.5 [&>svg]:shrink-0 [&>svg]:text-muted-foreground';
  const rule = <div className="mx-1.5 my-1 h-px bg-rule" />;
  const connection = useConnectionMenuLine();
  return (
    <>
      {connection && (
        <>
          <Link to={v1.connection()} className={row} onClick={onPick}>
            <ConnectionRow line={connection} />
          </Link>
          {rule}
        </>
      )}
      {herdr.visible && (
        <Link to={v1.herdr()} className={row} onClick={onPick}>
          <Terminal />
          herdr
          <HerdrCount count={herdr.count} />
        </Link>
      )}
      <Link to={paths.coordinators()} className={row} onClick={onPick}>
        <Waypoints />
        Coordinator
        <small className={META}>新版</small>
      </Link>
      <Link to={v1.projects()} className={row} onClick={onPick}>
        <Folder />
        项目
        <span className={META}>{projectCount(projects.data)}</span>
      </Link>
      <Link to={v1.prompts()} className={row} onClick={onPick}>
        <ScrollText />
        提示词
      </Link>
      <Link to={v1.agents()} className={row} onClick={onPick}>
        <Bot />
        Agents
      </Link>
      <Link to={v1.devices()} className={row} onClick={onPick}>
        <Server />
        设备
        <span className={META}>{deviceCount(devices.data)}</span>
      </Link>
      {rule}
      <div className="px-3 pt-2 pb-1.5 text-xs font-bold text-muted-foreground">外观</div>
      <ToggleGroup
        type="single"
        variant="outline"
        spacing={0}
        value={choice}
        onValueChange={(value) => value && setChoice(value as ThemeChoice)}
        aria-label="外观"
        className="mx-2 mb-2 w-auto bg-secondary"
      >
        {THEMES.map(({ value, label, Icon }) => (
          <ToggleGroupItem
            key={value}
            value={value}
            className="h-11 flex-1 gap-1.5 text-sm"
          >
            <Icon />
            {label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <Link to={v1.appearance()} className={row} onClick={onPick}>
        <Palette />
        颜色和分类
      </Link>
      <Link to={v1.notifications()} className={row} onClick={onPick}>
        <Bell />
        通知
      </Link>
      {rule}
      <Link
        to={v1.account()}
        onClick={onPick}
        className="block rounded-[3px] transition-colors outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring active:bg-accent"
      >
        <UserRow username={username} large />
      </Link>
      <button type="button" className={row} disabled={logout.isPending} onClick={() => logout.mutate()}>
        <LogOut />
        {logout.isPending ? '退出中…' : '退出登录'}
      </button>
      {onDisconnect && (
        <button type="button" className={row} onClick={onDisconnect}>
          <Link2Off />
          断开这台主机
        </button>
      )}
      {logout.error && (
        <div className="px-1 pt-1">
          <ApiFault error={logout.error} title={logoutFault(logout.error)} />
        </div>
      )}
    </>
  );
}
