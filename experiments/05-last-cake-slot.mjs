import { pathToFileURL } from 'node:url';
import { reset } from '../src/db.mjs';
import { sleep } from '../src/lib.mjs';
import { main } from '../src/harness.mjs';

const SLOTS = 3;
const ATTEMPTS = 20;

/** Read the number, think about it for a moment, write back the number minus one. */
async function reserveNaive(pool, orderId) {
  const { rows } = await pool.query('select remaining from slots where id = 1');
  if (rows[0].remaining <= 0) return false;
  await sleep(5); // stands in for a network call between the read and the write
  await pool.query('update slots set remaining = $1 where id = 1', [rows[0].remaining - 1]);
  await pool.query(`insert into effects (order_id, kind) values ($1, 'slot_reserved')`, [orderId]);
  return true;
}

/** Let the database decide, in one statement, whether a slot was available. */
async function reserveAtomic(pool, orderId) {
  const result = await pool.query(
    'update slots set remaining = remaining - 1 where id = 1 and remaining > 0 returning remaining',
  );
  if (result.rowCount === 0) return false;
  await pool.query(`insert into effects (order_id, kind) values ($1, 'slot_reserved')`, [orderId]);
  return true;
}

async function runVariant({ pool }, label, reserve) {
  await reset(pool);
  await pool.query('insert into slots (id, remaining) values (1, $1)', [SLOTS]);

  const results = await Promise.all(
    Array.from({ length: ATTEMPTS }, (_, i) => reserve(pool, `order-${i}`)),
  );
  const reserved = results.filter(Boolean).length;
  const { rows } = await pool.query('select remaining from slots where id = 1');

  return [label, SLOTS, ATTEMPTS, reserved, rows[0].remaining, Math.max(0, reserved - SLOTS)];
}

export async function run(ctx) {
  const rows = [
    await runVariant(ctx, 'Naive: read, then write', reserveNaive),
    await runVariant(ctx, 'Atomic: UPDATE ... WHERE remaining > 0', reserveAtomic),
  ];

  return {
    id: 5,
    title: 'Experiment 5: who gets the last cake slot',
    columns: ['Variant', 'Slots available', 'Concurrent attempts', 'Reservations granted', 'Slots left in the table', 'Oversold'],
    rows,
    notes: [
      'The naive variant waits 5 ms between the read and the write. That widens a window that always exists, so the race shows up reliably in a lab.',
      'Twenty concurrent attempts on one connection pool stand in for several workers handling jobs at the same time.',
    ],
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main(run);
