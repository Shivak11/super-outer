#!/usr/bin/env node
// Splits labelled traces into the part used to write a judge's prompt and the
// part held back to test it. Rows that share a user or a conversation are
// joined into one group, and a group sits on one side only, so no user and no
// conversation appears on both sides. The same group always lands on the same
// side.
//
//   node split-sets.mjs --in <file> --tuning <file> --held-back <file>
//        [--held-back-share 0.5]
//
// Rows are JSON or JSON Lines with a "user" (or "user_id", "userId") and a
// "conversation" (or "session_id", "sessionId") field. A row with neither is
// placed by its own id.
import fs from "node:fs";

import { UserError, parseArgs, readRows, stableHash, startFromCommandLine } from "./langfuse-common.mjs";

const userOf = (row) => row.user ?? row.user_id ?? row.userId;
const conversationOf = (row) => row.conversation ?? row.session_id ?? row.sessionId;

/**
 * The group of each row: rows are joined when they share a user id or a
 * conversation id (union-find). A group is named by its smallest member, so
 * the name does not depend on the order of the rows.
 */
export const groupRows = (rows) => {
  const parent = new Map();
  const find = (node) => {
    if (!parent.has(node)) parent.set(node, node);
    let root = node;
    while (parent.get(root) !== root) root = parent.get(root);
    for (let step = node; parent.get(step) !== root;) { const next = parent.get(step); parent.set(step, root); step = next; }
    return root;
  };
  const union = (a, b) => {
    const [first, second] = [find(a), find(b)];
    if (first === second) return;
    if (first < second) parent.set(second, first); else parent.set(first, second);
  };
  const nodes = rows.map((row) => {
    const user = userOf(row);
    const conversation = conversationOf(row);
    const own = [];
    if (user !== undefined && user !== null && user !== "") own.push(`u:${user}`);
    if (conversation !== undefined && conversation !== null && conversation !== "") own.push(`c:${conversation}`);
    if (!own.length) own.push(`r:${row.id}`);
    for (const node of own) find(node);
    if (own.length === 2) union(own[0], own[1]);
    return own[0];
  });
  return nodes.map(find);
};

/** Places each group by a hash of its name. */
export const splitRows = (rows, { share = 0.5 } = {}) => {
  const tuning = [];
  const heldBack = [];
  const groups = groupRows(rows);
  rows.forEach((row, index) => {
    const fraction = parseInt(stableHash(`eval-design:${groups[index]}`).slice(0, 8), 16) / 0x100000000;
    (fraction < share ? heldBack : tuning).push(row);
  });
  return { tuning, heldBack };
};

export const main = async ({ argv, out, writeFile = (file, text) => fs.writeFileSync(file, text) }) => {
  const options = parseArgs(argv);
  if (!options.in || !options.tuning || !options.heldBack) throw new UserError("Give --in <file>, --tuning <file> and --held-back <file>.");
  const share = options.heldBackShare === undefined ? 0.5 : Number(options.heldBackShare);
  if (!(share > 0 && share < 1)) throw new UserError("--held-back-share must be between 0 and 1.");
  const { tuning, heldBack } = splitRows(readRows(options.in), { share });
  const lines = (rows) => rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : "");
  writeFile(options.tuning, lines(tuning));
  writeFile(options.heldBack, lines(heldBack));
  out(`Split by user and conversation: ${tuning.length} rows for writing the judge, ${heldBack.length} held back for testing it.`);
  return 0;
};

startFromCommandLine(import.meta.url, main);
