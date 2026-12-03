import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import {
  BUNDLE_MANIFEST_NAME,
  BundleVerificationError,
  compareInstalledTree,
  extractVerifiedBundle,
  verifyBundleArtifact,
} from "../src/verified-bundle.mjs";
import { copyArtifact, SCRATCH_COMMIT, scratchBundle, scratchFolder } from "./helpers/scratch-bundle.mjs";

const sha256 = (data) => crypto.createHash("sha256").update(data).digest("hex");
const refusal = (run, code) => assert.throws(run, (error) => {
  assert.ok(error instanceof BundleVerificationError, `expected a bundle refusal, got: ${error.message}`);
  assert.equal(error.code, code, error.message);
  return true;
});
const rewriteManifest = (directory, change) => {
  const file = path.join(directory, BUNDLE_MANIFEST_NAME);
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  change(manifest);
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
};

test("the bundle is built once with a manifest naming the commit, the payload digest and each zip's sha256", async () => {
  const { artifact, checkout } = await scratchBundle();
  const manifest = JSON.parse(fs.readFileSync(path.join(artifact.directory, BUNDLE_MANIFEST_NAME), "utf8"));
  assert.equal(manifest.payload_commit, SCRATCH_COMMIT);
  assert.equal(manifest.payload_digest, checkout.payloadDigest);
  assert.equal(manifest.repository, "Shivak11/super-outer");
  for (const part of ["bundle", "core"]) {
    const data = fs.readFileSync(path.join(artifact.directory, manifest[part].file));
    assert.equal(manifest[part].sha256, sha256(data), `${part} sha256`);
    assert.equal(manifest[part].bytes, data.length);
  }
  assert.notEqual(manifest.bundle.file, manifest.core.file, "the core zip is identified separately");
});

test("a downloaded bundle verifies against its manifest for the commit that was checked", async () => {
  const { artifact } = await scratchBundle();
  const verified = verifyBundleArtifact({ directory: artifact.directory, expectedCommit: SCRATCH_COMMIT });
  assert.equal(verified.manifest.payload_commit, SCRATCH_COMMIT);
  assert.ok(verified.zip.files.some((file) => file.relative === "runtime/developer-upgrade.mjs"));
  assert.ok(verified.zip.files.some((file) => file.relative === "marketplace/plugins/super-outer/hooks/super-outer-hook.mjs"));
});

test("a bundle built from another commit is refused", async () => {
  const { artifact } = await scratchBundle();
  refusal(() => verifyBundleArtifact({ directory: artifact.directory, expectedCommit: "a".repeat(40) }), "commit-mismatch");
});

test("a bundle with no manifest is refused", async () => {
  const copy = await copyArtifact();
  fs.rmSync(path.join(copy, BUNDLE_MANIFEST_NAME));
  refusal(() => verifyBundleArtifact({ directory: copy, expectedCommit: SCRATCH_COMMIT }), "manifest-missing");
});

test("a bundle zip that differs from the manifest's sha256 is refused before anything is read from it", async () => {
  const copy = await copyArtifact();
  const manifest = JSON.parse(fs.readFileSync(path.join(copy, BUNDLE_MANIFEST_NAME), "utf8"));
  const zip = path.join(copy, manifest.bundle.file);
  const data = fs.readFileSync(zip);
  data[Math.floor(data.length / 2)] ^= 0xff;
  fs.writeFileSync(zip, data);
  refusal(() => verifyBundleArtifact({ directory: copy, expectedCommit: SCRATCH_COMMIT }), "digest-mismatch");
});

test("a changed file inside the zip is refused even when the manifest's sha256 is rewritten to match", async () => {
  const copy = await copyArtifact();
  const before = JSON.parse(fs.readFileSync(path.join(copy, BUNDLE_MANIFEST_NAME), "utf8"));
  const zip = path.join(copy, before.bundle.file);
  const data = fs.readFileSync(zip);
  // Change one byte of the hook's own text, the way a swapped file would differ.
  const needle = Buffer.from("Super-outer routed this request as");
  const at = data.indexOf(needle);
  assert.ok(at > 0, "the hook's route line is stored uncompressed in the zip");
  data[at] = "X".charCodeAt(0);
  fs.writeFileSync(zip, data);
  rewriteManifest(copy, (manifest) => { manifest.bundle.sha256 = sha256(data); });
  assert.throws(() => verifyBundleArtifact({ directory: copy, expectedCommit: SCRATCH_COMMIT }), BundleVerificationError);
});

test("a manifest that names a different payload digest than the zip carries is refused", async () => {
  const copy = await copyArtifact();
  rewriteManifest(copy, (manifest) => { manifest.payload_digest = "0".repeat(64); });
  refusal(() => verifyBundleArtifact({ directory: copy, expectedCommit: SCRATCH_COMMIT }), "digest-mismatch");
});

test("the verified files extract to a bundle the real installer accepts", async () => {
  const { artifact } = await scratchBundle();
  const verified = verifyBundleArtifact({ directory: artifact.directory, expectedCommit: SCRATCH_COMMIT });
  const bundleRoot = extractVerifiedBundle({ verified, destination: scratchFolder("extract") });
  assert.equal(fs.statSync(path.join(bundleRoot, "Install Super-outer.command")).mode & 0o111, 0o111);
  const runtime = await import(pathToFileURL(path.join(bundleRoot, "runtime", "developer-upgrade.mjs")).href);
  const loaded = await runtime.loadBundle(bundleRoot);
  assert.equal(loaded.manifest.payload_commit, SCRATCH_COMMIT);
});

test("an installed tree is compared with the payload digest, ignoring files the host writes", async () => {
  const { artifact } = await scratchBundle();
  const verified = verifyBundleArtifact({ directory: artifact.directory, expectedCommit: SCRATCH_COMMIT });
  const bundleRoot = extractVerifiedBundle({ verified, destination: scratchFolder("installed") });
  const installed = path.join(bundleRoot, "marketplace", "plugins", "super-outer");
  const payloadDigest = verified.manifest.payload_digest;
  assert.equal(compareInstalledTree({ installedRoot: installed, payloadDigest }).matches, true);
  fs.mkdirSync(path.join(installed, ".in_use"));
  fs.writeFileSync(path.join(installed, ".in_use", "session"), "a host wrote this\n");
  assert.equal(compareInstalledTree({ installedRoot: installed, payloadDigest }).matches, true, "host-written files do not count");
  fs.appendFileSync(path.join(installed, "hooks", "super-outer-hook.mjs"), "\n// changed after install\n");
  const changed = compareInstalledTree({ installedRoot: installed, payloadDigest });
  assert.equal(changed.matches, false);
  assert.equal(changed.checked, true);
  assert.equal(compareInstalledTree({ installedRoot: installed, payloadDigest: undefined }).checked, false);
});
