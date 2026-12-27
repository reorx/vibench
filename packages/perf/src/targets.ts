const original = '2026-12-22';
const revised = '2026-12-26';
export const targets = {
  stalls: ['Server 直接记录的停顿（每小时，至少 0.4 秒）', '次数 ÷ 记录小时数', 1, original, '次'],
  refresh: ['刷新一次 Coordinator 页面', '直连中位数', 50, original, '毫秒'],
  dispatch: ['派新活到 Worker 开出来', '中位数', 13000, revised, '毫秒'],
  connect: ['Dispatcher 启动到连上', '近 7 天中位数', 1000, original, '毫秒'],
  request: ['新 Worker 发出首个请求', 'Claude 和 Pi 有记录的中位数', 1000, original, '毫秒'],
  ready: ['新 Codex 和 Pi Worker 就绪', '中位数', 1500, original, '毫秒'],
  memory: ['Server 内存', '最近一次', 600, revised, 'MB'],
} as const;

export type Key = keyof typeof targets;
export type Reading = { value: number; n: number; approx?: boolean };
export type Readings = Partial<Record<Key, Reading>>;
export function evaluate(now: Readings, previous: Readings = {}) {
  return (Object.keys(targets) as Key[]).map((key) => {
    const [name, method, limit, date, unit] = targets[key];
    const reading = now[key];
    const enough =
      reading && (key === 'stalls' || reading.n >= (['request', 'ready', 'dispatch'].includes(key) ? 5 : 1));
    const missed = enough ? reading.value > limit : null;
    const status = !reading ? '这一版还没有记录' : !enough ? '次数不够' : missed ? '没达到' : '达到';
    return { key, name, method, limit, date, unit, ...reading, previous: previous[key], missed, status };
  });
}
