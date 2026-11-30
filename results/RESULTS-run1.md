# Results

Run on: 2026-11-29T15:38:50.318Z
Node: v22.23.5 (linux/x64, 8 CPUs)
bullmq: 6.7.10, ioredis: 6.1.0, pg: 8.23.1
Server: PostgreSQL 18.7 on x86_64-pc-linux-musl
Redis image: see compose.yaml (run "docker compose exec redis redis-server --version" while it is up).

### Experiment 1: kill the worker mid-job (lockDuration 2000 ms, job takes 4000 ms)

| Variant                     | Kitchen started | Kitchen finished | Final job state | Stalled events seen | Failed reason                         |
| --------------------------- | --------------- | ---------------- | --------------- | ------------------- | ------------------------------------- |
| maxStalledCount 1 (default) | 2               | 1                | completed       | 1                   | -                                     |
| maxStalledCount 0           | 1               | 0                | failed          | 1                   | job stalled more than allowable limit |

- The first worker is killed with SIGKILL right after the job body starts. A second worker takes over.
- "Kitchen started" counts how many times the job body began. More than 1 means the work was repeated.

### Experiment 2: retries, permanent errors and the retry storm

| Order         | Provider requests | Gaps between requests (ms) | Final job state | Failed reason         |
| ------------- | ----------------- | -------------------------- | --------------- | --------------------- |
| cake-503      | 3                 | 266, 464                   | completed       | provider answered 503 |
| cake-declined | 1                 | -                          | failed          | card declined         |

- Backoff is exponential with a 200 ms base and 4 attempts. cake-503 gets two 503 answers first. cake-declined gets a 402.

#### Retry storm: 40 jobs fail at the same moment, base delay 3000 ms

| Backoff                 | Retries observed | Time between first and last retry | Most retries in any 100 ms window |
| ----------------------- | ---------------- | --------------------------------- | --------------------------------- |
| exponential, no jitter  | 40               | 95 ms                             | 40                                |
| exponential, jitter 0.5 | 40               | 1315 ms                           | 7                                 |
| exponential, jitter 1   | 40               | 2872 ms                           | 5                                 |

### Experiment 3: paid twice (simulated provider that honors Idempotency-Key)

| Variant                             | Charges in the provider ledger | Order status | Job state | Verdict         |
| ----------------------------------- | ------------------------------ | ------------ | --------- | --------------- |
| Lost response, no idempotency key   | 2                              | paid         | completed | charged 2 times |
| Lost response, with idempotency key | 1                              | paid         | completed | charged once    |
| Crash after the charge, no key      | 2                              | paid         | completed | charged 2 times |
| Crash after the charge, with key    | 1                              | paid         | completed | charged once    |

- The provider is a simulation. It records a charge, then either drops the response or the worker dies right after the answer arrives.
- The job ID is the same in every attempt. It does not stop the provider from charging twice. Only the idempotency key does.

### Experiment 4: the order that never became a job

| Variant                                         | Orders saved | Jobs in the queue | Orders without a job | add() calls made |
| ----------------------------------------------- | ------------ | ----------------- | -------------------- | ---------------- |
| Naive: save order, then add job                 | 20           | 16                | 4                    | n/a              |
| Outbox: order and outbox row in one transaction | 20           | 20                | 0                    | 27               |

- The naive variant simulates 4 crashes (every 5th request) between the two writes.
- The outbox variant crashes the dispatcher once after add() for cake-7. The next run adds everything again.
- Duplicate add() calls are ignored because the job ID is the order ID and the original job still exists. Once a job is removed, the same ID can be added again.

### Experiment 5: who gets the last cake slot

| Variant                                | Slots available | Concurrent attempts | Reservations granted | Slots left in the table | Oversold |
| -------------------------------------- | --------------- | ------------------- | -------------------- | ----------------------- | -------- |
| Naive: read, then write                | 3               | 20                  | 20                   | 0                       | 17       |
| Atomic: UPDATE ... WHERE remaining > 0 | 3               | 20                  | 3                    | 0                       | 0        |

- The naive variant waits 5 ms between the read and the write. That widens a window that always exists, so the race shows up reliably in a lab.
- Twenty concurrent attempts on one connection pool stand in for several workers handling jobs at the same time.

### Experiment 6: the kitchen closes in the middle of an order (3000 ms job)

| Variant                              | Old worker exited after | Kitchen started | Kitchen finished | Job state | Job completed after SIGTERM |
| ------------------------------------ | ----------------------- | --------------- | ---------------- | --------- | --------------------------- |
| No SIGTERM handler                   | 5 ms                    | 2               | 1                | completed | 5477 ms                     |
| SIGTERM handler calls worker.close() | 2939 ms                 | 1               | 1                | completed | 3348 ms                     |

- Run this inside the Linux container. On Windows, Node cannot deliver SIGTERM to a child process as a catchable signal.
- Kitchen started above 1 means the job body began twice. See the graceful shutdown article for how HTTP servers handle the same signal.

### Experiment 7: the cake is ready after the party starts

| Variant                                | Orders paid | Paid after the deadline | Orders expired | Charges at the provider |
| -------------------------------------- | ----------- | ----------------------- | -------------- | ----------------------- |
| No deadline check                      | 5           | 3                       | 0              | 5                       |
| Deadline check at the start of the job | 2           | 0                       | 3              | 2                       |

- Three of five orders have a 4 second deadline and wait 5 seconds in the queue.
- The guard refuses a job when fewer than 1000 ms remain, marks the order expired and fails it visibly instead of charging.
