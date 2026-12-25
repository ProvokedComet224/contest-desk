// A small JSON Schema checker, enough for extraction.schema.json and nothing more.
//
// It understands: type, enum, properties, required, additionalProperties: false, items,
// minItems, maxItems, minLength, maxLength, minimum, maximum, pattern, anyOf and local
// $ref. A keyword it does not know is an error, so the schema can never quietly ask for
// a check that is not being made.

import { readFileSync } from "node:fs";

export const EXTRACTION_SCHEMA = JSON.parse(readFileSync(new URL("./extraction.schema.json", import.meta.url), "utf8"));

const KNOWN = new Set([
  "$schema", "$defs", "$ref", "title", "description", "type", "enum", "properties", "required",
  "additionalProperties", "items", "minItems", "maxItems", "minLength", "maxLength", "minimum", "maximum", "pattern", "anyOf",
]);

const typeOf = (value) => {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
};

/** Check a value against a schema. Returns a list of problems, each "path: what is wrong". Empty means it passed. */
export function check(value, schema = EXTRACTION_SCHEMA, root = schema, path = "$") {
  const errors = [];
  for (const key of Object.keys(schema)) if (!KNOWN.has(key)) throw new Error(`schema keyword not supported: ${key}`);
  if (schema.$ref) {
    const name = /^#\/\$defs\/([A-Za-z]+)$/.exec(schema.$ref)?.[1];
    if (!name || !root.$defs?.[name]) throw new Error(`schema reference not found: ${schema.$ref}`);
    return check(value, root.$defs[name], root, path);
  }
  if (schema.anyOf) {
    const tries = schema.anyOf.map((option) => check(value, option, root, path));
    if (!tries.some((found) => !found.length)) errors.push(...tries.sort((a, b) => a.length - b.length)[0]);
    return errors;
  }
  const type = typeOf(value);
  if (schema.type && !(schema.type === type || (schema.type === "number" && type === "integer"))) {
    return [`${path}: should be ${schema.type}, is ${type}`];
  }
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: should be one of ${schema.enum.join(", ")}`);
  if (type === "string") {
    // Length is counted in characters as a person sees them, not UTF-16 units.
    const length = [...value].length;
    if (schema.minLength !== undefined && length < schema.minLength) errors.push(`${path}: shorter than ${schema.minLength} characters`);
    if (schema.maxLength !== undefined && length > schema.maxLength) errors.push(`${path}: longer than ${schema.maxLength} characters`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: does not match ${schema.pattern}`);
  }
  if (type === "integer" || type === "number") {
    if (!Number.isFinite(value)) errors.push(`${path}: not a finite number`);
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: above ${schema.maximum}`);
  }
  if (type === "array") {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: more than ${schema.maxItems} items`);
    if (schema.items) value.slice(0, 50).forEach((item, i) => errors.push(...check(item, schema.items, root, `${path}[${i}]`)));
  }
  if (type === "object") {
    for (const key of schema.required || []) if (!Object.hasOwn(value, key)) errors.push(`${path}: missing ${key}`);
    for (const [key, item] of Object.entries(value)) {
      if (schema.properties && Object.hasOwn(schema.properties, key)) errors.push(...check(item, schema.properties[key], root, `${path}.${key}`));
      else if (schema.additionalProperties === false) errors.push(`${path}: unexpected field ${JSON.stringify(key.slice(0, 40))}`);
    }
  }
  return errors;
}
