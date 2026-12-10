/**
 * Environment-variable compatibility helper.
 *
 * The plugin was renamed from `retrace` to `dsh-simple-chat-edit`, but operators
 * may still have the old `DSH_RETRACE_*` variables exported in their shell,
 * profile, or service unit. This helper reads the NEW name first and falls back
 * to the legacy name, so a rename never silently drops an operator's setting.
 *
 * @param name - The current (preferred) environment variable name.
 * @param legacyName - The retired name kept as a fallback.
 * @param env - The env object to read (defaults to `process.env`; pass a
 *   test-injected env map to keep those call sites injectable).
 * @returns The first defined value (new wins), or `undefined` if neither is set.
 */
export function envCompat(name, legacyName, env = process.env) {
  const value = env?.[name]
  return value !== undefined ? value : env?.[legacyName]
}