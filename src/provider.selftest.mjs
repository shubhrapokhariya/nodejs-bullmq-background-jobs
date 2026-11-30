import assert from 'node:assert/strict';
import { createProvider } from './provider.mjs';

const PORT = 4099;
const provider = createProvider(PORT);
await provider.start();

const post = (orderId, key) =>
  fetch(`http://127.0.0.1:${PORT}/charges`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    body: JSON.stringify({ orderId, amount: 1200 }),
  });

try {
  // 1. No key: two requests are two charges.
  provider.reset({ honorKeys: true });
  await post('a');
  await post('a');
  assert.equal(provider.chargesFor('a'), 2, 'without a key every request charges');

  // 2. Same key: the second request replays the first result.
  provider.reset({ honorKeys: true });
  const first = await (await post('b', 'order-b')).json();
  const second = await (await post('b', 'order-b')).json();
  assert.equal(provider.chargesFor('b'), 1, 'with a key the retry must not charge again');
  assert.equal(second.id, first.id);
  assert.equal(second.replayed, true);

  // 3. Lost response: the charge exists, the client sees a network error.
  provider.reset({ honorKeys: true, dropFirstResponse: true });
  await assert.rejects(post('c', 'order-c'), 'first response must be lost');
  assert.equal(provider.chargesFor('c'), 1, 'the charge was recorded before the drop');
  const retry = await post('c', 'order-c');
  assert.equal(retry.status, 200);
  assert.equal(provider.chargesFor('c'), 1, 'keyed retry replays instead of charging');

  // 4. Lost response without a key: paid twice.
  provider.reset({ honorKeys: true, dropFirstResponse: true });
  await assert.rejects(post('d'));
  await post('d');
  assert.equal(provider.chargesFor('d'), 2);

  // 5. 503 first, then success; and a permanent decline.
  provider.reset({ failFirstFor: { e: 2 }, decline: new Set(['f']) });
  assert.equal((await post('e')).status, 503);
  assert.equal((await post('e')).status, 503);
  assert.equal((await post('e')).status, 200);
  assert.equal((await post('f')).status, 402);
  assert.equal(provider.chargesFor('f'), 0);

  console.log('provider self-test: all 5 checks passed');
} finally {
  await provider.stop();
}
