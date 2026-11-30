import { pathToFileURL } from 'node:url';
import { reset } from '../src/db.mjs';
import { makeQueue, disposeQueue, uniqueQueueName } from '../src/lib.mjs';
import { main } from '../src/harness.mjs';

const TOTAL = 20;
const idFor = (i) => `cake-${i}`;

/** The naive way: write the order, then write the job. Two systems, no shared transaction. */
async function placeOrderNaive(pool, queue, id, { crashBetween }) {
  await pool.query(`insert into orders (id, status) values ($1, 'received')`, [id]);
  if (crashBetween) throw new Error('simulated crash between the two writes');
  await queue.add('bake', { orderId: id, amount: 1200 }, { jobId: id });
}

/** The outbox way: the order and the "please publish this" note commit together. */
async function placeOrderOutbox(pool, id) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`insert into orders (id, status) values ($1, 'received')`, [id]);
    await client.query(`insert into outbox (order_id, payload) values ($1, $2)`, [
      id,
      JSON.stringify({ orderId: id, amount: 1200 }),
    ]);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

/** Publish pending outbox rows. Safe to run twice because the job ID is the order ID. */
async function dispatchOnce(pool, queue, stats, { crashAfterAddFor = null } = {}) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    const { rows } = await client.query(
      `select id, order_id, payload from outbox
       where sent_at is null order by id limit 50 for update skip locked`,
    );
    for (const row of rows) {
      await queue.add('bake', row.payload, { jobId: row.order_id });
      stats.addCalls += 1;
      if (row.order_id === crashAfterAddFor) {
        throw new Error('simulated crash after add() but before marking the row sent');
      }
      await client.query('update outbox set sent_at = now() where id = $1', [row.id]);
    }
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

async function countOrdersWithoutJob(queue) {
  let missing = 0;
  for (let i = 1; i <= TOTAL; i += 1) {
    if (!(await queue.getJob(idFor(i)))) missing += 1;
  }
  return missing;
}

async function totalJobs(queue) {
  const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed');
  return Object.values(counts).reduce((sum, n) => sum + n, 0);
}

export async function run({ pool }) {
  // Variant A: naive. Every 5th request "crashes" between the two writes.
  await reset(pool);
  const queueA = makeQueue(uniqueQueueName('exp4a'));
  let crashes = 0;
  try {
    for (let i = 1; i <= TOTAL; i += 1) {
      const crashBetween = i % 5 === 0;
      try {
        await placeOrderNaive(pool, queueA, idFor(i), { crashBetween });
      } catch {
        crashes += 1;
      }
    }
    const { rows } = await pool.query('select count(*)::int as n from orders');
    var naiveRow = [
      'Naive: save order, then add job',
      rows[0].n,
      await totalJobs(queueA),
      await countOrdersWithoutJob(queueA),
      'n/a',
    ];
  } finally {
    await disposeQueue(queueA);
  }

  // Variant B: outbox, with a crash after add() on cake-7, then a second dispatcher run.
  await reset(pool);
  const queueB = makeQueue(uniqueQueueName('exp4b'));
  const stats = { addCalls: 0 };
  try {
    for (let i = 1; i <= TOTAL; i += 1) await placeOrderOutbox(pool, idFor(i));

    await dispatchOnce(pool, queueB, stats, { crashAfterAddFor: idFor(7) }).catch(() => {});
    await dispatchOnce(pool, queueB, stats);

    const { rows } = await pool.query('select count(*)::int as n from orders');
    var outboxRow = [
      'Outbox: order and outbox row in one transaction',
      rows[0].n,
      await totalJobs(queueB),
      await countOrdersWithoutJob(queueB),
      stats.addCalls,
    ];
  } finally {
    await disposeQueue(queueB);
  }

  return {
    id: 4,
    title: 'Experiment 4: the order that never became a job',
    columns: ['Variant', 'Orders saved', 'Jobs in the queue', 'Orders without a job', 'add() calls made'],
    rows: [naiveRow, outboxRow],
    notes: [
      `The naive variant simulates ${crashes} crashes (every 5th request) between the two writes.`,
      'The outbox variant crashes the dispatcher once after add() for cake-7. The next run adds everything again.',
      'Duplicate add() calls are ignored because the job ID is the order ID and the original job still exists. Once a job is removed, the same ID can be added again.',
    ],
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main(run);
