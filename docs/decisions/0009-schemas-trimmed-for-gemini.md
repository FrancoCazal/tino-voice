# 0009. Schemas trimmed for Gemini

> **TL;DR:** Each MCP tool's JSON Schema is converted to the narrower dialect Gemini's function
> declarations accept: references resolved, optional types simplified, unknown keywords dropped.

Accepted · November 2026

## Context

MCP servers describe inputs with full JSON Schema; Python servers in particular emit `$ref`,
`anyOf` with `null` for optional parameters, and keywords Gemini rejects. A rejected declaration
can fail the session's setup.

## Decision

- `toGeminiParameters` keeps types, properties, required, items, enum, description, and numeric
  and length bounds.
- `$ref` is resolved against the schema's own definitions.
- `anyOf` of one type and `null` becomes that type: the parameter is already optional by not
  being required. `type: [X, "null"]` is handled the same way.
- Descriptions are cut to 1,024 characters.

## Alternatives considered

- **Send schemas as they are.** Fails on the first Python server.
- **Declare every parameter as a string.** Loses the shape the model needs to call tools right.

## Consequences

- TINO's and WhisperDocs' schemas converted when tried by hand; the tests check a FastMCP
  schema, references and real unions (`test/parsers.test.ts`).
- writegate still validates the arguments the model sends, so a trimmed schema cannot let a bad
  call through.
