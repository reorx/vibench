// Where a Dispatcher keeps its state: the Dispatcher itself and the installed `vibench` (which copies and puts back
// the device store in it on an upgrade) have to agree, so both ask here.
import { hostname } from 'node:os';
import { describe, expect, it } from '@vibench/test-kit';
import { dispatcherIdOf, dispatcherStateDir, vibenchPaths } from '../src/index.ts';

const paths = vibenchPaths('/Users/me/.vibench');
const from = { osHome: '/Users/me', cwd: '/Users/me/.vibench' };
const server_url = 'http://127.0.0.1:4630';

describe('dispatcherStateDir', () => {
  it('is dispatcher/<id>@<host_port> of the home, whatever scheme and path the address has', () => {
    const at = '/Users/me/.vibench/dispatcher/dsp_demo@127.0.0.1_4630';
    for (const url of [server_url, 'ws://127.0.0.1:4630/dispatcher/ws', 'http://127.0.0.1:4630/'])
      expect(dispatcherStateDir(paths, { dispatcher_id: 'dsp_demo', server_url: url }, from)).toBe(at);
    for (const url of ['https://vibench.example', 'wss://vibench.example/dispatcher/ws', 'https://vibench.example:443'])
      expect(dispatcherStateDir(paths, { dispatcher_id: 'dsp_demo', server_url: url }, from)).toBe(
        '/Users/me/.vibench/dispatcher/dsp_demo@vibench.example',
      );
  });

  it('keeps an id with path characters inside dispatcher/', () => {
    expect(dispatcherStateDir(paths, { dispatcher_id: '../a b/c', server_url }, from)).toBe(
      '/Users/me/.vibench/dispatcher/.._a_b_c@127.0.0.1_4630',
    );
  });

  it('is state_dir when there is one: ~ is the given home, a relative one is from where the Dispatcher runs', () => {
    const at = (state_dir: string) => dispatcherStateDir(paths, { state_dir, server_url }, from);
    expect(at('/data/state')).toBe('/data/state');
    expect(at('~/state')).toBe('/Users/me/state');
    expect(at('~')).toBe('/Users/me');
    expect(at('state')).toBe('/Users/me/.vibench/state');
    expect(at('')).toBe(dispatcherStateDir(paths, { server_url }, from));
  });
});

describe('dispatcherIdOf', () => {
  it('is dispatcher_id, or dsp_<the name of this machine>', () => {
    expect(dispatcherIdOf({ dispatcher_id: 'dsp_demo' })).toBe('dsp_demo');
    expect(dispatcherIdOf({})).toBe(`dsp_${hostname().replace(/\.local$/, '')}`);
    expect(dispatcherIdOf({ dispatcher_id: '' })).toBe(dispatcherIdOf({}));
  });
});
