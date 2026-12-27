export function smokeChoice(agent = 'claude', model?: string) {
  if (model !== undefined) {
    if (agent === 'agy' && (model === 'gemini-hydrogen:high' || model === 'gemini-4-hydrogen:high'))
      return { agent, model: 'gemini-4-hydrogen', effort: 'high' } as const;
    const [, id, effort] = /^([^/:]+\/.+):(off|minimal|low|medium|high|xhigh|max)$/.exec(model) ?? [];
    if (agent === 'pi' && id !== undefined && effort !== undefined) return { agent, model: id, effort } as const;
    throw new Error(
      '--model 仅支持 --agent agy --model gemini-hydrogen:high 和 --agent pi --model <提供方>/<型号>:<effort>，其他情况省略 --model',
    );
  }
  switch (agent) {
    case 'claude':
      return { agent, model: 'claude-sonnet-5', effort: 'high' } as const;
    case 'codex':
      return { agent, model: 'gpt-6.2-sol', effort: 'medium' } as const;
    case 'agy':
      return { agent, model: 'gemini-4-neon', effort: 'medium' } as const;
    case 'pi':
      return { agent, model: 'anthropic/claude-sonnet-5-6', effort: 'medium' } as const;
    default:
      throw new Error('--agent 只接受 claude、codex、agy 或 pi');
  }
}
export type SmokeChoice = ReturnType<typeof smokeChoice>;
