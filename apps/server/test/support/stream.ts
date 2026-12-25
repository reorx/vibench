import { API_VERSION, TUNNEL_VERSION } from '@vibench/connection/version';
import type { ApiClient, TestServer } from './harness.ts';
import { waitFor } from './wait.ts';

export interface StreamClient {
  status: number;
  events: any[];
  waitForEvent(type: string, matches?: (event: any) => boolean): Promise<any>;
  close(): Promise<void>;
}

/** Reads the push channel the way a browser's EventSource does, on the login of `api`. */
export async function openStream(server: TestServer, query = '', api: ApiClient = server.api): Promise<StreamClient> {
  const abort = new AbortController();
  const params = new URLSearchParams(query);
  params.set('apiVersion', String(API_VERSION)); params.set('tunnelVersion', String(TUNNEL_VERSION));
  const response = await fetch(`${server.url}/api/stream?${params}`, {
    headers: { ...api.headers(), accept: 'text/event-stream' },
    signal: abort.signal,
  });
  const events: any[] = [];
  const reading = read(response, events).catch(() => undefined);
  const client: StreamClient = {
    status: response.status,
    events,
    waitForEvent: (type, matches = () => true) =>
      waitFor(() => events.find((event) => event.type === type && matches(event)), `stream event ${type}`),
    close: async () => {
      abort.abort();
      await reading;
    },
  };
  await client.waitForEvent('ready');
  return client;
}

async function read(response: Response, events: any[]): Promise<void> {
  if (!response.body) return;
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';
    for (const frame of frames) {
      const data = frame
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (data) events.push(JSON.parse(data));
    }
  }
}
