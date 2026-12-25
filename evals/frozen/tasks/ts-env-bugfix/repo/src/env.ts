// Reads boolean feature flags from an environment-like object.
export function readFlag(env: Record<string, string | undefined>, name: string): boolean {
  const value = env[name];
  if (value === undefined) return false;
  return value.length > 0;
}
