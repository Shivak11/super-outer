/**
 * How much computing a piece of work took, in milliseconds of this process's
 * CPU time (user plus system), not of the wall clock.
 *
 * The speed guards in this suite protect one promise: the work grows in
 * proportion to the input, never with its square (a pattern that backtracks,
 * a rescan from every word). They used to read the wall clock, which also
 * counts the time this process waits for a processor while other processes
 * run. On a loaded machine (a full `npm run verify`, several agents at once)
 * that wait alone passed the bounds, so the guards failed with no fault in
 * the code, and the repository told people to rerun them alone. CPU time
 * leaves the wait out. Squared growth still shows: on 50,000 characters it
 * costs seconds of computing, against milliseconds for linear work.
 */

const used = (start) => {
  const { user, system } = process.cpuUsage(start);
  return (user + system) / 1000;
};

/** CPU milliseconds `work` took. */
export function cpuMs(work) {
  const start = process.cpuUsage();
  work();
  return used(start);
}

/** CPU milliseconds an async `work` took, with its result. Only this process's computing counts. */
export async function cpuMsAsync(work) {
  const start = process.cpuUsage();
  const value = await work();
  return { ms: used(start), value };
}
