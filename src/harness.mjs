import { createProvider } from "./provider.mjs";
import { makePool, setup } from "./db.mjs";
import { PROVIDER_PORT } from "./config.mjs";

/** Create the shared context (Postgres pool and fake provider), run fn, clean up. */
export async function withContext(fn) {
  const pool = makePool(30);
  const provider = createProvider(PROVIDER_PORT);
  try {
    await setup(pool);
    await provider.start();
    return await fn({ pool, provider });
  } finally {
    await provider.stop();
    await pool.end();
  }
}

/** Render one experiment result as a Markdown section. */
export function toMarkdown(result) {
  const header = `| ${result.columns.join(" | ")} |`;
  const divider = `| ${result.columns.map(() => "---").join(" | ")} |`;
  const body = result.rows.map(
    (row) => `| ${row.map((cell) => String(cell)).join(" | ")} |`,
  );
  // Plain notes become bullets. Blank lines, headings and table rows are already Markdown.
  const isRawMarkdown = (note) =>
    note === "" || note.startsWith("#") || note.startsWith("|");
  const notes = (result.notes ?? [])
    .map((note) => (isRawMarkdown(note) ? note : `- ${note}`))
    .join("\n");
  return (
    [`### ${result.title}`, "", header, divider, ...body, "", notes]
      .join("\n")
      .trimEnd() + "\n"
  );
}

/** Used at the bottom of every experiment file so it can run on its own. */
export async function main(run) {
  const result = await withContext(run);
  console.log("\n" + toMarkdown(result));
}
