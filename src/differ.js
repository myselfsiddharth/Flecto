import { annotateEncryptedChanges } from './encrypted.js';
import { diffDocumentKeys, stripDocumentPrefix } from './documents.js';

/**
 * @typedef {{ type: 'added' | 'removed' | 'changed', path: string, before?: unknown, after?: unknown, note?: string }} ChangeEvent
 */

/**
 * Where an event's path carries a synthetic multi-document prefix, the same
 * path without it. Recorded non-enumerably so the event stays byte-identical
 * everywhere it is serialized — JSON output, webhook payloads, snapshots.
 */
const SECRET_MATCH_PATH = Symbol.for('flecto.secretMatchPath');

/**
 * The path to match secret-looking *key names* against.
 *
 * For an ordinary file this is just `event.path`. For a multi-document file it
 * is the path with the document identity removed, because that identity is a
 * resource name — user data — and a Deployment called `token-service` must not
 * make every value inside it read as a secret. See documents.js.
 * @param {ChangeEvent} event
 * @returns {string}
 */
export function secretMatchPath(event) {
  const stripped = /** @type {Record<string | symbol, unknown>} */ (event)?.[SECRET_MATCH_PATH];
  return typeof stripped === 'string' ? stripped : (event?.path ?? '');
}

/**
 * @param {ChangeEvent[]} events
 * @param {readonly string[]} documentKeys
 * @returns {ChangeEvent[]}
 */
function tagSecretMatchPaths(events, documentKeys) {
  if (documentKeys.length === 0) return events;
  for (const event of events) {
    const stripped = stripDocumentPrefix(event.path, documentKeys);
    if (stripped === event.path) continue;
    Object.defineProperty(event, SECRET_MATCH_PATH, {
      value: stripped,
      enumerable: false,
      writable: false,
      configurable: true,
    });
  }
  return events;
}

/**
 * Checks whether a value is a plain object (not array, not null).
 * @param {unknown} v
 * @returns {v is Record<string, unknown>}
 */
function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const prototype = Object.getPrototypeOf(v);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Default ignore matcher:
 * - exact path match: "meta.timestamp"
 * - subtree/prefix match: "meta" ignores "meta.*" and "meta[0].*"
 * - wildcard segment match: "meta.*.timestamp"
 * - ignore by key name anywhere: "**.updated_at" or "**.timestamp"
 *
 * Array indices in paths use "[N]" segments, e.g. "servers[1].port".
 * @param {string[]} patterns
 * @returns {(path: string) => boolean}
 */
function makeIgnoreMatcher(patterns) {
  if (!patterns || patterns.length === 0) return () => false;

  const exact = new Set();
  /** @type {{ parts: string[] }[]} */
  const globs = [];
  /** @type {Set<string>} */
  const keyAnywhere = new Set();

  for (const raw of patterns) {
    const p = String(raw ?? '').trim();
    if (!p) continue;

    if (p.startsWith('**.')) {
      const key = p.slice(3).trim();
      if (key) keyAnywhere.add(key);
      continue;
    }

    if (p.includes('*')) {
      globs.push({ parts: splitPathParts(p) });
      continue;
    }

    exact.add(p);
  }

  return (path) => {
    if (exact.has(path)) return true;

    // Prefix/subtree ignore: "meta" ignores "meta.x" and "meta[0].x"
    for (const p of exact) {
      if (!p) continue;
      if (path.startsWith(p) && (path.length === p.length || path[p.length] === '.' || path[p.length] === '[')) {
        return true;
      }
    }

    if (keyAnywhere.size > 0) {
      const pathParts = splitPathParts(path);
      for (const key of keyAnywhere) {
        if (pathParts.includes(key)) return true;
      }
    }

    if (globs.length > 0) {
      const parts = splitPathParts(path);
      for (const g of globs) {
        if (matchParts(g.parts, parts)) return true;
      }
    }

    return false;
  };
}

/**
 * Split a path into comparable parts. Turns "a.b[1].c" into ["a","b","[1]","c"].
 * @param {string} path
 * @returns {string[]}
 */
function splitPathParts(path) {
  if (!path) return [];
  /** @type {string[]} */
  const parts = [];
  let buf = '';
  for (let i = 0; i < path.length; i++) {
    const ch = path[i];
    if (ch === '.') {
      if (buf) parts.push(buf);
      buf = '';
      continue;
    }
    if (ch === '[') {
      if (buf) parts.push(buf);
      buf = '';
      const end = path.indexOf(']', i);
      if (end === -1) {
        // malformed; treat as literal remainder
        buf = path.slice(i);
        break;
      }
      const bracketToken = path.slice(i, end + 1); // include brackets
      // Allow wildcard index syntax: [*]
      parts.push(bracketToken === '[*]' ? '*' : bracketToken);
      i = end;
      continue;
    }
    buf += ch;
  }
  if (buf) parts.push(buf);
  return parts;
}

/**
 * Match glob parts against actual parts. "*" matches any single part (key or index).
 * @param {string[]} patternParts
 * @param {string[]} pathParts
 * @returns {boolean}
 */
function matchParts(patternParts, pathParts) {
  if (patternParts.length !== pathParts.length) return false;
  for (let i = 0; i < patternParts.length; i++) {
    const p = patternParts[i];
    if (p === '*') continue;
    if (p !== pathParts[i]) return false;
  }
  return true;
}

/**
 * The containers on the path currently being compared, one set per side.
 *
 * A cyclic tree makes the walk reach a node it is already inside. Descending
 * again cannot find anything the in-progress comparison will not already report
 * at a shorter path, so the back-edge is dropped rather than followed. Same
 * ancestor-tracking pattern as `normalizeParsedValue` in parser.js and
 * `collectLeaves` in policy.js: added on the way in, removed on the way out, so
 * a value merely reached twice by separate branches (a DAG, not a cycle) is
 * still compared in full on each branch.
 *
 * Either side repeating is enough to stop. Tracking the *pair* instead would be
 * more precise -- it would keep descending where one side cycles and the other
 * does not -- but two cyclic trees have |before| x |after| distinct pairs, so
 * precision there buys a quadratic worst case. This is a guard against a walk
 * that will not end; bounding it by the size of the input is the property worth
 * having.
 *
 * Nothing downstream of the parser holds a cycle -- `normalizeParsedValue`
 * replaces one with its circular sentinel before a tree ever gets here -- so
 * this is a second line rather than the first. Without it the walk recurses
 * until the stack overflows, which costs real time on the way down (the path
 * string is rebuilt at every level) before throwing.
 *
 * This covers the structural walk only. `arraySignature` canonicalizes without
 * it -- that runs per array element, where the same tracking cost ~15% on a
 * 5000-element diff, and its `catch` already contains a cyclic element by
 * falling back to identity comparison.
 *
 * It is not free: the set writes cost ~20% of `diffTrees`, which the benchmark
 * puts at ~17% of a run, so ~3% end to end. Gating it behind a depth threshold
 * removes that, and was tried -- but then a cycle is followed as far as the
 * threshold, and every level of it emits a duplicate event under a
 * `self.self.self...` path. Paying 3% to keep the output right is the better
 * trade for a tool whose output is read on a pull request.
 * @typedef {{ before: Set<object>, after: Set<object> }} Ancestors
 */

/** @returns {Ancestors} */
function newAncestors() {
  return { before: new Set(), after: new Set() };
}

/**
 * Recursively diff two values at a given key path.
 * @param {unknown} before
 * @param {unknown} after
 * @param {string} path
 * @param {ChangeEvent[]} events  accumulator
 * @param {{ arrayIdKey?: string | null, arrayIdentity?: boolean, arrayIgnoreOrder?: boolean }} [options]
 * @param {Ancestors} ancestors  containers on the current path
 */
function diffValues(before, after, path, events, options = {}, ancestors = newAncestors()) {
  const beforeIsObj = isPlainObject(before);
  const afterIsObj = isPlainObject(after);
  const beforeIsArr = Array.isArray(before);
  const afterIsArr = Array.isArray(after);

  // Both plain objects → recurse into keys
  if (beforeIsObj && afterIsObj) {
    if (ancestors.before.has(before) || ancestors.after.has(after)) return;
    ancestors.before.add(before);
    ancestors.after.add(after);
    diffObjects(before, after, path, events, options, ancestors);
    ancestors.before.delete(before);
    ancestors.after.delete(after);
    return;
  }

  // Both arrays → diff by index or identity key
  if (beforeIsArr && afterIsArr) {
    if (ancestors.before.has(before) || ancestors.after.has(after)) return;
    ancestors.before.add(before);
    ancestors.after.add(after);
    diffArrays(before, after, path, events, options, ancestors);
    ancestors.before.delete(before);
    ancestors.after.delete(after);
    return;
  }

  // Both nullish/undefined
  if ((before == null) && (after == null)) {
    return;
  }

  // Structural type change (e.g. object → scalar, array → object)
  if (
    (beforeIsObj || beforeIsArr) !== (afterIsObj || afterIsArr) ||
    (beforeIsObj !== afterIsObj) ||
    (beforeIsArr !== afterIsArr)
  ) {
    const beforeType = beforeIsObj ? 'object' : beforeIsArr ? 'array' : typeof before;
    const afterType = afterIsObj ? 'object' : afterIsArr ? 'array' : typeof after;
    events.push({
      type: 'changed',
      path,
      before,
      after,
      note: `type changed from ${beforeType} to ${afterType}`,
    });
    return;
  }

  // Scalar comparison — note type changes
  if (before !== after) {
    const beforeType = typeof before;
    const afterType = typeof after;
    const event = { type: 'changed', path, before, after };
    if (beforeType !== afterType) {
      event.note = `type changed from ${beforeType} to ${afterType}`;
    }
    events.push(event);
  }
}

/**
 * Diff two plain objects. Key ordering is intentionally ignored.
 * @param {Record<string, unknown>} before
 * @param {Record<string, unknown>} after
 * @param {string} basePath
 * @param {ChangeEvent[]} events
 * @param {{ arrayIdKey?: string | null, arrayIdentity?: boolean, arrayIgnoreOrder?: boolean }} [options]
 * @param {Ancestors} [ancestors]
 */
function diffObjects(before, after, basePath, events, options = {}, ancestors = newAncestors()) {
  const beforeKeys = new Set(Object.keys(before));
  const afterKeys = new Set(Object.keys(after));

  // Keys only in "after" → added
  for (const key of afterKeys) {
    if (!beforeKeys.has(key)) {
      const childPath = basePath ? `${basePath}.${key}` : key;
      events.push({ type: 'added', path: childPath, after: after[key] });
    }
  }

  // Keys only in "before" → removed
  for (const key of beforeKeys) {
    if (!afterKeys.has(key)) {
      const childPath = basePath ? `${basePath}.${key}` : key;
      events.push({ type: 'removed', path: childPath, before: before[key] });
    }
  }

  // Keys in both → recurse
  for (const key of beforeKeys) {
    if (afterKeys.has(key)) {
      const childPath = basePath ? `${basePath}.${key}` : key;
      diffValues(before[key], after[key], childPath, events, options, ancestors);
    }
  }
}

/**
 * @param {unknown} item
 * @param {string} idKey
 * @returns {string | null}
 */
function identityKey(item, idKey) {
  if (!isPlainObject(item)) return null;
  if (!Object.prototype.hasOwnProperty.call(item, idKey)) return null;
  const v = item[idKey];
  if (v == null || typeof v === 'object') return null;
  return String(v);
}

/**
 * @param {unknown[]} items
 * @param {string} idKey
 * @returns {Map<string, { value: unknown, index: number }> | null}
 */
function identityMap(items, idKey) {
  /** @type {Map<string, { value: unknown, index: number }>} */
  const map = new Map();
  for (let i = 0; i < items.length; i++) {
    const key = identityKey(items[i], idKey);
    if (key == null || map.has(key)) return null;
    map.set(key, { value: items[i], index: i });
  }
  return map;
}

// `KEY=VALUE`, or a bare `KEY` (Compose's pass-through from the host).
export const ASSIGNMENT_RE = /^([A-Za-z_][A-Za-z0-9_.-]*)(?:=|$)/;

// `-x`, `--name`, or `--name=value`: a command-line flag, keyed by its name.
export const FLAG_RE = /^(-{1,2}[A-Za-z0-9][A-Za-z0-9_.-]*)(?:=|$)/;

/**
 * String-list shapes that are really maps, and how each is keyed.
 *
 * Compose writes `environment`, `labels` and `build.args` either as a map or as
 * a list of `KEY=VALUE`, and means the same thing by both. Diffed by position,
 * one inserted variable turned every later line into a `changed` pairing two
 * unrelated variables (#226); one removed container arg did the same to every
 * later flag (#238). A list counts only when every item has the shape and keys
 * are unique, so a repeated `--set` falls back to position.
 *
 * Assignments also need at least one `=`, so a plain word list such as
 * `command: [python, app.py]` keeps its order-sensitive diff. A flag list does
 * not: `[-v, --debug]` is already unambiguous, and `["--port", "8080"]` or
 * `["-c", "echo hi"]` fail the shape and keep position.
 * @type {Array<{ re: RegExp, needsValue: boolean }>}
 */
const KEYED_STRING_SHAPES = [
  { re: ASSIGNMENT_RE, needsValue: true },
  { re: FLAG_RE, needsValue: false },
];

/**
 * Key a list of strings by the given shape, or return null when it is not one.
 * @param {unknown[]} items
 * @param {RegExp} re
 * @returns {Map<string, { value: unknown, index: number }> | null}
 */
function keyedStringMap(items, re) {
  /** @type {Map<string, { value: unknown, index: number }>} */
  const map = new Map();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (typeof item !== 'string') return null;
    const match = re.exec(item);
    if (!match || map.has(match[1])) return null;
    map.set(match[1], { value: item, index: i });
  }
  return map;
}

/**
 * Both sides have the same keyed shape (see KEYED_STRING_SHAPES).
 * @param {unknown[]} before
 * @param {unknown[]} after
 * @returns {{ beforeMap: Map<string, { value: unknown, index: number }>, afterMap: Map<string, { value: unknown, index: number }> } | null}
 */
function assignmentMaps(before, after) {
  const assigns = (item) => typeof item === 'string' && item.includes('=');
  for (const { re, needsValue } of KEYED_STRING_SHAPES) {
    const beforeMap = keyedStringMap(before, re);
    const afterMap = beforeMap && keyedStringMap(after, re);
    if (!beforeMap || !afterMap) continue;
    if (beforeMap.size === 0 && afterMap.size === 0) continue;
    if (needsValue && !before.some(assigns) && !after.some(assigns)) continue;
    return { beforeMap, afterMap };
  }
  return null;
}

// A Compose service's `volumes` list: `services.<name>.volumes`, with no list
// index in between. Kubernetes `spec.volumes` and other lists called `volumes`
// don't start at `services`, so they keep their own diff.
const COMPOSE_VOLUMES_PATH = /^services\.[^[\]]+\.volumes$/;

// The mode after a short-form target: `ro`, `rw`, `z`, `Z`, `nocopy`, `ro,z` ...
const VOLUME_MODE_RE = /^[A-Za-z]+(?:,[A-Za-z]+)*$/;

/**
 * The container path a Compose `volumes` item mounts at, or null when the item
 * doesn't parse as one.
 *
 * - `./src:/app/src`, `./src:/app/src:ro`, `named:/data`: the second field.
 * - `/data` (an anonymous volume): the item itself.
 * - `{ type: bind, source: ./src, target: /app/src }` (long form): `target`.
 * - `C:\src:/app/src`: the drive-letter colon belongs to the source, so the
 *   target is still `/app/src`.
 *
 * A short-form target must be an absolute container path, so `/data:ro` (a
 * mode in the target's place) and anything with more fields don't parse.
 * @param {unknown} item
 * @returns {string | null}
 */
export function composeVolumeTarget(item) {
  if (isPlainObject(item)) {
    return typeof item.target === 'string' && item.target !== '' ? item.target : null;
  }
  if (typeof item !== 'string') return null;
  const drive = /^[A-Za-z]:[\\/]/.test(item) ? item.slice(0, 2) : '';
  const fields = item.slice(drive.length).split(':');
  fields[0] = drive + fields[0];
  if (fields.length > 3 || (fields.length === 3 && !VOLUME_MODE_RE.test(fields[2]))) return null;
  const target = fields.length === 1 ? fields[0] : fields[1];
  return target.startsWith('/') ? target : null;
}

/**
 * Key a Compose service's `volumes` by mount target, or return null when the
 * list isn't one or an item doesn't parse or two items share a target. Diffed
 * by position, one removed mount paired every later mount with an unrelated one
 * (pavlof01/jslab#58); keyed, it is one `removed volumes["/app/src"]`.
 * @param {unknown[]} items
 * @returns {Map<string, { value: unknown, index: number }> | null}
 */
function composeVolumeMap(items) {
  /** @type {Map<string, { value: unknown, index: number }>} */
  const map = new Map();
  for (let i = 0; i < items.length; i++) {
    const target = composeVolumeTarget(items[i]);
    if (target === null || map.has(target)) return null;
    map.set(target, { value: items[i], index: i });
  }
  return map;
}

/**
 * Both sides are Compose service volumes that key cleanly (see composeVolumeMap).
 * @param {unknown[]} before
 * @param {unknown[]} after
 * @param {string} basePath
 * @returns {{ beforeMap: Map<string, { value: unknown, index: number }>, afterMap: Map<string, { value: unknown, index: number }> } | null}
 */
function composeVolumeMaps(before, after, basePath) {
  if (!COMPOSE_VOLUMES_PATH.test(basePath)) return null;
  const beforeMap = composeVolumeMap(before);
  const afterMap = beforeMap && composeVolumeMap(after);
  return beforeMap && afterMap ? { beforeMap, afterMap } : null;
}

/**
 * Select a configured identity key, or auto-detect id then name.
 * @param {unknown[]} before
 * @param {unknown[]} after
 * @param {{ arrayIdKey?: string | null, arrayIdentity?: boolean }} options
 * @returns {string | null}
 */
function resolveArrayIdKey(before, after, options) {
  // An explicit key always enables identity matching, even when arrayIdentity
  // is off (e.g. .flectorc arrayId:false plus CLI --array-id-key).
  const configured = options.arrayIdKey ? String(options.arrayIdKey) : null;
  if (configured) return configured;

  if (options.arrayIdentity === false) return null;

  for (const candidate of ['id', 'name']) {
    if (identityMap(before, candidate) && identityMap(after, candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Produce a stable JSON signature for order-insensitive array comparison.
 * Object keys are sorted so their insertion order does not affect equality.
 * Non-JSON values fall back to their identity, avoiding serialization errors.
 * @param {unknown} value
 * @returns {unknown}
 */
function arraySignature(value) {
  try {
    const canonicalize = (item) => {
      if (Array.isArray(item)) return item.map(canonicalize);
      if (
        !isPlainObject(item) ||
        (Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null)
      ) {
        return item;
      }
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .map((key) => [key, canonicalize(item[key])])
      );
    };
    const signature = JSON.stringify(canonicalize(value));
    return signature === undefined ? value : signature;
  } catch {
    return value;
  }
}

/**
 * Diff arrays by configured or auto-detected identity key; otherwise by index.
 * @param {unknown[]} before
 * @param {unknown[]} after
 * @param {string} basePath
 * @param {ChangeEvent[]} events
 * @param {{ arrayIdKey?: string | null, arrayIdentity?: boolean, arrayIgnoreOrder?: boolean }} [options]
 * @param {Ancestors} [ancestors]
 */
function diffArrays(before, after, basePath, events, options = {}, ancestors = newAncestors()) {
  const idKey = resolveArrayIdKey(before, after, options);
  const assignments = !idKey && options.arrayIdentity !== false
    ? composeVolumeMaps(before, after, basePath) ?? assignmentMaps(before, after)
    : null;

  if (idKey || assignments) {
    const { beforeMap, afterMap } = assignments
      ?? { beforeMap: identityMap(before, idKey), afterMap: identityMap(after, idKey) };

    if (beforeMap && afterMap) {
      for (const [key, afterItem] of afterMap) {
        const childPath = `${basePath}[${JSON.stringify(key)}]`;
        if (!beforeMap.has(key)) {
          events.push({ type: 'added', path: childPath, after: afterItem.value });
        } else {
          diffValues(beforeMap.get(key).value, afterItem.value, childPath, events, options, ancestors);
        }
      }
      for (const [key, beforeItem] of beforeMap) {
        if (!afterMap.has(key)) {
          const childPath = `${basePath}[${JSON.stringify(key)}]`;
          events.push({ type: 'removed', path: childPath, before: beforeItem.value });
        }
      }
      return;
    }
  }

  if (options.arrayIgnoreOrder) {
    // Order-insensitive without id key: multiset compare via JSON signatures
    /** @type {Map<unknown, { count: number, value: unknown }>} */
    const counts = new Map();
    for (const value of before) {
      const signature = arraySignature(value);
      const entry = counts.get(signature);
      if (entry) entry.count++;
      else counts.set(signature, { count: 1, value });
    }
    for (const value of after) {
      const entry = counts.get(arraySignature(value));
      if (entry?.count > 0) entry.count--;
      else events.push({ type: 'added', path: `${basePath}[*]`, after: value });
    }
    for (const entry of counts.values()) {
      for (let i = 0; i < entry.count; i++) {
        events.push({ type: 'removed', path: `${basePath}[*]`, before: entry.value });
      }
    }
    return;
  }

  const maxLen = Math.max(before.length, after.length);
  for (let i = 0; i < maxLen; i++) {
    const childPath = `${basePath}[${i}]`;
    if (i >= before.length) {
      events.push({ type: 'added', path: childPath, after: after[i] });
    } else if (i >= after.length) {
      events.push({ type: 'removed', path: childPath, before: before[i] });
    } else {
      diffValues(before[i], after[i], childPath, events, options, ancestors);
    }
  }
}

/**
 * Compute the semantic difference between two parsed config trees.
 * Accepts any JSON-like values at the root (object/array/scalar/null).
 * @param {unknown} before
 * @param {unknown} after
 * @param {{ ignorePaths?: string[], arrayIdKey?: string | null, arrayIdentity?: boolean, arrayIgnoreOrder?: boolean }} [options]
 * @returns {ChangeEvent[]}
 */
export function diffTrees(before, after, options = {}) {
  /** @type {ChangeEvent[]} */
  const events = [];
  const ignore = makeIgnoreMatcher(options.ignorePaths ?? []);
  const diffOpts = {
    arrayIdKey: options.arrayIdKey ?? null,
    arrayIdentity: options.arrayIdentity !== false,
    arrayIgnoreOrder: Boolean(options.arrayIgnoreOrder),
  };

  // Root handling: avoid assuming object roots. The roots are recorded here
  // because these two calls bypass `diffValues`, which is where every other
  // container is recorded -- without it a cycle back to the root would be
  // caught one level deeper than it should be.
  const ancestors = newAncestors();
  if (isPlainObject(before) && isPlainObject(after)) {
    ancestors.before.add(before);
    ancestors.after.add(after);
    diffObjects(before, after, '', events, diffOpts, ancestors);
  } else if (Array.isArray(before) && Array.isArray(after)) {
    ancestors.before.add(before);
    ancestors.after.add(after);
    diffArrays(before, after, '', events, diffOpts, ancestors);
  } else {
    // Compare as a single root value. Use "<root>" so we can still ignore it if desired.
    diffValues(before, after, '<root>', events, diffOpts, ancestors);
  }

  // Encrypted files carry signals a key-by-key walk cannot express: the file
  // gaining or losing encryption, and a MAC that moved on its own. This is a
  // no-op — the same array, untouched — when neither side is encrypted.
  // Ignore patterns are applied afterwards so `--ignore` silences the derived
  // paths exactly like any other.
  const annotated = annotateEncryptedChanges(before, after, events).filter(e => !ignore(e.path));

  // Multi-document paths carry a resource name in front. Record what secret-name
  // matching should look at, once, here — the renderers see events and nothing
  // else, and a resource name must never decide whether a value gets masked.
  return tagSecretMatchPaths(annotated, diffDocumentKeys(before, after));
}
