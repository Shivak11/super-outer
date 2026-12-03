/** Reads job ids and the names GitHub shows from the CI workflow's two-space indentation, with no YAML parser. */
export const jobBlocks = (text) => {
  const body = text.slice(text.indexOf("\njobs:\n") + "\njobs:\n".length);
  const blocks = {};
  let current = null;
  for (const line of body.split("\n")) {
    const id = line.match(/^ {2}([a-z0-9-]+):\s*$/);
    if (id) { current = id[1]; blocks[current] = ""; continue; }
    if (current) blocks[current] += `${line}\n`;
  }
  return blocks;
};

/** The names GitHub shows for a job: one per matrix leg. */
export const jobNames = (block) => {
  const name = block.match(/^ {4}name: (.+)$/m)?.[1]?.trim() ?? "";
  const legs = block.match(/^ {8}os: \[(.+)\]$/m)?.[1]?.split(",").map((value) => value.trim());
  return legs && name.includes("${{ matrix.os }}") ? legs.map((leg) => name.replace("${{ matrix.os }}", leg)) : [name];
};
