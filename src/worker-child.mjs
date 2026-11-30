import { Worker, UnrecoverableError } from 'bullmq';
import { redisConnection, PROVIDER_URL } from './config.mjs';
import { makePool } from './db.mjs';

const env = process.env;
const num = (key, fallback) => Number(env[key] ?? fallback);
const flag = (key) => env[key] === '1';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (message) => console.log(`[worker ${process.pid}] ${message}`);

const pool = makePool(5);

/** Experiments 1 and 6: a slow job that leaves a visible footprint in Postgres. */
async function slowEffect(job) {
  const { orderId } = job.data;
  await pool.query(
    `insert into effects (order_id, kind, pid) values ($1, 'kitchen_started', $2)`,
    [orderId, process.pid],
  );
  await sleep(num('JOB_MS', 4000));
  await pool.query(
    `insert into effects (order_id, kind, pid) values ($1, 'kitchen_finished', $2)`,
    [orderId, process.pid],
  );
  return { done: true };
}

/** Experiments 2, 3 and 7: charge the card, then mark the order paid. */
async function chargeOrder(job) {
  const { orderId, amount, deliverBy } = job.data;

  // Experiment 7: refuse work that cannot finish before the party starts.
  if (flag('DEADLINE_GUARD') && deliverBy && Date.now() > deliverBy - num('MIN_BAKE_MS', 1000)) {
    await pool.query(
      `update orders set status = 'expired', updated_at = now() where id = $1`,
      [orderId],
    );
    throw new UnrecoverableError(`order ${orderId} can no longer be ready in time`);
  }

  await pool.query(
    `update orders set status = 'charging', updated_at = now() where id = $1`,
    [orderId],
  );

  const headers = { 'content-type': 'application/json' };
  if (flag('USE_KEY')) headers['idempotency-key'] = `order-${orderId}-charge`;

  const response = await fetch(`${PROVIDER_URL}/charges`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ orderId, amount }),
    signal: AbortSignal.timeout(3000),
  });

  if (response.status === 402) throw new UnrecoverableError('card declined');
  if (!response.ok) throw new Error(`provider answered ${response.status}`);
  const charge = await response.json();

  // Experiment 3: die right after the money moved, once per order.
  if (flag('CRASH_AFTER_CHARGE')) {
    const first = await pool.query(
      `insert into effects (order_id, kind, pid)
       select $1::text, 'crashed', $2::int
       where not exists (
         select 1 from effects where order_id = $1::text and kind = 'crashed'
       )
       returning id`,
      [orderId, process.pid],
    );
    if (first.rowCount === 1) process.kill(process.pid, 'SIGKILL');
  }

  await pool.query(
    `update orders set status = 'paid', charge_id = $2, updated_at = now() where id = $1`,
    [orderId, charge.id],
  );
  return { chargeId: charge.id };
}

const processors = { 'slow-effect': slowEffect, charge: chargeOrder };
const processor = processors[env.MODE];
if (!processor) throw new Error(`Unknown MODE "${env.MODE}"`);

const worker = new Worker(env.QUEUE, processor, {
  connection: redisConnection({ maxRetriesPerRequest: null }),
  concurrency: num('CONCURRENCY', 1),
  lockDuration: num('LOCK_MS', 30000),
  stalledInterval: num('STALLED_MS', 30000),
  maxStalledCount: num('MAX_STALLED', 1),
});

worker.on('stalled', (jobId) => log(`STALLED job ${jobId}`));
worker.on('failed', (job, err) => log(`FAILED job ${job?.id}: ${err.message}`));
worker.on('completed', (job) => log(`COMPLETED job ${job.id}`));
worker.on('error', (err) => log(`ERROR ${err.message}`));

// Experiment 6: only the graceful variant installs a SIGTERM handler.
if (flag('GRACEFUL')) {
  process.on('SIGTERM', async () => {
    log('SIGTERM received, closing worker and waiting for the active job');
    await worker.close();
    await pool.end();
    log('closed cleanly');
    process.exit(0);
  });
}

await worker.waitUntilReady();
log('READY');
