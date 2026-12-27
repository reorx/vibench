import { describe, expect, it } from 'vitest';
import type { AgentEntry, CoordinatorPreference, CoordinatorPreferredModel } from '../src/lib/api/types.ts';
import { missing, type ModelsChanged, modelsChangedLines } from '../src/lib/coordinator-models.ts';
import { agentDirectory } from '../src/storybook/fixtures.ts';

const sonnet = { agent: 'claude', model: 'claude-sonnet-5-5', effort: null } as const;

describe('against the device', () => {
  const directory = agentDirectory();
  const claude = (change: Partial<NonNullable<AgentEntry['inspection']>>): AgentEntry[] =>
    directory.map((entry) =>
      entry.agent === 'claude' ? { ...entry, inspection: { ...entry.inspection!, ...change } } : entry,
    );

  it('marks a Model or an Effort the device has not, and nothing it does not know', () => {
    expect(missing(sonnet, directory)).toBe(false);
    expect(missing({ ...sonnet, effort: 'high' }, directory)).toBe(false);
    expect(missing({ ...sonnet, model: 'claude-gone' }, directory)).toBe(true);
    expect(missing({ ...sonnet, effort: 'max' }, directory)).toBe(true);
    expect(missing(sonnet, claude({ installed: false, models: [] }))).toBe(true);
    // Not read yet, never answered, not logged in: unknown is not gone.
    expect(missing(sonnet, undefined)).toBe(false);
    expect(missing(sonnet, [])).toBe(false);
    expect(missing(sonnet, claude({ authenticated: false, models: [] }))).toBe(false);
    expect(missing(sonnet, claude({ models: [], error: { code: 'internal_error', message: 'x' } }))).toBe(false);
  });
});

describe('the record that the models changed', () => {
  const usable = (text: string, model: string, effort: string | null = null): CoordinatorPreferredModel => ({
    text,
    choice: { agent: 'claude', model, effort },
    problem: null,
  });
  const out = (text: string, problem: CoordinatorPreferredModel['problem']): CoordinatorPreferredModel => ({
    text,
    choice: null,
    problem,
  });
  const sonnetHigh = usable('sonnet:high', 'claude-sonnet-5-6', 'high');
  const changed = (
    parts: Partial<Pick<ModelsChanged, 'moved' | 'skipped'>>,
    lists: { router?: CoordinatorPreferredModel[]; worker?: CoordinatorPreferredModel[]; roles?: Record<string, CoordinatorPreferredModel[]> } = {},
  ): ModelsChanged => ({
    event: 'models_changed',
    moved: [],
    skipped: [],
    preference: {
      router: { models: lists.router ?? [] },
      worker: { models: lists.worker ?? [] },
      roles: Object.entries(lists.roles ?? {}).map(([name, models]) => ({ name, models })),
    } as unknown as CoordinatorPreference,
    ...parts,
  });

  it('says each alias on a line, one that could not be used before in its own words', () => {
    expect(
      modelsChangedLines(
        changed({
          moved: [
            { alias: 'opus', from: 'claude-opus-5-5', to: 'claude-opus-5-6' },
            { alias: 'fable', from: null, to: 'claude-fable-5-2' },
          ],
        }),
      ),
    ).toEqual([
      '**opus** 的指向从 `claude-opus-5-5` 更新到了 `claude-opus-5-6`',
      '**fable** 原来用不了，现在指向 `claude-fable-5-2`',
    ]);
  });

  it('says who used an entry that is gone, why, and the entry each uses now', () => {
    const skip = (problem: ModelsChanged['skipped'][number]['problem'], text: string, model: string | null, usedBy: string[]) =>
      changed(
        { skipped: [{ text, problem, model, usedBy }] },
        {
          router: [out(text, problem), sonnetHigh],
          worker: [out(text, problem), usable('haiku', 'claude-haiku-5-5')],
          roles: { reviewer: [out(text, problem), sonnetHigh], tester: [out(text, problem)] },
        },
      );
    const next = '现在用下一项 **sonnet:high**（`claude-sonnet-5-6` · high）';
    expect(modelsChangedLines(skip('unsupported_effort', 'opus:xhigh', 'claude-opus-5-6', ['router', 'reviewer']))).toEqual([
      `Coordinator、reviewer 用的 **opus:xhigh** 用不了了：\`claude-opus-5-6\` 不支持 xhigh。${next}`,
    ]);
    // The Thread keeps what was written before the colon.
    expect(modelsChangedLines(skip('unsupported_effort', 'claude/opus/xhigh', 'claude-opus-5-6', ['router']))).toEqual([
      `Coordinator 用的 **claude/opus/xhigh** 用不了了：\`claude-opus-5-6\` 不支持 xhigh。${next}`,
    ]);
    expect(modelsChangedLines(skip('slash_effort', 'opus/xhigh', null, ['router']))).toEqual([
      `Coordinator 用的 **opus/xhigh** 用不了了：effort 要写在冒号后面，改成 opus:xhigh。${next}`,
    ]);
    // Another provider was signed in: the name says no longer whose it is.
    expect(modelsChangedLines(skip('ambiguous_provider', 'pi/opus:high', 'anthropic/claude-opus-5-6', ['router']))).toEqual([
      `Coordinator 用的 **pi/opus:high** 用不了了：Pi 里几家供应商都有，要写明哪一家，如 pi/anthropic/opus（原来是 \`anthropic/claude-opus-5-6\`）。${next}`,
    ]);
    // Not all of them have the same next entry.
    expect(modelsChangedLines(skip('unknown_model', 'opus', 'claude-opus-5-5', ['router', 'default', 'tester']))).toEqual([
      `Coordinator 用的 **opus** 用不了了：模型目录里没有 \`claude-opus-5-5\` 了。${next}`,
      'Worker 默认用的 **opus** 用不了了：模型目录里没有 `claude-opus-5-5` 了。现在用下一项 **haiku**（`claude-haiku-5-5`）',
      'tester 用的 **opus** 用不了了：模型目录里没有 `claude-opus-5-5` 了。后面没有能用的模型了',
    ]);
    // gemini-pro-orchestrator-neon came: of another family, so neither is the newer one.
    expect(modelsChangedLines(skip('ambiguous_model', 'neon:high', 'gemini-4-neon', ['reviewer']))).toEqual([
      `reviewer 用的 **neon:high** 用不了了：这个名字现在对得上几个不同系列的模型，分不清指哪个（原来是 \`gemini-4-neon\`）。同一系列有新旧版本时不会这样，会用最新的。${next}`,
    ]);
    // A spare was not in use: nothing else is used now.
    expect(modelsChangedLines(skip('unknown_model', 'opus', 'claude-opus-5-5', []))).toEqual([
      '备用的 **opus** 用不了了：模型目录里没有 `claude-opus-5-5` 了',
    ]);
  });

  it('says the Coordinator is what an exhausted Worker default falls back to', () => {
    const content = changed(
      { skipped: [{ text: 'opus', problem: 'unknown_model', model: 'claude-opus-5-5', usedBy: ['default'] }] },
      { router: [sonnetHigh], worker: [out('opus', 'unknown_model')] },
    );
    expect(modelsChangedLines(content)).toEqual([
      'Worker 默认用的 **opus** 用不了了：模型目录里没有 `claude-opus-5-5` 了。后面没有能用的模型了，改用 Coordinator 的模型',
    ]);
  });

  it('still says what it knows of a record cut short', () => {
    const cut = { event: 'models_changed', skipped: [{ text: 'opus', problem: 'unknown_model', model: null, usedBy: ['reviewer'] }] };
    expect(modelsChangedLines(cut as unknown as ModelsChanged)).toEqual(['reviewer 用的 **opus** 用不了了：模型目录里没有它了']);
    expect(modelsChangedLines({ event: 'models_changed' } as ModelsChanged)).toEqual(['模型目录变了']);
  });
});
