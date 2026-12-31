import { applePush } from '@vibench/connection/fixtures/push';
import { expect, it } from 'vitest';
import { PushSink } from '../src/hosted/push-sink.ts';

it('两种推送都能取出同一信封，保留实际载荷和字节数', async () => {
  const sink = await new PushSink().start();
  try {
    const endpoint = 'https://web.push.apple.com/test';
    const envelope = applePush.notification.data;
    for (const message of [envelope, applePush]) {
      const payload = JSON.stringify(message);
      await fetch(sink.url, {
        method: 'POST',
        body: JSON.stringify({ subscription: { endpoint }, payload, options: {} }),
      });
      expect(sink.to(endpoint).at(-1)).toMatchObject({ envelope, payload, bytes: Buffer.byteLength(payload) });
    }
  } finally {
    await sink.close();
  }
});
