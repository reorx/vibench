import { open } from 'node:fs/promises';
import type { EventPayload } from '@vibench/sessions';

type Parts = EventPayload<'session.context_start'>['parts'];
type Header = Record<string, unknown>;

function record(value: unknown): value is Header {
  return typeof value === 'object' && value !== null;
}

// Only count prompt material, never world_state copies, user inputs, tool output or metadata.
// All labels are constants: no strings from the transcript are ever returned.
export function codexStart(prefix: string): Parts | undefined {
  const sizes = new Map<string, number>();
  function add(name: string, text: string) {
    sizes.set(name, (sizes.get(name) ?? 0) + Buffer.byteLength(text));
  }
  let base = false;
  let answer = false;
  let done = false;
  for (const line of prefix.split('\n')) {
    if (!line) continue;
    const { type, payload: p } = JSON.parse(line);
    if (!record(p)) continue;
    if (type === 'session_meta' && record(p.base_instructions) && typeof p.base_instructions.text === 'string') {
      base = true;
      add('system_prompt', p.base_instructions.text);
    }
    if (type === 'token_usage_record' || (type === 'event_msg' && p.type === 'token_count' && p.info)) {
      done = true;
      break;
    }
    if (answer || type !== 'response_item') continue;
    if (p.type === 'additional_tools') add('system_tools', JSON.stringify(p));
    if (p.type !== 'message' || !Array.isArray(p.content)) continue;
    if (p.role === 'assistant') {
      answer = true;
      continue;
    }
    for (const block of p.content) {
      if (!record(block) || typeof block.text !== 'string') continue;
      const text = block.text;
      if (p.role === 'user') {
        if (text.startsWith('# AGENTS.md instructions')) add('AGENTS.md', text);
        else if (text.startsWith('<environment_context>')) add('system_prompt', text);
      } else if (p.role === 'developer') {
        add(
          text.startsWith('<skills_instructions>')
            ? 'skills'
            : text.startsWith('<tools>')
              ? 'system_tools'
              : 'system_prompt',
          text,
        );
      }
    }
  }
  if (!done || !base) return;
  return Array.from(sizes, ([name, bytes]) => ({
    kind: name === 'system_prompt' ? 'system' : name === 'system_tools' ? 'tools' : 'instructions',
    name,
    tokens: Math.round(bytes / 3.18),
    loaded: true,
  }));
}

// Even a resumed thread needs only the header. A short, incomplete or unknown record gives no estimate.
export async function readCodexStart(path: string) {
  const file = await open(path, 'r');
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(512 * 1024), 0, 512 * 1024, 0);
    return codexStart(buffer.toString('utf8', 0, bytesRead));
  } finally {
    await file.close();
  }
}
