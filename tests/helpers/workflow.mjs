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

/** The names GitHub shows for a job: one per matrix leg, over the os and shard axes, in GitHub's order. */
export const jobNames = (block) => {
  const name = block.match(/^ {4}name: (.+)$/m)?.[1]?.trim() ?? "";
  const axis = (key) => block.match(new RegExp(`^ {8}${key}: \\[(.+)\\]$`, "m"))?.[1]?.split(",").map((value) => value.trim());
  let names = [name];
  for (const key of ["os", "shard"]) {
    const legs = axis(key);
    const placeholder = `\${{ matrix.${key} }}`;
    if (legs && name.includes(placeholder)) names = names.flatMap((partial) => legs.map((leg) => partial.replace(placeholder, leg)));
  }
  return names;
};
