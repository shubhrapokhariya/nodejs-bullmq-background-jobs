export const DATABASE_URL =
  process.env.DATABASE_URL ?? 'postgres://bakery:bakery@localhost:5433/bakery';

export const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6380';

export const PROVIDER_PORT = Number(process.env.PROVIDER_PORT ?? 4010);
export const PROVIDER_URL = `http://127.0.0.1:${PROVIDER_PORT}`;

const redisUrl = new URL(REDIS_URL);

/** Connection options for BullMQ (it opens its own Redis connections). */
export const redisConnection = (extra = {}) => ({
  host: redisUrl.hostname,
  port: Number(redisUrl.port || 6379),
  ...extra,
});
