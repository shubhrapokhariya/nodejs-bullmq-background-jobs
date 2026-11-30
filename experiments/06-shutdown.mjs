import { pathToFileURL } from 'node:url';
import { reset, countEffects } from '../src/db.mjs';
import {
  makeQueue,
  disposeQueue,
  uniqueQueueName,
  spawnWorker,
  waitFor,
  waitForFinalState,
} from '../src/lib.mjs';
import { main } from '../src/harness.mjs';

/** A deploy sends SIGTERM to a worker that is halfway through a 3 second job. */
async function runVariant({ pool }, label, graceful) {
  await reset(pool);
  const name = uniqueQueueName('exp6');
  const queue = makeQueue(name);
  const env = {
    QUEUE: name,
    MODE: 'slow-effect',
    JOB_MS: '3000',
    LOCK_MS: '2000',
    STALLED_MS: '1000',
    MAX_STALLED: '1',
    GRACEFUL: graceful ? '1' : '0',
  };

  try {
    await queue.add('bake', { orderId: 'cake-1' }, { jobId: 'cake-1' });

    const worker1 = spawnWorker(env);
    await worker1.ready;
    await waitFor(async () => (await countEffects(pool, 'cake-1', 'kitchen_started')) > 0, {
      label: 'worker 1 to start the job',
    });

    const signalSentAt = Date.now();
    worker1.kill('SIGTERM');
    const exit = await worker1.exited;

    // The replacement worker from the new deploy.
    const worker2 = spawnWorker(env);
    await worker2.ready;
    const final = await waitForFinalState(queue, 'cake-1');
    const completedAfter = Date.now() - signalSentAt;

    const row = [
      label,
      `${exit.at - signalSentAt} ms`,
      await countEffects(pool, 'cake-1', 'kitchen_started'),
      await countEffects(pool, 'cake-1', 'kitchen_finished'),
      final.state,
      `${completedAfter} ms`,
    ];

    worker2.kill('SIGTERM');
    await worker2.exited;
    return row;
  } finally {
    await disposeQueue(queue);
  }
}

export async function run(ctx) {
  const rows = [
    await runVariant(ctx, 'No SIGTERM handler', false),
    await runVariant(ctx, 'SIGTERM handler calls worker.close()', true),
  ];
  return {
    id: 6,
    title: 'Experiment 6: the kitchen closes in the middle of an order (3000 ms job)',
    columns: ['Variant', 'Old worker exited after', 'Kitchen started', 'Kitchen finished', 'Job state', 'Job completed after SIGTERM'],
    rows,
    notes: [
      'Run this inside the Linux container. On Windows, Node cannot deliver SIGTERM to a child process as a catchable signal.',
      'Kitchen started above 1 means the job body began twice. See the graceful shutdown article for how HTTP servers handle the same signal.',
    ],
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main(run);
