# Paid Twice, Still No Cake

A failure-injection lab for reliable background jobs in Node.js. It uses BullMQ, Redis, PostgreSQL and a fake payment provider, and breaks them on purpose in seven ways to show what repeats, what disappears and what survives.

Companion to the article "Reliable Background Jobs in Node.js with BullMQ: Paid Twice, Still No Cake".

## Run it (one command)

You need Docker with Compose v2, and Git to clone the repo. Node isn't needed on your machine.

```bash
docker compose run --rm lab
```

This starts PostgreSQL 18 and Redis 7, installs dependencies inside a Linux container and runs all seven experiments. The container makes `SIGTERM` and `SIGKILL` behave the same on Windows, macOS and Linux. Results are printed and saved to `results/RESULTS.md` and `results/results.json`. While it installs, npm prints a deprecation warning about `node-abort-controller`. It is a warning from a transitive dependency of BullMQ and did not affect the lab's results.

Run one experiment:

```bash
docker compose run --rm lab sh -c "if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi && node run-all.mjs 3"
```

Clean up:

```bash
docker compose down -v
```

## The seven experiments

| #   | Incident                      | What it measures                                                                      |
| --- | ----------------------------- | ------------------------------------------------------------------------------------- |
| 1   | A worker is killed mid-job    | How many times the job body runs; `maxStalledCount` 1 versus 0                        |
| 2   | The card machine fails        | Transient versus permanent errors; retry storm with and without jitter                |
| 3   | Paid twice                    | Provider ledger after a lost response or a crash, with and without an idempotency key |
| 4   | Order saved, job never queued | Naive save-then-enqueue versus a transactional outbox                                 |
| 5   | The last cake slot            | Read-then-write versus one atomic `UPDATE`                                            |
| 6   | A deploy sends SIGTERM        | No handler versus `worker.close()`                                                    |
| 7   | The cake is ready too late    | A job that succeeds after its deadline versus a deadline guard                        |

## What is simulated

- The payment provider (`src/provider.mjs`) is a small HTTP server written for this lab. It is not Stripe. It models an optional `Idempotency-Key` header, a lost response and temporary or permanent errors. Check your real provider's documentation before relying on its behavior.
- Experiment 4 simulates a crash with a thrown exception. The database cannot tell the difference.
- Experiment 5 adds a 5 ms pause between a read and a write to widen a window that always exists.
- Everything runs on one machine. Numbers are from a local lab, not from production.

## Check the fake provider without Docker

```bash
npm install
npm run test:provider
```

## Files

- `src/worker-child.mjs`: the worker process, configured by environment variables
- `src/provider.mjs`: the fake payment provider
- `experiments/`: one file per experiment
- `sql/stuck-orders.sql`: queries for finding stuck work in production
- `compose.yaml`: PostgreSQL, Redis and the Linux lab container

## Versions

The image versions used for the reported results are pinned in `compose.yaml` (PostgreSQL 18.7, Redis 7.4.12, Node 22.23.5). Node, BullMQ, ioredis, pg and PostgreSQL versions are also recorded in `results/RESULTS.md` after each run. If `npm install` reports a BullMQ API difference, open an issue with the error.

## Results

`results/RESULTS.md` (and `results/results.json`) is the latest run, the third of the three runs reported in the article. `results/RESULTS-run1.md` and `results/RESULTS-run2.md` are the earlier runs. Run 1 was produced before a fix to how the report prints the failed reason of a job that was retried and then completed; see the note at the top of that file. Timing-dependent numbers (experiments 2, 5 and 6) will differ on your machine.

## License

[MIT License](LICENSE)
