/**
 * The harness kit's JSON Schema check: a small, dependency-free subset of
 * draft 2020-12, enough for every file in harness-kit/schemas/.
 *
 * Owned by the integrator (DESIGN.md, BUILD-SPLIT). Builders import it and
 * never change it; a schema that needs a keyword not listed in
 * SUPPORTED_KEYWORDS changes this file first, through the integrator.
 *
 * Supported: $ref (local "#/..." only), $defs, type (one or a list), enum,
 * const, required, properties, additionalProperties (true, false or a
 * schema), patternProperties, propertyNames, minProperties, maxProperties,
 * items, minItems, maxItems, uniqueItems, minLength, maxLength, pattern,
 * minimum, maximum, exclusiveMinimum, exclusiveMaximum, allOf, anyOf, oneOf,
 * not, if / then / else. Annotation keywords are read and ignored.
 * "format" is an annotation here: patterns carry every real constraint.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const SCHEMA_DIR = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "schemas");

export const SUPPORTED_KEYWORDS = Object.freeze([
  "$ref", "$defs", "type", "enum", "const", "required", "properties", "additionalProperties", "patternProperties",
  "propertyNames", "minProperties", "maxProperties", "items", "minItems", "maxItems", "uniqueItems", "minLength",
  "maxLength", "pattern", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "allOf", "anyOf", "oneOf",
  "not", "if", "then", "else",
]);
export const ANNOTATION_KEYWORDS = Object.freeze([
  "$schema", "$id", "$comment", "title", "description", "examples", "default", "deprecated", "readOnly", "writeOnly", "format",
]);

const typeMatches = (value, type) => {
  if (type === "null") return value === null;
  if (type === "array") return Array.isArray(value);
  if (type === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
  if (type === "integer") return Number.isInteger(value);
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === type;
};

const regexCache = new Map();
const regex = (source) => {
  if (!regexCache.has(source)) regexCache.set(source, new RegExp(source, "u"));
  return regexCache.get(source);
};

/** Resolves a local reference such as "#/$defs/finding" against the root schema. */
export const resolveRef = (root, ref) => {
  if (typeof ref !== "string" || !ref.startsWith("#")) throw new Error(`Only local schema references are supported: ${ref}`);
  if (ref === "#") return root;
  return ref.slice(2).split("/")
    .map((part) => decodeURIComponent(part).replaceAll("~1", "/").replaceAll("~0", "~"))
    .reduce((value, part) => (value === undefined || value === null ? undefined : value[part]), root);
};

const describe = (value) => {
  const text = JSON.stringify(value);
  return text === undefined ? String(value) : text.length > 60 ? `${text.slice(0, 57)}...` : text;
};

/**
 * Validates `value` against `schema`. Returns a list of plain error strings,
 * each starting with the JSON path; an empty list means valid.
 */
export function validate(schema, value, { root = schema, at = "$" } = {}) {
  if (schema === true || schema === undefined) return [];
  if (schema === false) return [`${at}: no value is allowed here`];
  const errors = [];
  const add = (message) => errors.push(`${at}: ${message}`);

  if (schema.$ref !== undefined) {
    const target = resolveRef(root, schema.$ref);
    if (target === undefined) return [`${at}: unresolved schema reference ${schema.$ref}`];
    errors.push(...validate(target, value, { root, at }));
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => typeMatches(value, type))) {
      add(`expected ${types.join(" or ")}, got ${value === null ? "null" : Array.isArray(value) ? "array" : typeof value}`);
      return errors;
    }
  }
  if (schema.const !== undefined && !isDeepStrictEqual(value, schema.const)) add(`expected the constant ${describe(schema.const)}`);
  if (schema.enum !== undefined && !schema.enum.some((candidate) => isDeepStrictEqual(value, candidate))) {
    add(`${describe(value)} is not one of ${schema.enum.map(describe).join(", ")}`);
  }

  if (typeof value === "string") {
    const length = [...value].length;
    if (schema.minLength !== undefined && length < schema.minLength) add(`shorter than ${schema.minLength} characters`);
    if (schema.maxLength !== undefined && length > schema.maxLength) add(`longer than ${schema.maxLength} characters`);
    if (schema.pattern !== undefined && !regex(schema.pattern).test(value)) add(`${describe(value)} does not match ${schema.pattern}`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) add(`less than ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) add(`more than ${schema.maximum}`);
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) add(`not more than ${schema.exclusiveMinimum}`);
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) add(`not less than ${schema.exclusiveMaximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) add(`fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) add(`more than ${schema.maxItems} items`);
    if (schema.uniqueItems === true) {
      for (let i = 0; i < value.length; i += 1) {
        for (let j = i + 1; j < value.length; j += 1) {
          if (isDeepStrictEqual(value[i], value[j])) { add(`items ${i} and ${j} are the same`); i = value.length; break; }
        }
      }
    }
    if (schema.items !== undefined) value.forEach((item, index) => errors.push(...validate(schema.items, item, { root, at: `${at}[${index}]` })));
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (schema.minProperties !== undefined && keys.length < schema.minProperties) add(`fewer than ${schema.minProperties} properties`);
    if (schema.maxProperties !== undefined && keys.length > schema.maxProperties) add(`more than ${schema.maxProperties} properties`);
    for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) add(`missing required property "${key}"`);
    if (schema.propertyNames !== undefined) {
      for (const key of keys) errors.push(...validate(schema.propertyNames, key, { root, at: `${at}{${key}}` }));
    }
    const properties = schema.properties ?? {};
    const patterns = Object.entries(schema.patternProperties ?? {});
    for (const key of keys) {
      const childAt = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? `${at}.${key}` : `${at}[${JSON.stringify(key)}]`;
      let matched = false;
      if (Object.hasOwn(properties, key)) { matched = true; errors.push(...validate(properties[key], value[key], { root, at: childAt })); }
      for (const [pattern, child] of patterns) {
        if (regex(pattern).test(key)) { matched = true; errors.push(...validate(child, value[key], { root, at: childAt })); }
      }
      if (!matched && schema.additionalProperties !== undefined) {
        if (schema.additionalProperties === false) add(`property "${key}" is not allowed`);
        else errors.push(...validate(schema.additionalProperties, value[key], { root, at: childAt }));
      }
    }
  }

  for (const child of schema.allOf ?? []) errors.push(...validate(child, value, { root, at }));
  if (schema.anyOf !== undefined && !schema.anyOf.some((child) => validate(child, value, { root, at }).length === 0)) {
    add("matches none of the allowed shapes (anyOf)");
  }
  if (schema.oneOf !== undefined) {
    const matches = schema.oneOf.filter((child) => validate(child, value, { root, at }).length === 0).length;
    if (matches !== 1) add(matches === 0 ? "matches none of the allowed shapes (oneOf)" : `matches ${matches} shapes, expected exactly one (oneOf)`);
  }
  if (schema.not !== undefined && validate(schema.not, value, { root, at }).length === 0) add("matches a shape that is not allowed (not)");
  if (schema.if !== undefined) {
    const holds = validate(schema.if, value, { root, at }).length === 0;
    if (holds && schema.then !== undefined) errors.push(...validate(schema.then, value, { root, at }));
    if (!holds && schema.else !== undefined) errors.push(...validate(schema.else, value, { root, at }));
  }
  return errors;
}

/** Lists keywords this validator would silently ignore, and references that do not resolve. */
export function lintSchema(schema, { root = schema, at = "#" } = {}) {
  const problems = [];
  const visit = (node, where) => {
    if (typeof node === "boolean") return;
    if (!node || typeof node !== "object" || Array.isArray(node)) { problems.push(`${where}: a schema must be an object or a boolean`); return; }
    for (const key of Object.keys(node)) {
      if (!SUPPORTED_KEYWORDS.includes(key) && !ANNOTATION_KEYWORDS.includes(key)) problems.push(`${where}: unsupported keyword "${key}"`);
    }
    if (node.$ref !== undefined && resolveRef(root, node.$ref) === undefined) problems.push(`${where}: reference ${node.$ref} does not resolve`);
    for (const key of ["$defs", "properties", "patternProperties"]) {
      for (const [name, child] of Object.entries(node[key] ?? {})) visit(child, `${where}/${key}/${name}`);
    }
    for (const key of ["items", "additionalProperties", "propertyNames", "not", "if", "then", "else"]) {
      if (node[key] !== undefined && typeof node[key] !== "boolean") visit(node[key], `${where}/${key}`);
    }
    for (const key of ["allOf", "anyOf", "oneOf"]) (node[key] ?? []).forEach((child, index) => visit(child, `${where}/${key}/${index}`));
  };
  visit(schema, at);
  return problems;
}

const loaded = new Map();
/** Reads harness-kit/schemas/<name>.schema.json once. `name` is e.g. "ledger-line". */
export function loadSchema(name, { dir = SCHEMA_DIR } = {}) {
  const file = path.join(dir, `${name}.schema.json`);
  if (!loaded.has(file)) loaded.set(file, JSON.parse(fs.readFileSync(file, "utf8")));
  return loaded.get(file);
}

/** A value that failed its schema. `errors` holds every problem found. */
export class SchemaError extends Error {
  constructor(name, errors) {
    super(`The ${name} does not match its schema: ${errors.slice(0, 3).join("; ")}${errors.length > 3 ? ` (and ${errors.length - 3} more)` : ""}`);
    this.name = "SchemaError";
    this.code = "schema-invalid";
    this.schema = name;
    this.errors = errors;
  }
}

/** Returns `value` when it matches the named schema; throws SchemaError otherwise. `ref` checks one $defs entry, e.g. "#/$defs/summary". */
export function assertValid(name, value, { ref, dir } = {}) {
  const root = loadSchema(name, { dir });
  const schema = ref ? resolveRef(root, ref) : root;
  const errors = validate(schema, value, { root });
  if (errors.length) throw new SchemaError(name, errors);
  return value;
}
