import type { EventPayload } from '@vibench/sessions';

type Parts = EventPayload<'session.context_start'>['parts'];
const aliases = new Map([
  ['System prompt', 'system_prompt'],
  ['System tools', 'system_tools'],
  ['System tools (deferred)', 'system_tools_deferred'],
  ['MCP tools', 'mcp_tools'],
  ['MCP tools (deferred)', 'mcp_tools_deferred'],
  ['MCP server instructions', 'mcp_instructions'],
  ['Custom agents', 'custom_agents'],
  ['Memory files', 'memory_files'],
  ['Skills', 'skills'],
]);
const ids = new Set(aliases.values());
function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((row) => row && typeof row === 'object' && Number.isSafeInteger(row.tokens) && row.tokens >= 0)
    : [];
}

// The SDK types omit the stable category ids. Ignore unknown rows, including free space and messages.
export function contextParts(
  usage: { categories: unknown; mcpTools?: unknown; memoryFiles?: unknown },
  redact: (name: string) => string,
): Parts {
  const parts: Parts = [];
  let mcp = false;
  for (const row of rows(usage.categories)) {
    const id =
      typeof row.id === 'string' && ids.has(row.id)
        ? row.id
        : aliases.get(typeof row.name === 'string' ? row.name : '');
    if (!id) continue;
    if (id === 'mcp_tools' || id === 'mcp_tools_deferred') {
      if (mcp) continue;
      const tools = rows(usage.mcpTools).filter((t) => typeof t.name === 'string');
      if (tools.length) {
        for (const t of tools)
          parts.push({
            kind: 'tools',
            name: redact(String(t.name)),
            tokens: Number(t.tokens),
            loaded: t.isLoaded !== false,
          });
        mcp = true;
        continue;
      }
    }
    if (id === 'memory_files') {
      const files = rows(usage.memoryFiles).filter((f) => typeof f.path === 'string');
      if (files.length) {
        for (const file of files)
          parts.push({
            kind: 'instructions',
            name: redact(String(file.path)),
            tokens: Number(file.tokens),
            loaded: true,
          });
        continue;
      }
    }
    const kind =
      id === 'system_prompt'
        ? 'system'
        : id.startsWith('mcp_') || id.startsWith('system_tools')
          ? 'tools'
          : 'instructions';
    parts.push({ kind, name: id, tokens: Number(row.tokens), loaded: !id.endsWith('_deferred') });
  }
  return parts;
}
