import { captureFeedback } from '@/app/FeedbackButton.tsx';
import { useFeedback } from '@/components/Feedback.tsx';
import {
  Bell,
  Cable,
  ChevronDown,
  Cpu,
  Folder,
  HardDrive,
  House,
  KeyRound,
  Keyboard,
  Laptop,
  Link2Off,
  LogOut,
  Menu,
  MessageSquare,
} from 'lucide-react';
import '@/features/coordinator/coordinator.css';
import './deck.css';
import { DropdownMenu as Drop } from 'radix-ui';
import { useContext, useRef, useState, type ReactNode } from 'react';
import { AutopilotIcon } from '@/features/autopilot/AutopilotIcon.tsx';
import { NoticeChip } from '@/features/notifications/NoticeChip.tsx';
import { useAlertMark } from '@/features/notifications/use-device-notices.ts';
import { Badge } from '@/features/update/parts.tsx';
import { UpdateChip } from '@/features/update/UpdateChip.tsx';
import { UpdateMenuItem } from '@/features/update/UpdateMenuItem.tsx';
import { useUpdateScope } from '@/features/update/update-scope.ts';
import { SetupMenuItem } from '../setup-guide/SetupCard.tsx';
import { Link } from 'react-router';
import { useConnectionLevel, useConnectionMenuLine } from '@/app/connection-signal-context.ts';
import { paths, v1 } from '@/app/paths.ts';
import { useDeckProjects } from '@/app/queries.ts';
import { hosted } from '@/app/runtime.ts';
import { useShortcutsOn } from '@/app/shortcuts.tsx';
import { useTheme } from '@/app/theme.tsx';
import { useLogout } from '@/app/use-logout.ts';
import { AccountMenuContext, logoutFault, THEMES } from '@/components/app-header.tsx';
import { COMMUNITY_URL, DiscordMark } from '@/components/community.tsx';
import { ApiFault } from '@/components/panel.tsx';
import { usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { HoverTip } from '@/features/coordinator/HoverTip.tsx';
import { KeyList } from '@/features/cmd-bar/KeyList.tsx';
import type { AlertMark } from '@/lib/page-alerts.ts';
import type { ThemeChoice } from '@/lib/theme.ts';
import { connectionWay } from '@/lib/tunnel/connection-notice.ts';

/** The menu of every page but the old ones, and beside it what an update of Vibench has to say in words. */
export function CoordinatorMenu() {
  return (
    <div className="crd dk" style={{ display: 'contents' }}>
      <MenuChips />
      <MainMenu />
    </div>
  );
}

/** What an update and the notifications have to say in words, while they have. */
export function MenuChips() {
  const mark = useAlertMark();
  return (
    <>
      <UpdateChip />
      <NoticeChip mark={mark} />
    </>
  );
}

/** `look`: a plain icon, in the sidebar's own look. */
export function MainMenu({ look, size = 16 }: { look?: string; size?: number }) {
  const { view, seen } = useUpdateScope();
  const shortcuts = useShortcutsOn();
  const [showKeys, setShowKeys] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const level = useConnectionLevel();
  const scope = useContext(AccountMenuContext);
  const mark = useAlertMark();
  const trigger = (
    <Drop.Trigger
      ref={button}
      aria-label="导航与账号"
      title={look ? undefined : '菜单'}
      className={look ?? 'dk-menu-button'}
    >
      <Menu size={size} />
      {!look && <ChevronDown size={12} />}
      {level !== 'none' ? (
        <span className="dk-dot" data-slot="connection-dot" data-level={level} />
      ) : (
        view.dot && <Badge />
      )}
    </Drop.Trigger>
  );
  return (
    <>
      <Drop.Root
        open={scope?.open}
        onOpenChange={(open) => {
          if (open) seen();
          scope?.setOpen(open);
        }}
      >
        {look ? (
          <HoverTip tip="菜单" named>
            {trigger}
          </HoverTip>
        ) : (
          trigger
        )}
        <Drop.Content align="end" sideOffset={5} collisionPadding={8} className="dk-menu">
          <MenuItems mark={mark} projects={!look}>
            <UpdateMenuItem />
            {shortcuts && (
              <Drop.Item onSelect={() => setShowKeys(true)}>
                <Keyboard />
                快捷键
              </Drop.Item>
            )}
          </MenuItems>
        </Drop.Content>
      </Drop.Root>
      {showKeys && shortcuts && <KeyList opener={button} close={() => setShowKeys(false)} />}
    </>
  );
}

function MenuItems({
  mark,
  projects,
  children,
}: {
  mark: AlertMark | null;
  /** No way to the projects stands beside this menu. */
  projects: boolean;
  children: ReactNode;
}) {
  const feedback = useFeedback();
  const phone = usePhone();
  const waiting = useDeckProjects().data?.totals.issueWaitingCount ?? 0;
  const { choice, setChoice } = useTheme();
  const account = useContext(AccountMenuContext);
  const logout = useLogout();
  const line = useConnectionMenuLine();
  const host = hosted.connection;
  const hostName = host?.state.hostName;
  return (
    <>
      {phone && projects && (
        <Drop.Item asChild>
          <Link to={paths.projects()}>
            <Folder />
            项目
          </Link>
        </Drop.Item>
      )}
      <Drop.Item asChild>
        <Link to={paths.account()}>
          <KeyRound />
          登录
        </Link>
      </Drop.Item>
      <Drop.Item asChild>
        <Link to={paths.notifications()}>
          <Bell />
          通知
          {mark && <small className={mark.tone === 'red' ? 'red' : undefined}>{mark.row}</small>}
        </Link>
      </Drop.Item>
      <Drop.Item asChild>
        <Link to={paths.devices()}>
          <Laptop />
          设备
        </Link>
      </Drop.Item>
      <Drop.Item asChild>
        <Link to={paths.models()}>
          <Cpu />
          模型
        </Link>
      </Drop.Item>
      <Drop.Item asChild>
        <Link to={paths.autopilot()}>
          <AutopilotIcon />
          autopilot 和工作时段
        </Link>
      </Drop.Item>
      <Drop.Item asChild>
        <Link to={paths.storage()}>
          <HardDrive />
          存储
        </Link>
      </Drop.Item>
      {line && (
        <Drop.Item asChild>
          <Link to={paths.connection()} className="dk-connection" data-tone={line.tone}>
            <Cable />
            {line.tone === 'ok' ? '连接方式' : '连接状态'}
            <small>
              {hostName && (
                <>
                  <bdi>{hostName}</bdi> ·{' '}
                </>
              )}
              {line.tone === 'ok' ? connectionWay(host?.state) : line.label}
              {line.detail && ` · ${line.detail}`}
            </small>
          </Link>
        </Drop.Item>
      )}
      <Drop.Separator />
      <Drop.Label className="dk-theme-label">外观</Drop.Label>
      <Drop.RadioGroup
        aria-label="外观"
        className="dk-theme"
        value={choice}
        onValueChange={(value) => setChoice(value as ThemeChoice)}
      >
        {THEMES.map(({ value, label, Icon }) => (
          <Drop.RadioItem key={value} value={value} onSelect={(event) => event.preventDefault()}>
            <Icon size={13} />
            {label}
          </Drop.RadioItem>
        ))}
      </Drop.RadioGroup>
      <Drop.Separator />
      <SetupMenuItem />
      {children}
      <Drop.Item asChild>
        <Link to={v1.home()}>
          <House />
          Signal Box
          <small>
            旧版
            {waiting > 0 && (
              <>
                {' · '}
                <span className="amber">{waiting} 件等你</span>
              </>
            )}
          </small>
        </Link>
      </Drop.Item>
      <Drop.Separator />
      {host && account && (
        <Drop.Item onSelect={account.disconnect}>
          <Link2Off />
          断开这台主机
        </Drop.Item>
      )}
      <Drop.Item asChild>
        <a href={COMMUNITY_URL} target="_blank" rel="noopener noreferrer">
          <DiscordMark size={15} />
          Discord 社区
          <small>更新和交流 ↗</small>
        </a>
      </Drop.Item>
      <Drop.Item onSelect={() => feedback(captureFeedback, { ask: true })}>
        <MessageSquare />
        反馈与建议
      </Drop.Item>
      <Drop.Item
        disabled={logout.isPending}
        onSelect={(event) => {
          event.preventDefault();
          logout.mutate();
        }}
      >
        <LogOut />
        {logout.isPending ? '退出中…' : '退出登录'}
      </Drop.Item>
      {logout.error && <ApiFault error={logout.error} title={logoutFault(logout.error)} />}
    </>
  );
}
