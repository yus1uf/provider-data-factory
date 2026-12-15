/**
 * Tiny path resolver for the mapping language. Intentionally minimal: no
 * wildcards, no filters — those belong to unwind/list steps where they are
 * explicit and testable.
 */
export type Scope = Record<string, unknown>;

const SEGMENT = /^([^[\]]*)((?:\[\d+\])*)$/;

export function splitPath(path: string): { root: string; segments: Array<string | number> } {
  const parts = path.split('.');
  const root = parts.shift();
  if (!root) throw new Error(`invalid path "${path}"`);
  const segments: Array<string | number> = [];
  // the root itself may carry indexes: "$[0]" is not supported, keep it simple
  for (const part of parts) {
    const m = SEGMENT.exec(part);
    if (!m) throw new Error(`invalid path segment "${part}" in "${path}"`);
    if (m[1]) segments.push(m[1]);
    for (const idx of m[2].matchAll(/\[(\d+)\]/g)) segments.push(Number(idx[1]));
  }
  return { root, segments };
}

export function resolvePath(scope: Scope, path: string): unknown {
  const { root, segments } = splitPath(path);
  if (!(root in scope)) throw new Error(`unknown scope alias "${root}" in path "${path}"`);
  let current: unknown = scope[root];
  for (const seg of segments) {
    if (current === null || current === undefined) return undefined;
    if (typeof seg === 'number') {
      current = Array.isArray(current) ? current[seg] : undefined;
    } else {
      current = typeof current === 'object' ? (current as Record<string, unknown>)[seg] : undefined;
    }
  }
  return current;
}

/** Human-readable location for quarantine records: "$.payload.results" -> "payload.results". */
export function displayPath(path: string): string {
  return path.replace(/^\$\.?/, '');
}
