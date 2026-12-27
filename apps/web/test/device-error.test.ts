import { describe, expect, it } from 'vitest';
import type { ProtocolError } from '../src/lib/api/types.ts';
import { privacyFault, privacyLines, startFault } from '../src/lib/device-error.ts';

// A start the server turned down (startError, 2xx): what stopped it in words, the text shown under it
// and what to do (ri-tcc-explore 第 3 节). internal_error never shows its detail (a stack from an old
// dispatcher), the privacy codes show the locations they list in Chinese, the others their raw text.

const SETTINGS_JSON = '/Users/me/.claude/settings.json';
const IN_ICLOUD = '/Users/me/Library/Mobile Documents/com~apple~CloudDocs/share/settings.json';

describe('启动没有发生：startError 怎么显示', () => {
  it('privacy_pending：哪台设备在等你允许访问哪里，列出位置，说在那台 Mac 上点允许再启动', () => {
    const fault = startFault(
      {
        code: 'privacy_pending',
        message: 'macOS is waiting for permission to access iCloud Drive',
        detail: `iCloud Drive, waiting for permission: ${SETTINGS_JSON} -> ${IN_ICLOUD}`,
      },
      'Atlas',
      '启动',
    );
    expect(fault.reason).toBe('Atlas 在等你允许 vibench 访问「iCloud 云盘」');
    expect(fault.detail).toBe(`iCloud 云盘，在等授权：${SETTINGS_JSON} → ${IN_ICLOUD}`);
    expect(fault.note).toContain('到 Atlas 屏幕前');
    expect(fault.note).toContain('点「允许」，再启动');
    expect(fault.note).toContain('系统设置 → 隐私与安全性 → 文件与文件夹');
  });

  it('privacy_denied：设备上的 vibench 没有权限', () => {
    const fault = startFault(
      { code: 'privacy_denied', message: 'macOS denied access to Documents', detail: 'Documents, denied: /Users/me/Documents/demo' },
      'Atlas',
      '重试',
    );
    expect(fault.reason).toBe('Atlas 上的 vibench 没有访问「文稿」的权限');
    expect(fault.detail).toBe('文稿，被拒绝：/Users/me/Documents/demo');
    expect(fault.note).toContain('再重试');
  });

  it('internal_error：说设备上出了意外错误，只显示 message，不显示 detail 里的堆栈', () => {
    const fault = startFault(
      {
        code: 'internal_error',
        message: 'Query closed before response received',
        detail: 'Error: Query closed before response received\n    at performCleanup (/$bunfs/root/vibench-dispatcher:33505:22)',
      },
      'Atlas',
      '启动',
    );
    expect(fault.reason).toBe('Atlas 上出了意外错误');
    expect(fault.detail).toBe('Query closed before response received');
    expect(fault.note).toContain('如果出错的是主机，在主机终端运行 ~/.vibench/bin/vibench logs dispatcher。');
  });

  it('其他码照旧：有说法的给说法，原始文本照样显示', () => {
    const missing: ProtocolError = { code: 'worktree_missing', message: 'worktree gone', detail: 'fatal: not a git repository' };
    expect(startFault(missing, 'Atlas', '启动')).toEqual({ reason: 'worktree 的目录不在了', detail: 'fatal: not a git repository' });
    const git: ProtocolError = { code: 'git_failed', message: 'git status did not answer within 20 s in /repo' };
    expect(startFault(git, 'Atlas', '启动')).toEqual({ reason: undefined, detail: 'git status did not answer within 20 s in /repo' });
  });

  it('agent_check_unanswered（KI-122）：检查 Agent 没得到答复，什么都没有启动；原文照样显示', () => {
    const unanswered = { code: 'agent_check_unanswered', message: '检查设备上的 Agent 时没有得到答复，什么都没有发出去', detail: '等待 Dispatcher 答复超时' };
    expect(startFault(unanswered, 'Atlas', '恢复')).toEqual({ reason: '检查设备上的 Agent 时没有得到答复', detail: '等待 Dispatcher 答复超时' });
  });

  it('不知道设备名时说「设备」', () => {
    const fault = startFault({ code: 'privacy_pending', message: 'macOS is waiting for permission to access Desktop' }, undefined, '启动');
    expect(fault.reason).toBe('设备在等你允许 vibench 访问「桌面」');
    expect(fault.detail).toBeUndefined();
  });
});

describe('命令被隐私授权挡住（409 privacy_*：添加项目、worktree 的命令和 worktree 卡片记下的失败）', () => {
  it('privacy_pending：哪台设备在等授权、怎么做（再点哪个按钮）、卡住的位置，和编辑页一样', () => {
    const words = privacyFault(
      {
        code: 'privacy_pending',
        message: 'macOS is waiting for permission to access iCloud Drive',
        detail: `iCloud Drive, waiting for permission: ${IN_ICLOUD}`,
      },
      'Atlas',
      '点「添加」',
    );
    expect(words?.title).toBe('Atlas 在等你允许 vibench 访问「iCloud 云盘」');
    expect(words?.hint).toContain('到 Atlas 屏幕前');
    expect(words?.hint).toContain('点「允许」，再点「添加」');
    expect(words?.detail).toBe(`iCloud 云盘，在等授权：${IN_ICLOUD}`);
  });

  it('privacy_denied：设备上的 vibench 没有权限，去系统设置打开；detail 是 null 也行', () => {
    const words = privacyFault({ code: 'privacy_denied', message: 'macOS denied access to Desktop', detail: null }, 'Atlas', '点「刷新」');
    expect(words?.title).toBe('Atlas 上的 vibench 没有访问「桌面」的权限');
    expect(words?.hint).toContain('系统设置 → 隐私与安全性 → 文件与文件夹');
    expect(words?.hint).toContain('再点「刷新」');
    expect(words?.detail).toBeUndefined();
  });

  it('其他码不归它说：照旧用 Server 的文字', () => {
    expect(privacyFault({ code: 'git_failed', message: 'git status did not answer' }, 'Atlas', '试一次')).toBeUndefined();
    expect(privacyFault({ code: 'internal_error', message: 'boom' }, 'Atlas', '试一次')).toBeUndefined();
    expect(privacyFault({ code: 'dispatcher_offline', message: 'offline' }, 'Atlas', '试一次')).toBeUndefined();
  });
});

describe('隐私授权的 detail：一行一处位置', () => {
  it('六个位置都翻成中文，状态翻成中文，路径和箭头之外原样', () => {
    const detail = [
      `iCloud Drive, waiting for permission: ${SETTINGS_JSON} -> ${IN_ICLOUD}`,
      'cloud storage, denied: /Users/me/Library/CloudStorage/GoogleDrive/x',
      'Desktop, denied: /Users/me/Desktop/a',
      'Documents, waiting for permission: /Users/me/Documents/b',
      'Downloads, denied: /Users/me/Downloads/c',
      'volumes, waiting for permission: /Volumes/Backup/d',
    ].join('\n');
    expect(privacyLines(detail).split('\n')).toEqual([
      `iCloud 云盘，在等授权：${SETTINGS_JSON} → ${IN_ICLOUD}`,
      '云存储，被拒绝：/Users/me/Library/CloudStorage/GoogleDrive/x',
      '桌面，被拒绝：/Users/me/Desktop/a',
      '文稿，在等授权：/Users/me/Documents/b',
      '下载，被拒绝：/Users/me/Downloads/c',
      '外接卷，在等授权：/Volumes/Backup/d',
    ]);
  });

  it('不认识的行原样保留', () => {
    expect(privacyLines('something else happened')).toBe('something else happened');
    expect(privacyLines(undefined)).toBe('');
  });
});
