import type { EntityKind } from '../model/canonical';
import type { ExtractSpec, FieldMap, FieldSpec, PipeStep, Predicate, Ref } from './mapping.types';
import { NORMALISERS, Normaliser } from './normalisers';
import { displayPath, resolvePath, Scope, splitPath } from './path';

/**
 * Interpreter for the declarative mapping language. Provider-agnostic and
 * pure: same document + same spec => same fragments, in the same order.
 */

export interface Fragment {
  entity: EntityKind;
  data: Record<string, unknown>;
  sourcePath: string;
}
export interface FragmentFailure {
  entity: EntityKind;
  sourcePath: string;
  issues: string[];
}
export interface ExtractResult {
  fragments: Fragment[];
  failures: FragmentFailure[];
}

const PATHS = '$paths';
const INDEX = '$index';

const isRef = (v: unknown): v is Ref => typeof v === 'object' && v !== null && '$ref' in v;
const isNil = (v: unknown) => v === null || v === undefined;

function getter(scope: Scope) {
  return (path: string) => resolvePath(scope, path);
}

export function testPredicate(scope: Scope, p: Predicate): boolean {
  const v = resolvePath(scope, p.path);
  if (p.in && !p.in.includes(v)) return false;
  if (p.notIn && p.notIn.includes(v)) return false;
  return true;
}

/** Concrete location of a path in the source doc, e.g. "payload.results[0].category". */
function concretePath(scope: Scope, path: string): string {
  const { root, segments } = splitPath(path);
  const base = root === '$' ? '' : (scope[PATHS] as Record<string, string>)?.[root] ?? root;
  return segments.reduce<string>(
    (acc, seg) => (typeof seg === 'number' ? `${acc}[${seg}]` : acc ? `${acc}.${seg}` : seg),
    base,
  );
}

function bind(scope: Scope, alias: string, value: unknown, position: number, path: string): Scope {
  return {
    ...scope,
    [alias]: value,
    [INDEX]: { ...(scope[INDEX] as object), [alias]: position },
    [PATHS]: { ...(scope[PATHS] as object), [alias]: path },
  };
}

class FieldIssue extends Error {}

function applyPipe(value: unknown, steps: PipeStep[] | undefined, scope: Scope): unknown {
  let v = value;
  for (const step of steps ?? []) {
    const [name, ...rawArgs] = Array.isArray(step) ? step : [step];
    const normaliser: Normaliser | undefined = (NORMALISERS as Record<string, Normaliser>)[name];
    if (!normaliser) throw new FieldIssue(`unknown normaliser "${name}"`);
    if (isNil(v) && !normaliser.acceptsNull) continue;
    const args = rawArgs.map((a) => (isRef(a) ? resolvePath(scope, a.$ref) : a));
    try {
      v = normaliser.fn(v, ...args);
    } catch (e) {
      throw new FieldIssue(`${name}: ${(e as Error).message}`);
    }
  }
  return v;
}

function evaluateField(spec: FieldSpec, scope: Scope): unknown {
  if ('const' in spec) return spec.const;
  if ('object' in spec) {
    const r = evaluateFields(spec.object, scope);
    if (r.issues.length) throw new FieldIssue(r.issues.join('; '));
    return r.value;
  }
  if ('list' in spec) {
    const raw = resolvePath(scope, spec.list);
    if (isNil(raw)) return [];
    if (!Array.isArray(raw)) throw new FieldIssue(`expected array at ${spec.list}`);
    const out: unknown[] = [];
    const issues: string[] = [];
    const basePath = concretePath(scope, spec.list);
    raw.forEach((element, i) => {
      const child = bind(scope, spec.as, element, out.length, `${basePath}[${i}]`);
      if (spec.where && !testPredicate(child, spec.where)) return;
      const r = evaluateFields(spec.fields, child);
      if (r.issues.length) issues.push(...r.issues.map((m) => `[${i}].${m}`));
      else out.push(r.value);
    });
    if (issues.length) throw new FieldIssue(issues.join('; '));
    return out;
  }
  let value: unknown;
  if ('compute' in spec) {
    try {
      value = spec.compute(getter(scope));
    } catch (e) {
      throw new FieldIssue((e as Error).message);
    }
  } else {
    value = resolvePath(scope, spec.from);
    if (spec.nullWhen && testPredicate(scope, spec.nullWhen)) value = null;
    else value = applyPipe(value, spec.pipe, scope);
  }
  if (isNil(value)) {
    if (spec.optional) return null;
    throw new FieldIssue('required value is missing');
  }
  return value;
}

export function evaluateFields(fields: FieldMap, scope: Scope): { value: Record<string, unknown>; issues: string[] } {
  const value: Record<string, unknown> = {};
  const issues: string[] = [];
  for (const [name, spec] of Object.entries(fields)) {
    try {
      value[name] = evaluateField(spec, scope);
    } catch (e) {
      if (!(e instanceof FieldIssue)) throw e;
      issues.push(`${name}: ${e.message}`);
    }
  }
  return { value, issues };
}

export function rootScope(document: unknown, context: Record<string, unknown> = {}): Scope {
  return { $: document, $ctx: context, [INDEX]: {}, [PATHS]: {} };
}

/** Walk the unwind steps depth-first, yielding one scope per leaf element. */
function* unwind(
  scope: Scope,
  spec: ExtractSpec,
  depth: number,
): Generator<{ scope: Scope; path: string } | { error: string; path: string }> {
  if (depth === spec.unwind.length) {
    const aliases = spec.unwind.map((s) => s.as);
    const last = aliases[aliases.length - 1];
    yield { scope, path: last ? (scope[PATHS] as Record<string, string>)[last] : '' };
    return;
  }
  const step = spec.unwind[depth];
  const raw = resolvePath(scope, step.path);
  const basePath = concretePath(scope, step.path);
  if (isNil(raw)) return;
  if (!Array.isArray(raw)) {
    yield { error: `expected array at ${displayPath(step.path)}`, path: basePath };
    return;
  }
  let position = 0;
  for (let i = 0; i < raw.length; i++) {
    const child = bind(scope, step.as, raw[i], position, `${basePath}[${i}]`);
    if (step.where && !testPredicate(child, step.where)) continue;
    position++;
    yield* unwind(child, spec, depth + 1);
  }
}

export function runExtract(scope: Scope, spec: ExtractSpec): ExtractResult {
  const fragments: Fragment[] = [];
  const failures: FragmentFailure[] = [];
  for (const leaf of unwind(scope, spec, 0)) {
    if ('error' in leaf) {
      failures.push({ entity: spec.entity, sourcePath: leaf.path, issues: [leaf.error] });
      continue;
    }
    const { value, issues } = evaluateFields(spec.fields, leaf.scope);
    if (issues.length) failures.push({ entity: spec.entity, sourcePath: leaf.path, issues });
    else fragments.push({ entity: spec.entity, data: value, sourcePath: leaf.path });
  }
  return { fragments, failures };
}
