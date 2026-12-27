import type { DeclineWords } from '@vibench/protocol';
import { describe, expect, it } from '@vibench/test-kit';
import fc from 'fast-check';
import { codexDeclinedText, declineResponse } from '../src/adapters/decline.ts';
import type { RequestBody, RequestData } from '../src/items.ts';

// Declining a request in the agent's own format with the words the host was given (D21). That these are
// the server's words and answers, character for character: apps/server/test/decline-response.test.ts.

const words: DeclineWords = {
  claude: 'no',
  codex: {
    unsupported_request: 'unsupported: {name}.',
    question_format: 'bad question',
    secret_question: 'secret',
    option_format: 'bad option',
    duplicate_question_id: 'twice',
  },
};
const data = (toolName: string, input: Record<string, unknown>, request: RequestBody): RequestData => ({
  kind: 'request',
  requestId: 'r',
  toolName,
  input: input as RequestData['input'],
  request,
  state: 'pending',
});
const read: RequestBody = { kind: 'permission', native: true };
const refused = (unsupportedReason: string): RequestBody => ({ kind: 'other', native: true, unsupportedReason });

describe('the words of a declined Codex request', () => {
  it('each kind has its own', () => {
    const declined = codexDeclinedText(words);
    for (const kind of ['question_format', 'secret_question', 'option_format', 'duplicate_question_id'] as const)
      expect(declined({ kind })).toBe(words.codex[kind]);
  });

  it('the name of an unsupported request goes where {name} stands, whatever it holds', () => {
    const declined = codexDeclinedText(words);
    // The characters a replacement or a template could take as its own, among any others.
    const part = fc.oneof(fc.constantFrom('$', '$&', '$$', '$1', "$'", '$`', '{name}', '\n'), fc.string());
    fc.assert(
      fc.property(fc.array(part, { maxLength: 6 }), (parts) => {
        const name = parts.join('');
        expect(declined({ kind: 'unsupported_request', name })).toBe(`unsupported: ${name}.`);
      }),
      { seed: 20261209, numRuns: 300 },
    );
  });
});

describe('declining a request', () => {
  it('Claude: a deny with its own sentence, or the reason the request carries', () => {
    expect(declineResponse(words, 'claude', data('Bash', {}, read))).toEqual({ behavior: 'deny', message: 'no' });
    expect(declineResponse(words, 'claude', data('X', {}, refused('why')))).toEqual({
      behavior: 'deny',
      message: 'why',
    });
  });

  it.each<[string, string, Record<string, unknown>, RequestBody, unknown]>([
    ['a command approval', 'item/commandExecution/requestApproval', {}, refused('why'), { decision: 'cancel' }],
    ['a file change approval', 'item/fileChange/requestApproval', {}, refused('why'), { decision: 'cancel' }],
    [
      'an elicitation',
      'mcpServer/elicitation/request',
      {},
      refused('why'),
      { action: 'cancel', content: null, _meta: null },
    ],
    [
      'a secret question',
      'item/tool/requestUserInput',
      { questions: [{ id: 'q' }, { id: 's', isSecret: true }] },
      refused('why'),
      { answers: {} },
    ],
    [
      'questions that are not read',
      'item/tool/requestUserInput',
      { questions: 'x' },
      refused('why'),
      { $error: { code: -32602, message: 'why' } },
    ],
    [
      'a question that is read',
      'item/tool/requestUserInput',
      { questions: [{ id: 'q' }] },
      { kind: 'question', native: true },
      { $error: { code: -32602, message: 'unsupported: item/tool/requestUserInput.' } },
    ],
    ['another request', 'future/request', {}, refused('why'), { $error: { code: -32601, message: 'why' } }],
    [
      'another request without a reason',
      'future/request',
      {},
      read,
      { $error: { code: -32601, message: 'unsupported: future/request.' } },
    ],
  ])('Codex, %s', (_case, toolName, input, request, response) => {
    expect(declineResponse(words, 'codex', data(toolName, input, request))).toEqual(response as never);
  });
});

it('declines agy forms with a native cancellation', () => {
  expect(declineResponse(words, 'agy', data('elicitation/create', {}, read))).toEqual({ action: 'cancel' });
});

it('declines a dialog of Pi by cancelling it', () => {
  expect(declineResponse(words, 'pi', data('select', {}, read))).toEqual({ cancelled: true });
});
