import { pathToFileURL } from 'node:url';
import { reset, insertOrder } from '../src/db.mjs';
import {
  makeQueue,
  disposeQueue,
  uniqueQueueName,
  spawnWorker,
  waitForFinalState,
  sleep,
} from '../src/lib.mjs';
import { main } from '../src/harness.mjs';

/**
 * Five orders wait in a backed-up queue for 5 seconds. Three have a 4 second
 * deadline and will miss it. Two have a 30 second deadline and are fine.
 */
async function runVariant({ pool, provider }, label, guard) {
  await reset(pool);
  provider.reset({ honorKeys: true });

  const name = uniqueQueueName('exp7');
  const queue = makeQueue(name);
  const now = Date.now();
  const orders = [
    ...['late-1', 'late-2', 'late-3'].map((id) => ({ id, deliverBy: now + 4000 })),
    ...['ok-1', 'ok-2'].map((id) => ({ id, deliverBy: now + 30000 })),
  ];

  try {
    for (const order of orders) {
      await insertOrder(pool, order.id, { deliverBy: order.deliverBy });
      await queue.add('bake', { orderId: order.id, amount: 1200, deliverBy: order.deliverBy }, {
        jobId: order.id,
        attempts: 1,
      });
    }

    await sleep(5000); // the kitchen was busy, the queue backed up

    const worker = spawnWorker({
      QUEUE: name,
      MODE: 'charge',
      USE_KEY: '1',
      CONCURRENCY: '2',
      DEADLINE_GUARD: guard ? '1' : '0',
      MIN_BAKE_MS: '1000',
    });
    await worker.ready;
    for (const order of orders) await waitForFinalState(queue, order.id);

    const { rows } = await pool.query(`
      select
        count(*) filter (where status = 'paid')::int as paid,
        count(*) filter (where status = 'paid' and updated_at > deliver_by)::int as paid_late,
        count(*) filter (where status = 'expired')::int as expired
      from orders`);

    worker.kill('SIGTERM');
    await worker.exited;

    return [label, rows[0].paid, rows[0].paid_late, rows[0].expired, provider.charges().length];
  } finally {
    await disposeQueue(queue);
  }
}

export async function run(ctx) {
  const rows = [
    await runVariant(ctx, 'No deadline check', false),
    await runVariant(ctx, 'Deadline check at the start of the job', true),
  ];
  return {
    id: 7,
    title: 'Experiment 7: the cake is ready after the party starts',
    columns: ['Variant', 'Orders paid', 'Paid after the deadline', 'Orders expired', 'Charges at the provider'],
    rows,
    notes: [
      'Three of five orders have a 4 second deadline and wait 5 seconds in the queue.',
      'The guard refuses a job when fewer than 1000 ms remain, marks the order expired and fails it visibly instead of charging.',
    ],
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main(run);
