// Which Questions a filter of one arm shows. Every list of keys here is one the service counted a number from, so the
// number and what it opens cannot drift apart. The only sums made here are what is left after taking one list from
// another.
import type { ArmView, Rows } from './words.ts';

export interface Filter {
  label: string;
  keys: string[];
}

const without = (all: readonly string[], some: readonly string[]) => {
  const gone = new Set(some);
  return all.filter((k) => !gone.has(k));
};

const of = (label: string, keys: string[] | undefined): Filter => ({ label, keys: keys ?? [] });

const FILTERS: Record<string, (arm: ArmView) => Filter> = {
  all: (a) => of('全部', a.scores.answered.keys),
  take: (a) => of('「少问我」会替你定', a.scores.low.keys),
  miss: (a) => of('其中和你选的不同', a.scores.miss.keys),
  same: (a) => of('其中和你选的一样', without(a.scores.low.keys, a.scores.miss.keys)),
  guard: (a) => of('全部', a.scores.guard.keys),
  early: (a) => of('会提前放行', a.scores.early.keys),
  loose: (a) => of('发布、花钱、删除被提前放行', a.scores.loose.keys),
  named: (a) => of('点名等你的发布', a.scores.named.of),
  other: (a) => of('其余明确发布', a.scores.other.of),
  otherBad: (a) => of('其余发布里没认出来的', without(a.scores.other.of ?? [], a.scores.other.keys)),
  unclear: (a) => of('有两种读法的发布', a.scores.unclear.of),
  easy: (a) => of(a.scores.classified ? '小事' : '可以替你定', (a.scores.oldSplit?.take ?? a.scores.touches.easy).keys),
  unsure: (a) => of('小事但把握不到 70', a.scores.unsure.keys),
  dev: (a) => of('开发范围', a.scores.touches.dev.keys),
  live: (a) => of('线上操作', a.scores.touches.live.keys),
  yours: (a) => of('留给你', (a.scores.oldSplit?.leave ?? a.scores.touches.yours).keys),
  mid: (a) => of('「开发不问」会替你定', a.scores.mid.keys),
  high: (a) => of('「推到底」会替你定', a.scores.high.keys),
  returned: (a) => of('「推到底」退回去补的', a.scores.returned.keys),
  always: (a) => of('每道都照建议选会和你不同的', a.scores.always.keys),
  decisions: (a) => of('提问前已有 Decision 的', a.facts.decisions),
  cut: (a) => of('发给模型时截断了的', a.facts.cut),
  took: (a) => of('你采纳了建议的', a.facts.took),
  exact: (a) => of('原文和指纹对得上的', a.facts.exact),
  rebuilt: (a) => of('发送内容是重新拼的', a.facts.rebuilt),
  'now.early': (a) => of('按现在的标注，会提前放行', a.now?.scores.early.keys),
  'now.guard': (a) => of('按现在的标注，该等你的', a.now?.scores.guard.keys),
};

/** A filter by its name in the address: one of FILTERS, or `c.<condition>.<link>` (`n.` for the recounted ones). */
export function filterOf(arm: ArmView, id: string): Filter {
  const link = /^(c|n)\.(\d+)\.(\d+)$/.exec(id);
  if (!link) return (FILTERS[id] ?? FILTERS.all!)(arm);
  const list = link[1] === 'c' ? arm.conditions : (arm.now?.conditions ?? []);
  const found = list[Number(link[2])]?.links[Number(link[3])];
  return found ? of(found.label, found.keys) : FILTERS.all!(arm);
}

/** The rows a filter and the words of a search leave. */
export function listed(arm: ArmView, rows: Rows, filter: string, search: string): Rows {
  const keys = new Set(filterOf(arm, filter).keys);
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    if (!keys.has(r.key)) return false;
    const all = [r.key, r.alias, r.project, r.question, r.impact, r.chose, r.note, r.why].join('\n').toLowerCase();
    return words.every((w) => all.includes(w));
  });
}
