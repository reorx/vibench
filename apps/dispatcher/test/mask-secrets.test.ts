import { describe, expect, it } from 'bun:test';
import { maskSecrets } from '../src/mask-secrets.ts';
import { fc } from './support/property.ts';

describe('maskSecrets', () => {
  it.each([
    ['curl --token=abc123 https://example.com', 'curl --token=*** https://example.com'],
    ['deploy --password hunter2 --region eu', 'deploy --password *** --region eu'],
    ['tool --api-key "a b c" run', 'tool --api-key *** run'],
    ['tool -key=abc --accessToken xyz', 'tool -key=*** --accessToken ***'],
    ['/bin/zsh -c OPENAI_API_KEY=sk-1 node app.js', '/bin/zsh -c OPENAI_API_KEY=*** node app.js'],
    ['login --password --verbose', 'login --password --verbose'],
  ])('遮掉 %s 里的值', (command, masked) => {
    expect(maskSecrets(command)).toBe(masked);
  });

  it.each([
    'bun test --isolate',
    'claude --max-tokens 100',
    'ssh-keygen -t ed25519',
    'cat key file',
    'tool --key-file a.pem',
  ])('不动 %s', (command) => {
    expect(maskSecrets(command)).toBe(command);
  });

  it('不管写法、值和前后有什么，值都不留下', () => {
    const word = fc.stringMatching(/^[a-z]{1,8}$/);
    fc.assert(
      fc.property(
        fc.array(word, { maxLength: 4 }),
        fc.constantFrom('--token', '--password', '--key', '--api-key', '--client-secret', '--authToken'),
        fc.constantFrom('=', ' ', '  '),
        fc.stringMatching(/^[A-Z0-9_./+]{6,40}$/),
        fc.array(word, { maxLength: 4 }),
        (before, name, between, value, after) => {
          const masked = maskSecrets(['cmd', ...before, `${name}${between}${value}`, ...after].join(' '));
          expect(masked).toBe(['cmd', ...before, `${name}${between}***`, ...after].join(' '));
        },
      ),
    );
  });
});
