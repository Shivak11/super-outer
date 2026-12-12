/**
 * Child process for the interrupted-install tests (I7, S12): installs `ref`
 * of the standard world into the given throwaway home and ends the whole
 * process (exit 70) at the planted host command, so the install stops with its
 * record STARTED, no undo and no finally block, as a crash or power cut would.
 * Argument: JSON { home, env, ref, crash: { host, args }, hooks, localBuild? (a repo dir) }.
 */
import { install } from "../../../lib/install.mjs";
import { exampleConfig, makeRig, standardWorld } from "./rig.mjs";

const spec = JSON.parse(process.argv[2]);
const config = exampleConfig((c) => { if (spec.hooks) c.hooks.codex = true; });
const { world } = standardWorld(config);
const { probes } = makeRig({ world, failOn: [{ ...spec.crash, exit: 70 }] });
const result = await install({ config, machine: {}, ref: spec.ref, home: spec.home, env: spec.env, probes, ...(spec.localBuild ? { localBuild: { dir: spec.localBuild } } : {}) });
process.stdout.write(JSON.stringify(result));
process.exit(0);
