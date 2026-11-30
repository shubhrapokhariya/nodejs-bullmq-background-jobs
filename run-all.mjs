import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { withContext, toMarkdown } from './src/harness.mjs';
import { run as exp1 } from './experiments/01-duplicate-delivery.mjs';
import { run as exp2 } from './experiments/02-retries-and-backoff.mjs';
import { run as exp3 } from './experiments/03-paid-twice.mjs';
import { run as exp4 } from './experiments/04-outbox.mjs';
import { run as exp5 } from './experiments/05-last-cake-slot.mjs';
import { run as exp6 } from './experiments/06-shutdown.mjs';
import { run as exp7 } from './experiments/07-deadline.mjs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const experiments = [exp1, exp2, exp3, exp4, exp5, exp6, exp7];
const only = process.argv[2] ? Number(process.argv[2]) : null;

function versionOf(pkg) {
  try {
    return require(`${pkg}/package.json`).version;
  } catch {
    return 'unknown';
  }
}

let postgresVersion = 'unknown';

const results = await withContext(async (ctx) => {
  const out = [];
  postgresVersion = (await ctx.pool.query('select version()')).rows[0].version.split(',')[0];
  for (const [index, run] of experiments.entries()) {
    if (only && only !== index + 1) continue;
    console.log(`Running experiment ${index + 1} of ${experiments.length}...`);
    const result = await run(ctx);
    console.log('\n' + toMarkdown(result));
    out.push(result);
  }
  return out;
});

const header = [
  '# Results',
  '',
  `Run on: ${new Date().toISOString()}`,
  `Node: ${process.version} (${process.platform}/${process.arch}, ${os.cpus().length} CPUs)`,
  `bullmq: ${versionOf('bullmq')}, ioredis: ${versionOf('ioredis')}, pg: ${versionOf('pg')}`,
  `Server: ${postgresVersion}`,
  'Redis image: see compose.yaml (run "docker compose exec redis redis-server --version" while it is up).',
  '',
].join('\n');

await mkdir('results', { recursive: true });
await writeFile('results/RESULTS.md', header + results.map(toMarkdown).join('\n'));
await writeFile('results/results.json', JSON.stringify(results, null, 2));
console.log('Wrote results/RESULTS.md and results/results.json');
