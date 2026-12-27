import { expect, it } from 'vitest';
import { confirmationClock } from '../src/lib/coordinator-broadcast.ts';
import { homeIndicator } from '../src/lib/coordinator-home.ts';
import { systemWords } from '../src/lib/coordinator-thread.ts';
import { systemEvent } from '../src/storybook/coordinator/build.ts';

it('只倒数服务器剩余秒数，重新读取或迟到的快照不会续时', () => {
  const at = (seconds: number) => new Date(seconds * 1000).toISOString();
  const read = (now: number) => ({ deadline: at(45), serverTime: at(now) });
  const cached = confirmationClock(read(5), 90000);
  const current = confirmationClock(read(30), 91000, cached.until);
  expect(current.until).toBe(106000);
  expect(confirmationClock(read(25), 92000, current.until).until).toBe(current.until);
});

it('待确认时在列表单列提醒，普通等待项不计入广播', () => {
  expect(homeIndicator(null, 2, 0, 1).wait?.text).toBe('广播模型待确认');
  expect(homeIndicator(null, 2, 0, 0).wait?.text).toBe('等你 2');
});

it('本处的角色、权限、备选保留在记录里，预约兑现后去掉生效时间', () => {
  const entry = systemEvent(5, new Date(0).toISOString(), {
    event: 'switch_requested',
    who: 'router',
    broadcast: {
      id: 'once',
      mode: 'temporary',
      switched: 'next',
      models: ['plan → astra:high，跳过 opus'],
      added: ['advisor'],
      removed: ['release'],
      changed: ['plan 可以创建任务'],
      settings: ['不再读取项目'],
    },
  });
  const applied = systemWords(entry);
  expect(applied).toContain('跳过 opus · 新增 advisor · 不再提供 release · plan 可以创建任务 · 不再读取项目');
  expect(applied).not.toContain('下一批话生效');
  expect(systemWords(entry, false, true)).toContain('下一批话生效');
});
