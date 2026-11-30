import { pathToFileURL } from 'node:url';
import { reset, insertOrder } from '../src/db.mjs';
import {
  makeQueue,
  disposeQueue,
  uniqueQueueName,
  spawnWorker,
  waitForFinalState,
} from '../src/lib.mjs';
import { main } from '../src/harness.mjs';

// A wide base delay gives jitter room to spread retries over.
const STORM_BASE_MS = 3000;

const workerEnv = (queueName, concurrency) => ({
  QUEUE: queueName,
  MODE: 'charge',
  USE_KEY: '1',
  CONCURRENCY: String(concurrency),
});

/** 2a. A temporary 503 should be retried. A declined card should not. */
async function classifyErrors({ pool, provider }) {
  await reset(pool);
  provider.reset({
    honorKeys: true,
    failFirstFor: { 'cake-503': 2 },
    decline: new Set(['cake-declined']),
  });

  const name = uniqueQueueName('exp2a');
  const queue = makeQueue(name);
  const ids = ['cake-503', 'cake-declined'];
  for (const id of ids) await insertOrder(pool, id);

  try {
    for (const id of ids) {
      await queue.add('bake', { orderId: id, amount: 1200 }, {
        jobId: id,
        attempts: 4,
        backoff: { type: 'exponential', delay: 200 },
      });
    }

    const worker = spawnWorker(workerEnv(name, 2));
    await worker.ready;
    const finals = {};
    for (const id of ids) finals[id] = await waitForFinalState(queue, id);

    const rows = ids.map((id) => {
      const times = provider.requests().filter((r) => r.orderId === id).map((r) => r.at);
      const gaps = times.slice(1).map((t, i) => t - times[i]);
      return [
        id,
        times.length,
        gaps.length ? gaps.join(', ') : '-',
        finals[id].state,
        finals[id].reason || '-',
      ];
    });

    worker.kill('SIGTERM');
    await worker.exited;
    return rows;
  } finally {
    await disposeQueue(queue);
  }
}

/** 2b. Forty jobs fail at the same moment. When do their retries arrive? */
async function retryStorm({ pool, provider }, label, jitter, baseDelayMs) {
  await reset(pool);
  const ids = Array.from({ length: 40 }, (_, i) => `storm-${i}`);
  provider.reset({
    honorKeys: true,
    failFirstFor: Object.fromEntries(ids.map((id) => [id, 1])),
  });

  const name = uniqueQueueName('exp2b');
  const queue = makeQueue(name);
  for (const id of ids) await insertOrder(pool, id);

  try {
    for (const id of ids) {
      await queue.add('bake', { orderId: id, amount: 1200 }, {
        jobId: id,
        attempts: 2,
        backoff: { type: 'exponential', delay: baseDelayMs, ...(jitter ? { jitter } : {}) },
      });
    }

    const worker = spawnWorker(workerEnv(name, 40));
    await worker.ready;
    for (const id of ids) await waitForFinalState(queue, id);

    const retries = provider.requests().filter((r) => r.n === 2).map((r) => r.at);
    const start = Math.min(...retries);
    const spread = Math.max(...retries) - start;
    const buckets = new Map();
    for (const at of retries) {
      const bucket = Math.floor((at - start) / 100);
      buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1);
    }
    const peak = Math.max(...buckets.values());

    worker.kill('SIGTERM');
    await worker.exited;
    return [label, retries.length, `${spread} ms`, peak];
  } finally {
    await disposeQueue(queue);
  }
}

export async function run(ctx) {
  const classified = await classifyErrors(ctx);
  const storm = [
    await retryStorm(ctx, 'exponential, no jitter', 0, STORM_BASE_MS),
    await retryStorm(ctx, 'exponential, jitter 0.5', 0.5, STORM_BASE_MS),
    await retryStorm(ctx, 'exponential, jitter 1', 1, STORM_BASE_MS),
  ];

  return {
    id: 2,
    title: 'Experiment 2: retries, permanent errors and the retry storm',
    columns: ['Order', 'Provider requests', 'Gaps between requests (ms)', 'Final job state', 'Failed reason'],
    rows: classified,
    notes: [
      'Backoff is exponential with a 200 ms base and 4 attempts. cake-503 gets two 503 answers first. cake-declined gets a 402.',
      '',
      `#### Retry storm: 40 jobs fail at the same moment, base delay ${STORM_BASE_MS} ms`,
      '',
      '| Backoff | Retries observed | Time between first and last retry | Most retries in any 100 ms window |',
      '| --- | --- | --- | --- |',
      ...storm.map((row) => `| ${row.join(' | ')} |`),
    ],
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main(run);
