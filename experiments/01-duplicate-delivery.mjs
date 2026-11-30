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

/**
 * Chapter 1: the same ticket reaches a kitchen helper twice.
 * Worker 1 starts a 4 second job and is killed with SIGKILL right after it begins.
 * Worker 2 starts later. Does the job run again?
 */
async function runVariant({ pool }, label, maxStalled) {
  await reset(pool);
  const name = uniqueQueueName('exp1');
  const queue = makeQueue(name);

  const env = {
    QUEUE: name,
    MODE: 'slow-effect',
    JOB_MS: '4000',
    LOCK_MS: '2000',
    STALLED_MS: '1000',
    MAX_STALLED: String(maxStalled),
  };

  try {
    await queue.add('bake', { orderId: 'cake-1' }, { jobId: 'cake-1' });

    const worker1 = spawnWorker(env);
    await worker1.ready;
    await waitFor(async () => (await countEffects(pool, 'cake-1', 'kitchen_started')) > 0, {
      label: 'worker 1 to start the job',
    });

    worker1.kill('SIGKILL'); // a crash, not a polite shutdown
    await worker1.exited;

    const worker2 = spawnWorker(env);
    await worker2.ready;
    const final = await waitForFinalState(queue, 'cake-1');

    const stalledEvents = [...worker1.lines, ...worker2.lines].filter((l) => l.includes('STALLED')).length;
    const row = [
      label,
      await countEffects(pool, 'cake-1', 'kitchen_started'),
      await countEffects(pool, 'cake-1', 'kitchen_finished'),
      final.state,
      stalledEvents,
      final.reason ? final.reason.slice(0, 60) : '-',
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
    await runVariant(ctx, 'maxStalledCount 1 (default)', 1),
    await runVariant(ctx, 'maxStalledCount 0', 0),
  ];
  return {
    id: 1,
    title: 'Experiment 1: kill the worker mid-job (lockDuration 2000 ms, job takes 4000 ms)',
    columns: ['Variant', 'Kitchen started', 'Kitchen finished', 'Final job state', 'Stalled events seen', 'Failed reason'],
    rows,
    notes: [
      'The first worker is killed with SIGKILL right after the job body starts. A second worker takes over.',
      '"Kitchen started" counts how many times the job body began. More than 1 means the work was repeated.',
    ],
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main(run);
