/**
 * One bundle, built once, checked before any of its code runs (6.8, C9 to C11).
 *
 * CI builds the developer-update bundle at one exact commit and uploads it
 * with `bundle-manifest.json`: the commit, the payload digest and the sha256
 * of each zip. The host jobs and the installer all use that one artifact.
 *
 * `verifyBundleArtifact` reads a downloaded artifact folder with nothing but
 * this file's own code. It checks the bundle zip's sha256, then opens the zip
 * itself (the builder stores files without compression, so no unzip tool is
 * needed) and checks every file against the list inside it, the commit, and
 * the payload digest recomputed from the zipped bytes. Only then may a caller
 * extract the bundle and run its installer.
 *
 * `compareInstalledTree` says whether a folder a host installed is the same
 * payload, using the one digest formula the builder uses.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

import { crc32, digestPackageTree } from "../scripts/build-package.mjs";

export const BUNDLE_MANIFEST_NAME = "bundle-manifest.json";
export const BUNDLE_MANIFEST_SCHEMA = "1.0.0";
export const BUNDLE_REPOSITORY = "Shivak11/super-outer";
/** The folder inside the bundle zip that holds the core plugin. */
export const PAYLOAD_PREFIX = "marketplace/plugins/super-outer/";

const HEX64 = /^[a-f0-9]{64}$/;
const HEX40 = /^[a-f0-9]{40}$/;
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

/**
 * Which uploaded artifact a Hosts job tested. After a re-run a CI run can hold
 * several artifacts with one name, so "the bundle of this run" is not one
 * thing. Each Hosts job therefore writes a small proof file naming the
 * artifact it downloaded by id and sha256, and uploads it under a name of its
 * own. The installer installs only the artifact both proofs name.
 */
export const BUNDLE_PROOF_KIND = "super-outer-host-bundle-proof";
export const BUNDLE_PROOF_FILE = "host-bundle-proof.json";
/** The artifact a Hosts job uploads its proof as: "Hosts (macos-latest)" gives "host-bundle-proof-macos-latest". */
export const bundleProofArtifactName = (job) => `host-bundle-proof-${String(job).match(/\(([^)]+)\)/)?.[1] ?? ""}`;
/** A sha256 as sixty-four lower-case hex digits, with or without a "sha256:" prefix; null for anything else. */
export const normalizeSha256 = (value) => {
  const text = String(value ?? "").trim().toLowerCase().replace(/^sha256:/, "");
  return HEX64.test(text) ? text : null;
};
/** The sha256 of bytes in memory, as hex. */
export const sha256Hex = sha256;

/** A refusal the caller can show as it is: one plain sentence, plus a code for tests. */
export class BundleVerificationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BundleVerificationError";
    this.code = code;
  }
}
const refuse = (code, message) => { throw new BundleVerificationError(code, message); };

const plainFileName = (value) => typeof value === "string" && value.length > 0 && value.length < 200 &&
  !value.includes("/") && !value.includes("\\") && value !== "." && value !== "..";

/** The manifest's shape, checked before any field is trusted. */
export const validateBundleManifest = (manifest) => {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) refuse("manifest-invalid", "The bundle manifest is not a JSON object.");
  if (manifest.schema_version !== BUNDLE_MANIFEST_SCHEMA) refuse("manifest-invalid", `The bundle manifest has an unknown format (${manifest.schema_version ?? "none"}).`);
  if (!/^\d+\.\d+\.\d+$/.test(String(manifest.version ?? ""))) refuse("manifest-invalid", "The bundle manifest names no version.");
  if (!HEX40.test(String(manifest.payload_commit ?? ""))) refuse("manifest-invalid", "The bundle manifest does not name the exact commit it was built from.");
  if (!HEX64.test(String(manifest.payload_digest ?? ""))) refuse("manifest-invalid", "The bundle manifest has no payload digest.");
  for (const part of ["bundle", "core"]) {
    const entry = manifest[part];
    if (!entry || !plainFileName(entry.file) || !HEX64.test(String(entry.sha256 ?? "")) || !Number.isInteger(entry.bytes) || entry.bytes <= 0) {
      refuse("manifest-invalid", `The bundle manifest does not describe the ${part} zip.`);
    }
  }
  return manifest;
};

/** Builds the manifest a CI run uploads beside the two zips. */
export const createBundleManifest = ({ version, commit, payloadDigest, bundleFile, coreFile, repository = BUNDLE_REPOSITORY }) => {
  const describe = (filename) => {
    const data = fs.readFileSync(filename);
    return { file: path.basename(filename), sha256: sha256(data), bytes: data.length };
  };
  return validateBundleManifest({
    schema_version: BUNDLE_MANIFEST_SCHEMA,
    name: "super-outer-verified-bundle",
    repository,
    version,
    payload_commit: commit,
    payload_digest: payloadDigest,
    bundle: describe(bundleFile),
    core: describe(coreFile),
  });
};

const findEnd = (archive) => {
  for (let offset = archive.length - 22; offset >= Math.max(0, archive.length - 65557); offset -= 1) {
    if (archive.readUInt32LE(offset) === 0x06054b50) return offset;
  }
  return refuse("zip-invalid", "The bundle zip has no end record, so it is not a complete zip.");
};

/**
 * Reads a zip in memory. Every entry's bytes are checked against its CRC.
 * Nothing is written to disk and nothing from the zip is run. The builder
 * stores files without compression, so the bundle zip is read with
 * `allowDeflate` off and a compressed entry is refused. GitHub compresses the
 * artifact it wraps around the bundle, so that outer zip is read with it on.
 */
const readZip = (archive, { allowDeflate }) => {
  if (!Buffer.isBuffer(archive) || archive.length < 22) refuse("zip-invalid", "The bundle zip is empty or cut short.");
  const endOffset = findEnd(archive);
  const count = archive.readUInt16LE(endOffset + 10);
  const centralSize = archive.readUInt32LE(endOffset + 12);
  const centralOffset = archive.readUInt32LE(endOffset + 16);
  if (centralOffset + centralSize > endOffset) refuse("zip-invalid", "The bundle zip's file list points outside the zip.");
  const entries = [];
  const names = new Set();
  let offset = centralOffset;
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > endOffset || archive.readUInt32LE(offset) !== 0x02014b50) refuse("zip-invalid", "The bundle zip's file list is damaged.");
    const method = archive.readUInt16LE(offset + 10);
    const expectedCrc = archive.readUInt32LE(offset + 16);
    const compressedSize = archive.readUInt32LE(offset + 20);
    const size = archive.readUInt32LE(offset + 24);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const mode = (archive.readUInt32LE(offset + 38) >>> 16) & 0o777;
    const localOffset = archive.readUInt32LE(offset + 42);
    const name = archive.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    if (method === 8 && !allowDeflate) refuse("zip-invalid", `The bundle zip holds a compressed file (${name}), which the builder never writes.`);
    if (method !== 0 && method !== 8) refuse("zip-invalid", `The zip holds ${name} in a format this reader does not accept.`);
    if (method === 0 && compressedSize !== size) refuse("zip-invalid", `The zip's sizes for ${name} disagree.`);
    if (!name || name.includes("\\") || name.includes("\0") || path.posix.isAbsolute(name) || name.endsWith("/") ||
        name.split("/").some((segment) => segment === ".." || segment === "." || segment === "")) {
      refuse("zip-invalid", `The bundle zip holds an unsafe file name: ${JSON.stringify(name)}.`);
    }
    if (names.has(name)) refuse("zip-invalid", `The bundle zip lists ${name} twice.`);
    names.add(name);
    if (localOffset + 30 > archive.length || archive.readUInt32LE(localOffset) !== 0x04034b50) refuse("zip-invalid", `The bundle zip has no header for ${name}.`);
    const dataOffset = localOffset + 30 + archive.readUInt16LE(localOffset + 26) + archive.readUInt16LE(localOffset + 28);
    const stored = archive.subarray(dataOffset, dataOffset + compressedSize);
    if (stored.length !== compressedSize) refuse("zip-invalid", `The zip's copy of ${name} is cut short.`);
    let data = stored;
    if (method === 8) {
      try { data = zlib.inflateRawSync(stored, { maxOutputLength: Math.max(size, 1) }); }
      catch { refuse("zip-invalid", `The zip's copy of ${name} cannot be unpacked.`); }
    }
    if (data.length !== size || crc32(data) !== expectedCrc) refuse("zip-invalid", `The bundle zip's copy of ${name} is damaged.`);
    entries.push({ name, data, mode: mode || 0o644 });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
};

/** The builder's own zips: stored files only. */
export const readStoredZip = (archive) => readZip(archive, { allowDeflate: false });

/** The plain files inside a small artifact GitHub serves, read in memory: `[{ name, data }]`. Nothing is written or run. */
export const readArtifactEntries = (archive) => readZip(archive, { allowDeflate: true }).map((entry) => {
  if (!plainFileName(entry.name)) refuse("zip-layout", `The downloaded artifact holds an unexpected entry: ${entry.name}.`);
  return { name: entry.name, data: entry.data };
});

/**
 * Unpacks the artifact GitHub serves for a run into `destination`. The
 * artifact holds the manifest and the two zips as plain files, so any entry
 * in a folder is refused. This only writes data; `verifyBundleArtifact` then
 * decides whether that data may be used.
 */
export const extractArtifactZip = ({ archive, destination }) => {
  const entries = readZip(archive, { allowDeflate: true });
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of entries) {
    if (!plainFileName(entry.name)) refuse("zip-layout", `The downloaded artifact holds an unexpected entry: ${entry.name}.`);
    fs.writeFileSync(path.join(destination, entry.name), entry.data, { mode: 0o644 });
  }
  return entries.map((entry) => entry.name);
};

/** The payload digest of the core plugin as it sits inside the zip: the builder's formula over the zipped bytes. */
const zippedPayloadDigest = (files) => {
  const hash = crypto.createHash("sha256");
  for (const file of [...files].sort((a, b) => a.relative.localeCompare(b.relative))) {
    hash.update(file.relative);
    hash.update("\0");
    hash.update(file.data);
    hash.update("\0");
  }
  return hash.digest("hex");
};

/**
 * Checks the inner zip against the manifest. `archive` is the zip's bytes.
 * Returns the files, with paths relative to the bundle folder, ready to extract.
 */
export const verifyBundleZip = ({ archive, manifest }) => {
  const entries = readStoredZip(archive);
  const top = `Super-outer-Developer-Update-${manifest.version}/`;
  const files = new Map();
  for (const entry of entries) {
    if (!entry.name.startsWith(top)) refuse("zip-layout", `The bundle zip holds a file outside ${top}: ${entry.name}.`);
    files.set(entry.name.slice(top.length), entry);
  }
  const listing = files.get("PACKAGE-MANIFEST.json");
  if (!listing) refuse("zip-layout", "The bundle zip has no PACKAGE-MANIFEST.json, so its files cannot be checked.");
  let inner;
  try { inner = JSON.parse(listing.data.toString("utf8")); }
  catch { return refuse("zip-layout", "The bundle zip's PACKAGE-MANIFEST.json is not valid JSON."); }
  if (inner.version !== manifest.version) refuse("version-mismatch", `The bundle zip is version ${inner.version}, but the manifest says ${manifest.version}.`);
  if (inner.payload_commit !== manifest.payload_commit) {
    refuse("commit-mismatch", `The bundle zip was built from commit ${inner.payload_commit}, but the manifest says ${manifest.payload_commit}.`);
  }
  if (inner.payload_digest !== manifest.payload_digest) refuse("digest-mismatch", "The bundle zip's payload digest differs from the manifest's.");
  if (!inner.files || typeof inner.files !== "object" || Array.isArray(inner.files)) refuse("zip-layout", "The bundle zip's file list is missing.");
  for (const [relative, expected] of Object.entries(inner.files)) {
    const entry = files.get(relative);
    if (!entry) refuse("file-missing", `The bundle zip is missing ${relative}.`);
    if (sha256(entry.data) !== expected) refuse("digest-mismatch", `The bundle zip's copy of ${relative} does not match its recorded checksum.`);
  }
  for (const relative of files.keys()) {
    if (relative !== "PACKAGE-MANIFEST.json" && !Object.hasOwn(inner.files, relative)) {
      refuse("file-unlisted", `The bundle zip holds a file its own list does not name: ${relative}.`);
    }
  }
  const payload = [...files.entries()]
    .filter(([relative]) => relative.startsWith(PAYLOAD_PREFIX))
    .map(([relative, entry]) => ({ relative: relative.slice(PAYLOAD_PREFIX.length), data: entry.data }));
  if (payload.length === 0) refuse("zip-layout", "The bundle zip holds no Super-outer plugin.");
  const actual = zippedPayloadDigest(payload);
  if (actual !== manifest.payload_digest) {
    refuse("digest-mismatch", `The plugin inside the bundle zip is not the payload the manifest names (found ${actual}, expected ${manifest.payload_digest}).`);
  }
  return { top: top.slice(0, -1), files: [...files.entries()].map(([relative, entry]) => ({ relative, data: entry.data, mode: entry.mode })), inner };
};

/**
 * Verifies a downloaded artifact folder: the manifest, both zips' sha256, and
 * the inner zip. `expectedCommit` is the commit the caller resolved and
 * checked with GitHub; the bundle must have been built from exactly it.
 * Nothing from the bundle is imported or run here.
 */
export const verifyBundleArtifact = ({ directory, expectedCommit, expectedRepository = BUNDLE_REPOSITORY } = {}) => {
  const root = path.resolve(String(directory ?? ""));
  const manifestFile = path.join(root, BUNDLE_MANIFEST_NAME);
  if (!fs.existsSync(manifestFile)) refuse("manifest-missing", `The downloaded bundle has no ${BUNDLE_MANIFEST_NAME}.`);
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8")); }
  catch { return refuse("manifest-invalid", `The downloaded ${BUNDLE_MANIFEST_NAME} is not valid JSON.`); }
  validateBundleManifest(manifest);
  if (expectedRepository && manifest.repository !== expectedRepository) {
    refuse("repository-mismatch", `The bundle was built for ${manifest.repository ?? "an unnamed repository"}, not ${expectedRepository}.`);
  }
  if (expectedCommit !== undefined && manifest.payload_commit !== expectedCommit) {
    refuse("commit-mismatch", `The bundle was built from commit ${manifest.payload_commit}, not the commit that was checked (${expectedCommit}).`);
  }
  const read = (part) => {
    const filename = path.join(root, manifest[part].file);
    if (!fs.existsSync(filename) || !fs.lstatSync(filename).isFile()) refuse("file-missing", `The downloaded bundle is missing ${manifest[part].file}.`);
    const data = fs.readFileSync(filename);
    if (data.length !== manifest[part].bytes || sha256(data) !== manifest[part].sha256) {
      refuse("digest-mismatch", `${manifest[part].file} does not match the sha256 in the manifest, so it is not the file CI built.`);
    }
    return { filename, data };
  };
  const bundle = read("bundle");
  const core = read("core");
  const zip = verifyBundleZip({ archive: bundle.data, manifest });
  return { directory: root, manifest, bundleFile: bundle.filename, coreFile: core.filename, zip };
};

/**
 * Writes the verified files under `destination` and returns the bundle folder.
 * Takes only the result of `verifyBundleArtifact`, so unverified bytes cannot
 * reach the disk through here.
 */
export const extractVerifiedBundle = ({ verified, destination }) => {
  const root = path.join(path.resolve(destination), verified.zip.top);
  fs.rmSync(root, { recursive: true, force: true });
  for (const file of verified.zip.files) {
    const target = path.join(root, ...file.relative.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.data, { mode: file.mode });
    fs.chmodSync(target, file.mode);
  }
  return root;
};

/**
 * Whether an installed plugin folder is exactly the payload. Files a host
 * writes into a plugin folder it uses are left out of the digest, as the
 * builder leaves them out.
 */
export const compareInstalledTree = ({ installedRoot, payloadDigest }) => {
  if (!HEX64.test(String(payloadDigest ?? ""))) return { checked: false, matches: false, expected: null, actual: null, reason: "no expected payload digest was given" };
  if (!installedRoot || !fs.existsSync(installedRoot)) return { checked: true, matches: false, expected: payloadDigest, actual: null, reason: "the installed folder does not exist" };
  let actual;
  try { actual = digestPackageTree(installedRoot); }
  catch (error) { return { checked: true, matches: false, expected: payloadDigest, actual: null, reason: error.message }; }
  return { checked: true, matches: actual === payloadDigest, expected: payloadDigest, actual, reason: actual === payloadDigest ? null : "the installed files differ from the payload" };
};
