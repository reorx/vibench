import { expect, it } from '@vibench/test-kit';
import { createApiClient } from '../../web/src/lib/api/client.ts';
import { expectedReviewContract, reviewContract } from '../../web/test/support/review-contract.ts';
import { coordinatorProject } from './support/coordinator.ts';
import { reviewing } from './support/reviews.ts';

it('真实 Web 客户端经 HTTP 执行和 FakeServer 相同的文件审阅操作', async () => {
  const env = await coordinatorProject();
  const { server } = env;
  const { id, submit, call } = await reviewing(env);
  const api = createApiClient({
    fetch: (path, init) =>
      fetch(server.url + path, { ...init, headers: { ...server.api.headers(), ...init?.headers } }),
  });
  const result = await reviewContract(api, id, {
    submit: (name, { title, forUser, kind }) =>
      submit(name, { title, for_user: forUser, ...(kind && { kind }) }, title),
    ask: (artifacts, note) => expect(call('request_review', { artifacts, note }).ok).toBe(true),
    withdraw: (artifacts, reason) => expect(call('withdraw_review', { artifacts, reason }).ok).toBe(true),
  });
  expect(result).toEqual(expectedReviewContract);
});
