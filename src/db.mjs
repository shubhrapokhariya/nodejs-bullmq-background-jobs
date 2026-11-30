import pg from 'pg';
import { DATABASE_URL } from './config.mjs';

export function makePool(max = 10) {
  return new pg.Pool({ connectionString: DATABASE_URL, max });
}

const SCHEMA = `
create table if not exists orders (
  id          text primary key,
  status      text not null,
  deliver_by  timestamptz,
  charge_id   text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists effects (
  id        bigserial primary key,
  order_id  text not null,
  kind      text not null,
  pid       int,
  at        timestamptz not null default now()
);

create table if not exists outbox (
  id         bigserial primary key,
  order_id   text not null,
  payload    jsonb not null,
  created_at timestamptz not null default now(),
  sent_at    timestamptz
);

create table if not exists slots (
  id         int primary key,
  remaining  int not null
);
`;

export async function setup(pool) {
  await pool.query(SCHEMA);
}

/** Wipe every table so each experiment starts from a clean kitchen. */
export async function reset(pool) {
  await pool.query('truncate orders, effects, outbox, slots restart identity');
}

export async function insertOrder(pool, id, { deliverBy = null, status = 'received' } = {}) {
  await pool.query(
    'insert into orders (id, status, deliver_by) values ($1, $2, $3)',
    [id, status, deliverBy ? new Date(deliverBy) : null],
  );
}

export async function countEffects(pool, orderId, kind) {
  const { rows } = await pool.query(
    'select count(*)::int as n from effects where order_id = $1 and kind = $2',
    [orderId, kind],
  );
  return rows[0].n;
}
