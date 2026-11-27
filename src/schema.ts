// MCP tools describe their input with JSON Schema. Gemini's function
// declarations take a narrower dialect, so the schema is trimmed to the parts
// it reads: types, properties, required, items, enum, description, and the
// numeric and length bounds.

type Json = Record<string, unknown>;

const KEPT = new Set([
  "type",
  "description",
  "properties",
  "required",
  "items",
  "enum",
  "format",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
  "minLength",
  "maxLength",
  "anyOf",
]);

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function resolveRef(ref: string, root: Json): Json | undefined {
  const match = /^#\/(\$defs|definitions)\/(.+)$/.exec(ref);
  if (!match) return undefined;
  const defs = root[match[1] as string];
  const found = isObject(defs) ? defs[match[2] as string] : undefined;
  return isObject(found) ? found : undefined;
}

function convert(schema: Json, root: Json, depth: number): Json {
  if (depth > 12) return { type: "object" };
  if (typeof schema.$ref === "string") {
    const target = resolveRef(schema.$ref, root);
    return target ? convert({ ...target, ...withoutRef(schema) }, root, depth + 1) : { type: "string" };
  }

  // An optional parameter, `X | None` in Python: anyOf [X, null].
  if (Array.isArray(schema.anyOf)) {
    const options = schema.anyOf.filter(isObject);
    const nonNull = options.filter((option) => option.type !== "null");
    if (nonNull.length === 1 && nonNull[0]) {
      const merged = { ...withoutKey(schema, "anyOf"), ...nonNull[0] };
      // Optional already, by not being required: the null is dropped.
      return convert(merged, root, depth + 1);
    }
    return {
      ...pick(withoutKey(schema, "anyOf")),
      anyOf: nonNull.map((option) => convert(option, root, depth + 1)),
    };
  }

  // type: ["string", "null"]
  if (Array.isArray(schema.type)) {
    const types = schema.type.filter((type): type is string => typeof type === "string");
    const nonNull = types.filter((type) => type !== "null");
    const single = nonNull.length === 1 ? nonNull[0] : undefined;
    if (single !== undefined) {
      return convert({ ...schema, type: single }, root, depth + 1);
    }
    return { ...convert(withoutKey(schema, "type"), root, depth + 1), anyOf: nonNull.map((type) => ({ type })) };
  }

  const out = pick(schema);
  if (isObject(schema.properties)) {
    out.properties = Object.fromEntries(
      Object.entries(schema.properties)
        .filter((entry): entry is [string, Json] => isObject(entry[1]))
        .map(([name, value]) => [name, convert(value, root, depth + 1)]),
    );
  }
  if (isObject(schema.items)) out.items = convert(schema.items, root, depth + 1);
  if (out.type === "object" && out.properties === undefined) out.properties = {};
  return out;
}

function pick(schema: Json): Json {
  return Object.fromEntries(
    Object.entries(schema).filter(([key]) => KEPT.has(key) && key !== "properties" && key !== "items"),
  );
}

const withoutKey = (schema: Json, key: string): Json =>
  Object.fromEntries(Object.entries(schema).filter(([name]) => name !== key));

const withoutRef = (schema: Json): Json => withoutKey(schema, "$ref");

/** The `parametersJsonSchema` of a Gemini function declaration, from an MCP
 *  tool's `inputSchema`. */
export function toGeminiParameters(inputSchema: unknown): Json {
  if (!isObject(inputSchema)) return { type: "object", properties: {} };
  return convert(inputSchema, inputSchema, 0);
}
