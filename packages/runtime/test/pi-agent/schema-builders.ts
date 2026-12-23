/** The three schema builders that the vendored tests use, as plain JSON schemas. */
type Schema = Record<string, unknown>;

export const str = (): Schema => ({ type: "string" });
export const arr = (items: Schema): Schema => ({ type: "array", items });
/** Every member is required, as in the tests. */
export const obj = (properties: Record<string, Schema>): Schema => ({
  type: "object",
  properties,
  required: Object.keys(properties),
});
