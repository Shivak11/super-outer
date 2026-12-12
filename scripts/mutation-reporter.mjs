/**
 * A node:test reporter for scripts/mutation.mjs: one JSON line per finished
 * test, with the file, the name, whether it passed and, for a failure, how it
 * failed. The runner reads these lines to tell which tests a mutant broke.
 * Node >= 20, no dependencies.
 */
export default async function* mutationReporter(source) {
  for await (const event of source) {
    if (event.type !== "test:pass" && event.type !== "test:fail") continue;
    const data = event.data ?? {};
    const error = data.details?.error;
    yield `${JSON.stringify({
      ok: event.type === "test:pass",
      file: data.file ?? null,
      name: String(data.name ?? ""),
      nesting: data.nesting ?? 0,
      skip: Boolean(data.skip),
      todo: Boolean(data.todo),
      failure: event.type === "test:fail" ? String(error?.failureType ?? "error") : null,
      message: event.type === "test:fail" ? String(error?.cause?.message ?? error?.message ?? "").slice(0, 300) : null,
    })}\n`;
  }
}
