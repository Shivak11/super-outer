#!/usr/bin/env node
// Puts the dashboard's data into the bundled page and writes it out.
//
//   node fill-dashboard.mjs --data <data.json> --out <dashboard.html> [--template <file>]
//
// The data goes into the page as JSON with every "<" written as \u003c, so no
// text from a trace can close the script block. The page itself shows all
// text through textContent.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { UserError, parseArgs, startFromCommandLine, writePrivateFile } from "./langfuse-common.mjs";

const TEMPLATE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "assets", "dashboard-template.html");
const DATA_BLOCK = /(<script type="application\/json" id="data">)[\s\S]*?(<\/script>)/;

/** JSON that is safe inside a script element. */
export const embedJson = (value) => JSON.stringify(value, null, 2)
  .replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026")
  .replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/** The template with its data block replaced. */
export const fillTemplate = (template, data) => {
  if (!DATA_BLOCK.test(template)) throw new UserError("The template has no data block to fill.");
  return template.replace(DATA_BLOCK, (_, open, close) => `${open}\n${embedJson(data)}\n${close}`);
};

export const main = async ({ argv, out }) => {
  const options = parseArgs(argv);
  if (!options.data || !options.out) throw new UserError("Give --data <data.json> and --out <dashboard.html>.");
  let data;
  try { data = JSON.parse(fs.readFileSync(options.data, "utf8")); } catch { throw new UserError("The data file is not valid JSON."); }
  const html = fillTemplate(fs.readFileSync(options.template ?? TEMPLATE, "utf8"), data);
  writePrivateFile(options.out, html);
  out(`Dashboard written to ${options.out}. Open that file in a browser.`);
  return 0;
};

startFromCommandLine(import.meta.url, main);
