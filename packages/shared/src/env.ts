/**
 * Shared environment-variable helpers.
 *
 * The Write API and MCP server resolve numeric env overrides with identical
 * semantics, and the QMD adapter, MCP config and HTTP layers all normalize
 * base URLs before appending paths. One copy here means a validation fix
 * applies everywhere at once.
 *
 * `resolveNumber` takes the error class as a parameter instead of throwing a
 * shared error class: api and mcp each own a `ConfigError` whose identity
 * their tests assert via `instanceof`, so the thrown instance must come from
 * the calling package's own class.
 */

/** Constructs a package-specific config error from a message. */
export type ConfigErrorConstructor = new (message: string) => Error;

/**
 * Parses a numeric env override, falling back to `defaultValue` when unset
 * or empty. Throws the injected error class when the value is present but
 * not a finite non-negative number.
 */
export function resolveNumber(
  raw: string | undefined,
  field: string,
  defaultValue: number,
  configError: ConfigErrorConstructor,
): number {
  if (raw === undefined || raw === "") return defaultValue;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new configError(`${field} must be a non-negative number, got: ${raw}`);
  }
  return parsed;
}

/** Trims whitespace and trailing slashes so callers can append paths safely. */
export function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}
