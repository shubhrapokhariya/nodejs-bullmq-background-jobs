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

const ORDER = 'maya-cake';

const VARIANTS = [
  { label: 'Lost response, no idempotency key', useKey: false, drop: true, crash: false },
  { label: 'Lost response, with idempotency key', useKey: true, drop: true, crash: false },
  { label: 'Crash after the charge, no key', useKey: false, drop: false, crash: true },
  { label: 'Crash after the charge, with key', useKey: true, drop: false, crash: true },
];

async function runVariant({ pool, provider }, variant) {
  await reset(pool);
  provider.reset({ honorKeys: true, dropFirstResponse: variant.drop });
  await insertOrder(pool, ORDER);

  const name = uniqueQueueName('exp3');
  const queue = makeQueue(name);
  const env = {
    QUEUE: name,
    MODE: 'charge',
    USE_KEY: variant.useKey ? '1' : '0',
    CRASH_AFTER_CHARGE: variant.crash ? '1' : '0',
    LOCK_MS: '2000',
    STALLED_MS: '1000',
    MAX_STALLED: '1',
  };

  try {
    await queue.add('bake', { orderId: ORDER, amount: 1200 }, {
      jobId: ORDER,
      attempts: 3,
      backoff: { type: 'fixed', delay: 300 },
    });

    const workers = [];
    const first = spawnWorker(env);
    workers.push(first);
    // In the crash variants the worker can die before it ever prints READY.
    if (variant.crash) first.ready.catch(() => {});
    else await first.ready;

    if (variant.crash) {
      await first.exited; // the worker kills itself right after the charge
      const second = spawnWorker(env);
      workers.push(second);
      await second.ready;
    }

    const final = await waitForFinalState(queue, ORDER);
    const { rows } = await pool.query('select status from orders where id = $1', [ORDER]);
    const charges = provider.chargesFor(ORDER);

    for (const w of workers) {
      if (w.proc.exitCode === null && w.proc.signalCode === null) {
        w.kill('SIGTERM');
        await w.exited;
      }
    }

    return [
      variant.label,
      charges,
      rows[0]?.status ?? '-',
      final.state,
      charges === 1 ? 'charged once' : `charged ${charges} times`,
    ];
  } finally {
    await disposeQueue(queue);
  }
}

export async function run(ctx) {
  const rows = [];
  for (const variant of VARIANTS) rows.push(await runVariant(ctx, variant));

  return {
    id: 3,
    title: 'Experiment 3: paid twice (simulated provider that honors Idempotency-Key)',
    columns: ['Variant', 'Charges in the provider ledger', 'Order status', 'Job state', 'Verdict'],
    rows,
    notes: [
      'The provider is a simulation. It records a charge, then either drops the response or the worker dies right after the answer arrives.',
      'The job ID is the same in every attempt. It does not stop the provider from charging twice. Only the idempotency key does.',
    ],
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main(run);
