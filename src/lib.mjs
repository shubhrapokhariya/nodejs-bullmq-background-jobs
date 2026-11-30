import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Queue } from "bullmq";
import { redisConnection } from "./config.mjs";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll until fn() returns something truthy, then return it. */
export async function waitFor(
  fn,
  { timeoutMs = 20000, everyMs = 100, label = "condition" } = {},
) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await fn();
    if (value) return value;
    await sleep(everyMs);
  }
  throw new Error(`Timed out after ${timeoutMs} ms waiting for ${label}`);
}

export function uniqueQueueName(tag) {
  return `${tag}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function makeQueue(name) {
  return new Queue(name, { connection: redisConnection() });
}

/** Remove a queue's keys from Redis. Never let cleanup fail an experiment. */
export async function disposeQueue(queue) {
  try {
    await queue.obliterate({ force: true });
  } catch {
    /* ignore */
  }
  await queue.close();
}

const WORKER_FILE = fileURLToPath(
  new URL("./worker-child.mjs", import.meta.url),
);

/**
 * Start a worker as a separate OS process so we can SIGKILL it like a real crash.
 * Returns the process, its captured log lines, and promises for ready/exit.
 */
export function spawnWorker(env) {
  const proc = spawn(process.execPath, [WORKER_FILE], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const lines = [];
  const collect = (buffer) => {
    for (const line of buffer.toString().split(/\r?\n/)) {
      if (line.trim()) lines.push(line);
    }
  };
  proc.stdout.on("data", collect);
  proc.stderr.on("data", collect);

  const exited = new Promise((resolve) => {
    proc.on("exit", (code, signal) =>
      resolve({ code, signal, at: Date.now() }),
    );
  });

  const ready = waitFor(() => lines.some((l) => l.includes("READY")), {
    timeoutMs: 20000,
    label: "worker READY",
  });

  return {
    proc,
    lines,
    exited,
    ready,
    kill: (signal = "SIGKILL") => proc.kill(signal),
  };
}

/** Wait until a job is completed or failed and return its final state. */
export async function waitForFinalState(queue, jobId, timeoutMs = 40000) {
  return waitFor(
    async () => {
      const job = await queue.getJob(jobId);
      if (!job) return null;
      const state = await job.getState();
      if (state === "completed" || state === "failed") {
        // A job that failed and later succeeded keeps its old failedReason, so only report it for failed jobs.
        return {
          state,
          reason: state === "failed" ? (job.failedReason ?? "") : "",
        };
      }
      return null;
    },
    { timeoutMs, label: `job ${jobId} to finish` },
  );
}
