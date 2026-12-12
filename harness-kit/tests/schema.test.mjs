/**
 * lib/schema.mjs (DESIGN.md §3.2) and every file in harness-kit/schemas/.
 *
 * Each keyword the validator claims to support is proved twice: a value that
 * meets it passes and a planted value that breaks it fails, so a validator
 * that accepts everything cannot pass this file.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  ANNOTATION_KEYWORDS, SCHEMA_DIR, SUPPORTED_KEYWORDS, SchemaError, assertValid, lintSchema, loadSchema, resolveRef, validate,
} from "../lib/schema.mjs";

const SCHEMA_FILES = fs.readdirSync(SCHEMA_DIR).filter((name) => name.endsWith(".schema.json")).sort();
const nameOf = (file) => file.replace(/\.schema\.json$/, "");

/** The schemas DESIGN.md §1.2 lists; a missing one is a gap in the contract. */
const EXPECTED_SCHEMAS = [
  "delta-input", "delta-output", "doctor-report", "env-report", "host-versions", "install-receipt", "kit-config", "kit-manifest",
  "ledger-line", "machine-config", "moves", "self-update-entry", "taste-case", "taste-cycle", "taste-event", "trigger-case", "trigger-result",
];

test("schemas/ holds exactly the schemas DESIGN.md §1.2 lists", () => {
  assert.deepEqual(SCHEMA_FILES.map(nameOf), EXPECTED_SCHEMAS);
});

for (const file of SCHEMA_FILES) {
  const name = nameOf(file);
  test(`${name}: parses, names itself, uses only supported keywords, every $ref resolves, every example is valid`, () => {
    const schema = JSON.parse(fs.readFileSync(path.join(SCHEMA_DIR, file), "utf8"));
    assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
    assert.equal(schema.$id, `harness-kit/schemas/${file}`);
    assert.deepEqual(lintSchema(schema), []);
    assert.equal(loadSchema(name), loadSchema(name), "loaded once and cached");
    for (const [index, example] of (schema.examples ?? []).entries()) {
      assert.deepEqual(validate(schema, example), [], `example ${index}`);
      assert.doesNotThrow(() => assertValid(name, example));
    }
  });
}

test("every schema with examples refuses a planted unknown top-level property", () => {
  let checked = 0;
  for (const file of SCHEMA_FILES) {
    const schema = loadSchema(nameOf(file));
    if (!Array.isArray(schema.examples) || schema.additionalProperties !== false) continue;
    for (const example of schema.examples) {
      if (!example || typeof example !== "object" || Array.isArray(example)) continue;
      const errors = validate(schema, { ...example, planted_unknown_property: true });
      assert.ok(errors.some((error) => error.includes("planted_unknown_property")), `${file} accepted an unknown property`);
      checked += 1;
    }
  }
  assert.ok(checked >= 8, `only ${checked} examples were checked`);
});

test("every schema with examples refuses each example with a required property removed", () => {
  for (const file of SCHEMA_FILES) {
    const schema = loadSchema(nameOf(file));
    for (const example of schema.examples ?? []) {
      for (const key of schema.required ?? []) {
        const broken = { ...example };
        delete broken[key];
        assert.ok(validate(schema, broken).some((error) => error.includes(`"${key}"`)), `${file} accepted an example without ${key}`);
      }
    }
  }
});

// Each supported keyword: [schema, a passing value, a failing value].
const KEYWORD_CASES = {
  type: [{ type: ["string", "null"] }, null, 3],
  enum: [{ enum: ["a", { b: 1 }] }, { b: 1 }, "c"],
  const: [{ const: [1, 2] }, [1, 2], [2, 1]],
  required: [{ required: ["a"] }, { a: 1 }, { b: 1 }],
  properties: [{ properties: { a: { type: "integer" } } }, { a: 2 }, { a: 2.5 }],
  additionalProperties: [{ properties: { a: true }, additionalProperties: { type: "string" } }, { a: 1, b: "x" }, { b: 1 }],
  patternProperties: [{ patternProperties: { "^x-": { type: "number" } }, additionalProperties: false }, { "x-a": 1 }, { "x-a": "1" }],
  propertyNames: [{ propertyNames: { pattern: "^[a-z]+$" } }, { abc: 1 }, { Abc: 1 }],
  minProperties: [{ minProperties: 1 }, { a: 1 }, {}],
  maxProperties: [{ maxProperties: 1 }, { a: 1 }, { a: 1, b: 2 }],
  items: [{ items: { type: "string" } }, ["a"], ["a", 1]],
  minItems: [{ minItems: 2 }, [1, 2], [1]],
  maxItems: [{ maxItems: 1 }, [1], [1, 2]],
  uniqueItems: [{ uniqueItems: true }, [{ a: 1 }, { a: 2 }], [{ a: 1 }, { a: 1 }]],
  minLength: [{ minLength: 2 }, "ab", "a"],
  maxLength: [{ maxLength: 2 }, "éé", "abc"],
  pattern: [{ pattern: "^v[0-9]+$" }, "v12", "v1x"],
  minimum: [{ minimum: 1 }, 1, 0],
  maximum: [{ maximum: 1 }, 1, 2],
  exclusiveMinimum: [{ exclusiveMinimum: 1 }, 2, 1],
  exclusiveMaximum: [{ exclusiveMaximum: 1 }, 0, 1],
  allOf: [{ allOf: [{ minLength: 1 }, { maxLength: 2 }] }, "ab", "abc"],
  anyOf: [{ anyOf: [{ type: "string" }, { type: "integer" }] }, 3, 3.5],
  oneOf: [{ oneOf: [{ type: "integer" }, { minimum: 10 }] }, 3, 12],
  not: [{ not: { type: "null" } }, 0, null],
  if: [{ if: { properties: { kind: { const: "a" } } }, then: { required: ["a"] }, else: { required: ["b"] } }, { kind: "a", a: 1 }, { kind: "a", b: 1 }],
  then: [{ if: { required: ["x"] }, then: { required: ["y"] } }, { x: 1, y: 1 }, { x: 1 }],
  else: [{ if: { required: ["x"] }, else: { required: ["z"] } }, { z: 1 }, {}],
  $ref: [{ $defs: { n: { type: "number" } }, $ref: "#/$defs/n" }, 1, "1"],
  $defs: [{ $defs: { s: { type: "string" } }, properties: { a: { $ref: "#/$defs/s" } } }, { a: "x" }, { a: 1 }],
};

test("every supported keyword has a passing and a planted failing case", () => {
  assert.deepEqual(Object.keys(KEYWORD_CASES).sort(), [...SUPPORTED_KEYWORDS].sort());
  for (const [keyword, [schema, good, bad]] of Object.entries(KEYWORD_CASES)) {
    assert.deepEqual(validate(schema, good), [], `${keyword} refused a good value`);
    assert.ok(validate(schema, bad).length > 0, `${keyword} accepted a planted bad value`);
  }
});

test("boolean schemas, integer versus number, and error paths", () => {
  assert.deepEqual(validate(true, 1), []);
  assert.deepEqual(validate(false, 1), ["$: no value is allowed here"]);
  assert.deepEqual(validate({ properties: { a: false } }, {}), []);
  assert.ok(validate({ properties: { a: false } }, { a: 1 })[0].startsWith("$.a:"));
  assert.ok(validate({ type: "integer" }, 1.5).length > 0);
  assert.deepEqual(validate({ type: "number" }, 1), []);
  assert.ok(validate({ type: "number" }, Infinity).length > 0);
  assert.ok(validate({ type: "object" }, []).length > 0);
  assert.ok(validate({ type: "array" }, {}).length > 0);
  const errors = validate({ properties: { list: { items: { properties: { "odd key": { type: "string" } } } } } }, { list: [{ "odd key": 1 }] });
  assert.deepEqual(errors, ['$.list[0]["odd key"]: expected string, got number']);
});

test("resolveRef follows local pointers with escapes and refuses remote ones", () => {
  const root = { $defs: { "a/b": { x: 1 }, "t~n": { y: 2 } } };
  assert.equal(resolveRef(root, "#"), root);
  assert.deepEqual(resolveRef(root, "#/$defs/a~1b"), { x: 1 });
  assert.deepEqual(resolveRef(root, "#/$defs/t~0n"), { y: 2 });
  assert.equal(resolveRef(root, "#/$defs/missing"), undefined);
  assert.throws(() => resolveRef(root, "https://example.com/s.json"), /Only local/);
  assert.deepEqual(validate({ $ref: "#/$defs/missing" }, 1), ["$: unresolved schema reference #/$defs/missing"]);
});

test("lintSchema reports unsupported keywords and unresolved references anywhere in the tree", () => {
  const problems = lintSchema({
    type: "object",
    properties: { a: { dependentRequired: { a: ["b"] } }, b: { $ref: "#/$defs/nope" } },
    allOf: [{ unevaluatedProperties: false }],
    items: { contains: { type: "string" } },
  });
  assert.equal(problems.length, 4);
  assert.ok(problems.some((problem) => problem.includes('"dependentRequired"')));
  assert.ok(problems.some((problem) => problem.includes('"unevaluatedProperties"')));
  assert.ok(problems.some((problem) => problem.includes('"contains"')));
  assert.ok(problems.some((problem) => problem.includes("#/$defs/nope")));
  assert.deepEqual(lintSchema({ title: "t", description: "d", format: "date-time", examples: [], $comment: "c", type: "string" }), []);
  assert.ok(ANNOTATION_KEYWORDS.includes("format"), "format is an annotation; patterns carry the real constraint");
  assert.ok(lintSchema({ properties: { a: 3 } })[0].includes("must be an object or a boolean"));
});

test("assertValid returns the value or throws SchemaError with every problem", () => {
  const line = loadSchema("ledger-line").examples[0];
  assert.equal(assertValid("ledger-line", line), line);
  const broken = { ...line, findings: "none" };
  assert.throws(() => assertValid("ledger-line", broken), (error) => {
    assert.ok(error instanceof SchemaError);
    assert.equal(error.code, "schema-invalid");
    assert.equal(error.schema, "ledger-line");
    assert.ok(error.errors.length >= 1);
    assert.match(error.message, /^The ledger-line does not match its schema: /);
    return true;
  });
  const defs = Object.keys(loadSchema("ledger-line").$defs ?? {});
  assert.ok(defs.length > 0);
  assert.throws(() => assertValid("ledger-line", 42, { ref: `#/$defs/${defs[0]}` }), SchemaError);
  assert.throws(() => loadSchema("no-such-schema"), /ENOENT/);
});
