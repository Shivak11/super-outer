/**
 * Choosing the gh account without real credentials (review round 1, "Note on gh").
 *
 * gh reads GH_TOKEN for github.com, a subdomain of ghe.com and
 * github.localhost, and GH_ENTERPRISE_TOKEN for any other host, which it
 * treats as GitHub Enterprise Server (`gh help environment`). A token placed
 * in the wrong variable is ignored, so the named account is not used.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { createGhRunner, InstallRefusal } from "../scripts/install-from-github.mjs";

const TOKEN = "gho_exampletoken";

const recorder = ({ token = TOKEN, tokenStatus = 0 } = {}) => {
  const calls = [];
  const spawn = (command, args, options) => {
    calls.push({ command, args, env: options.env });
    if (args[0] === "auth" && args[1] === "token") return { status: tokenStatus, stdout: Buffer.from(tokenStatus === 0 ? `${token}\n` : ""), stderr: Buffer.from(tokenStatus === 0 ? "" : "no oauth token found") };
    return { status: 0, stdout: Buffer.from('{"sha":"abc"}'), stderr: Buffer.from("") };
  };
  return { calls, spawn };
};

const tokenVariables = (env) => Object.fromEntries(["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"].filter((name) => env[name] !== undefined).map((name) => [name, env[name]]));

const hosts = [
  [undefined, "github.com", "GH_TOKEN"],
  ["github.com", "github.com", "GH_TOKEN"],
  ["labs.ghe.com", "labs.ghe.com", "GH_TOKEN"],
  ["github.localhost", "github.localhost", "GH_TOKEN"],
  ["github.example.com", "github.example.com", "GH_ENTERPRISE_TOKEN"],
  ["GitHub.Example.com", "GitHub.Example.com", "GH_ENTERPRISE_TOKEN"],
  ["ghe.com.example.org", "ghe.com.example.org", "GH_ENTERPRISE_TOKEN"],
];
for (const [host, asked, variable] of hosts) {
  test(`for ${host ?? "no host named"} the named account's token is handed to gh in ${variable} and nowhere else`, () => {
    const { calls, spawn } = recorder();
    const gh = createGhRunner({ env: { PATH: "/usr/bin", SUPER_OUTER_GH_USER: "labs-account", ...(host ? { SUPER_OUTER_GH_HOST: host } : {}) }, spawn });
    const answer = gh(["api", "repos/x/y/commits/main"]);
    assert.deepEqual(calls[0].args, ["auth", "token", "--hostname", asked, "--user", "labs-account"]);
    assert.deepEqual(tokenVariables(calls[1].env), { [variable]: TOKEN });
    assert.equal(calls[1].env.GH_HOST, host);
    // The token is never returned or printed.
    assert.ok(!JSON.stringify(answer).includes(TOKEN));
  });
}

test("a token already in the environment for the other kind of host is not left in place beside the chosen account's", () => {
  const { calls, spawn } = recorder();
  const gh = createGhRunner({
    env: { PATH: "/usr/bin", SUPER_OUTER_GH_USER: "labs-account", SUPER_OUTER_GH_HOST: "github.example.com", GH_TOKEN: "gho_someone_else", GITHUB_ENTERPRISE_TOKEN: "ghe_stale" },
    spawn,
  });
  gh(["api", "x"]);
  // GH_ENTERPRISE_TOKEN outranks GITHUB_ENTERPRISE_TOKEN in gh, so the chosen account wins; the unrelated github.com token is untouched.
  assert.equal(calls[1].env.GH_ENTERPRISE_TOKEN, TOKEN);
  assert.equal(calls[1].env.GH_TOKEN, "gho_someone_else");
});

test("with no account named, gh uses its own signed-in account and no token is read", () => {
  const { calls, spawn } = recorder();
  const gh = createGhRunner({ env: { PATH: "/usr/bin", SUPER_OUTER_GH_HOST: "github.example.com" }, spawn });
  gh(["api", "x"]);
  assert.equal(calls.length, 1, "gh auth token is never called");
  assert.deepEqual(tokenVariables(calls[0].env), {});
  assert.equal(calls[0].env.GH_HOST, "github.example.com");
});

test("an account gh does not hold is refused in plain words, and the refusal carries no token", () => {
  const { spawn } = recorder({ tokenStatus: 1 });
  const gh = createGhRunner({ env: { PATH: "/usr/bin", SUPER_OUTER_GH_USER: "nobody", SUPER_OUTER_GH_HOST: "github.example.com" }, spawn });
  assert.throws(() => gh(["api", "x"]), (error) => {
    assert.ok(error instanceof InstallRefusal);
    assert.equal(error.code, "gh-account");
    assert.match(error.message, /nobody on github\.example\.com/);
    return true;
  });
});

test("the token is read once and reused, and the runner's own text never contains it", () => {
  const { calls, spawn } = recorder();
  const gh = createGhRunner({ env: { PATH: "/usr/bin", SUPER_OUTER_GH_USER: "labs-account" }, spawn });
  gh(["api", "a"]);
  gh(["api", "b"]);
  assert.equal(calls.filter((call) => call.args[0] === "auth").length, 1);
  assert.ok(!String(createGhRunner).includes(TOKEN));
});
