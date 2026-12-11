#!/usr/bin/env node

import { program } from 'commander';
import { readFileSync, writeFileSync, mkdirSync, existsSync, realpathSync } from 'fs';
import { resolve, relative, dirname, basename, join, isAbsolute } from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import chalk from 'chalk';

import { parseFile, isSupported, parseContent } from './src/parser.js';
import { diffTrees } from './src/differ.js';
import { documentKeysOf, withDocumentKeys } from './src/documents.js';
import { startWatcher } from './src/watcher.js';
import {
  renderChanges,
  renderDiff,
  renderError,
  renderInfo,
  renderNote,
  renderWarn,
  renderPolicyFindings,
  maskChangeEvent,
  maskFindings,
} from './src/renderer.js';
import { deliverPrComment, renderPrComment } from './src/pr-comment.js';
import { PR_PROVIDER_IDS } from './src/pr-providers.js';
import {
  diffTerraformPlan,
  formatPlanSummary,
  readTerraformPlanFile,
} from './src/terraform.js';
import { renderReportHtml } from './src/report.js';
import { fireAlerts } from './src/alerter.js';
import { resolveWebhookFormat, WEBHOOK_FORMAT_CHOICES } from './src/notifiers.js';
import { createEnvelope } from './src/envelope.js';
import { startLanguageServer } from './src/lsp.js';
import { buildSarif } from './src/sarif.js';
import {
  maskState,
  resolveSnapshotStore,
  SNAPSHOT_MASK_MODES,
  SNAPSHOT_STORE_IDS,
} from './src/snapshot-store.js';
import {
  loadBaseline,
  applyBaseline,
  buildBaselineFile,
  writeBaselineFile,
  baselineRelativePath,
} from './src/baseline.js';
import {
  suppressionFormat,
  parseSuppressions,
  applySuppressions,
} from './src/suppressions.js';
import {
  evaluatePolicies,
  highestSeverity,
  listPolicyPacks,
  addPolicyPackFromPackage,
} from './src/policy.js';
import { testPolicyFixture } from './src/policy-test.js';
import { makeCliRunner, runStdioServer } from './src/mcp.js';
import {
  assertExplainNotFromRc,
  buildExplainPayload,
  buildExplainRequest,
  describeRequest,
  estimateInputTokens,
  EXPLAIN_PROVIDERS,
  formatNarration,
  narrate,
  resolveExplainConfig,
} from './src/explain.js';
import {
  loadRcConfig,
  resolveEffectiveOptions,
  resolveFiles,
  initRcFile,
  resolveProfileName,
  resolvePolicyOptions,
  assertTargetContained,
  assertWriteDestinationContained,
  assertAlertActionsFromCli,
  assertSnapshotRefFromCli,
  assertSafeGitRef,
} from './src/config.js';

const PKG = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'package.json'), 'utf8'),
);

const FAIL_ON_CHOICES = ['changed', 'added', 'removed', 'policy', 'error', 'warn'];

/**
 * `flecto plan` defaults. A plan is expected to contain changes — that is the
 * point of running one — so gating on `changed` the way `ci` does would fail
 * every non-empty plan. The `terraform` pack reserves `error` for the patterns
 * that genuinely should block a merge and leaves cost and sizing advice at
 * `warn`, so `error` is the default gate; `--fail-on policy` or `warn` widens it.
 */
const PLAN_DEFAULT_FAIL_ON = 'error';
const PLAN_DEFAULT_POLICIES = 'terraform';

/**
 * Put the live side of a diff in the same form the store recorded the baseline
 * in.
 *
 * A masked store holds `flecto:sha256:…` where a secret was. Diffing that
 * against the plaintext on disk would report every secret in the file as changed
 * on every single run — noise that would train a team to ignore the tool, from a
 * store whose whole purpose is to be trusted. Masking both sides compares digest
 * to digest, so a rotated credential still reports as changed and an untouched
 * one reports nothing.
 * @template T
 * @param {T} state
 * @param {import('./src/snapshot-store.js').SnapshotStore} store
 * @returns {T}
 */
function alignStateWithStore(state, store) {
  return store.maskMode === 'hash' ? /** @type {T} */ (maskState(state)) : state;
}

/**
 * Resolve the snapshot store a command should read and write (#141).
 *
 * Every snapshot consumer goes through this, so `--snapshot-store shared` in
 * `.flectorc` means the same thing to `watch`, `ci`, `history`, and `report` —
 * a store the editor of the config and the runner gating it disagree about
 * would be worse than having only the local one.
 * @param {Record<string, unknown>} effective
 * @returns {import('./src/snapshot-store.js').SnapshotStore}
 */
function snapshotStoreFromEffective(effective) {
  return resolveSnapshotStore({
    store: effective.snapshotStore,
    dir: effective.snapshotDir,
    mask: effective.snapshotMask,
    retention: effective.snapshotRetention,
    cwd: process.cwd(),
  });
}

function summarizeSnapshotHistory(snapshots, limit, diffOpts = {}) {
  const byFile = new Map();
  for (const snapshot of snapshots) {
    const records = byFile.get(snapshot.file) ?? [];
    records.push(snapshot);
    byFile.set(snapshot.file, records);
  }

  const summaries = [];
  for (const records of byFile.values()) {
    records.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    for (let index = 0; index < records.length; index += 1) {
      // The previous snapshot of the *same file* is the baseline, and it may
      // fall outside the limit window — so carry it here rather than letting
      // callers infer it from the truncated result.
      const previous = index === 0 ? null : records[index - 1];
      const changes = previous
        ? diffTrees(previous.state, records[index].state, diffOpts)
        : [];
      summaries.push({
        ...records[index],
        previousCreatedAt: previous ? previous.createdAt : null,
        changes,
        changeCount: changes.length,
      });
    }
  }

  return summaries
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, limit);
}

function parseCsv(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  return String(value).split(',').map((s) => s.trim()).filter(Boolean);
}

function parseFailOn(value) {
  const rules = parseCsv(value);
  const invalid = rules.filter((rule) => !FAIL_ON_CHOICES.includes(rule));
  if (invalid.length > 0) {
    throw new Error(
      `--fail-on contains unknown trigger${invalid.length === 1 ? '' : 's'}: ${invalid.join(', ')}. `
      + `Valid triggers: ${FAIL_ON_CHOICES.join(', ')}`,
    );
  }
  return new Set(rules);
}

function parseHeaders(headerList) {
  const webhookHeaders = {};
  if (!Array.isArray(headerList)) return webhookHeaders;
  for (const h of headerList) {
    const idx = String(h).indexOf(':');
    if (idx > 0) {
      const k = String(h).slice(0, idx).trim();
      const v = String(h).slice(idx + 1).trim();
      if (k) webhookHeaders[k] = v;
    }
  }
  return webhookHeaders;
}

function validateMode(mode) {
  if (!['compact', 'verbose'].includes(mode)) {
    throw new Error('--mode must be "compact" or "verbose"');
  }
}

function validateInterval(interval) {
  if (Number.isNaN(interval) || interval < 10) {
    throw new Error('--interval must be a number >= 10');
  }
}

function stripUnsetCliOverrides(opts, command) {
  return Object.fromEntries(
    Object.entries(opts).filter(([key]) => command.getOptionValueSource(key) === 'cli'),
  );
}

function diffOptionsFromEffective(effective, ignorePaths) {
  const arrayIdKey = effective.arrayIdKey || null;
  return {
    ignorePaths,
    arrayIdKey,
    // Explicit --array-id-key / arrayIdKey enables identity matching even when
    // .flectorc sets arrayId:false (index escape hatch for auto-detect only).
    arrayIdentity: arrayIdKey ? true : effective.arrayId !== false,
    arrayIgnoreOrder: Boolean(effective.arrayIgnoreOrder),
  };
}

function maybeMaskChanges(events, maskSecrets) {
  if (!maskSecrets) return events;
  return events.map(maskChangeEvent);
}

/**
 * @param {import('./src/policy.js').PolicyFinding[]} findings
 * @param {import('./src/differ.js').ChangeEvent[]} changes
 * @param {boolean} maskSecrets
 * @returns {import('./src/policy.js').PolicyFinding[]}
 */
function maybeMaskFindings(findings, changes, maskSecrets) {
  if (!maskSecrets) return findings;
  return maskFindings(findings, changes);
}

/**
 * Every command's targets pass through here, which makes it the one place the
 * symlink-escape check has to run: a target that leaves the project through a
 * link is refused before anything reads it.
 * @param {string[]} files
 * @returns {string[]} the same list
 */
function assertTargetsContained(files) {
  for (const file of files) assertTargetContained(file, process.cwd());
  return files;
}

async function resolveTargetFiles(cliFiles, rcConfig) {
  if (cliFiles && cliFiles.length > 0) {
    const direct = [];
    const globPatterns = [];
    for (const entry of cliFiles) {
      if (/[*?[\]{}]/.test(entry)) {
        globPatterns.push(entry);
      } else {
        direct.push(resolve(entry));
      }
    }
    let expanded = [];
    if (globPatterns.length > 0) {
      expanded = await resolveFiles({
        cwd: process.cwd(),
        files: globPatterns,
        exclude: rcConfig?.exclude ?? [],
      });
    }
    return assertTargetsContained([...new Set([...direct, ...expanded])]);
  }

  return assertTargetsContained(await resolveFiles({
    cwd: process.cwd(),
    files: rcConfig?.files ?? [],
    include: rcConfig?.include ?? [],
    exclude: rcConfig?.exclude ?? [],
  }));
}

/**
 * Restore the parser's multi-document signal onto a state read back from a
 * snapshot. A snapshot is plain JSON, so the in-memory marking is gone; a
 * snapshot written before this field existed simply leaves the provenance
 * unknown, which is what it is.
 * @param {unknown} state
 * @param {unknown} snapshot the parsed snapshot envelope
 * @returns {unknown} the same state
 */
function restoreSnapshotDocumentKeys(state, snapshot) {
  const documents = /** @type {{ documents?: unknown }} */ (snapshot)?.documents;
  if (!Array.isArray(documents)) return state;
  return withDocumentKeys(state, documents.map(String));
}

/**
 * Read a snapshot named as a path, with the containment every other read in
 * Flecto already has.
 *
 * A baseline path is attacker-reachable in the shape that matters: the
 * operator names an in-repo snapshot such as `.flecto/baseline.json`, and the
 * pull request replaces that file with a symlink. Without this check the
 * contents of any JSON file on the runner became the "baseline" and were
 * printed as `removed` changes -- the same read-outside-the-repo leak that
 * `assertTargetContained` was added for, and that `src/mcp.js` already refuses
 * for a ref naming a file. This was the one remaining surface without the rule.
 *
 * `assertTargetContained` is about escape, not location, so an operator's
 * deliberate absolute path to a snapshot outside the project still works.
 * @param {string} given
 * @param {string} option the flag to name in an error
 * @returns {unknown}
 */
function readSnapshotFile(given, option) {
  if (given === '') {
    // An unset CI variable expands to this. Everything else here refuses
    // loudly; silently falling back to the local store would be the one path
    // that quietly compares against something the operator did not choose.
    throw new Error(`${option} was given an empty value`);
  }
  const resolved = resolve(given);
  assertTargetContained(resolved, process.cwd());
  if (!existsSync(resolved)) throw new Error(`no snapshot file at "${given}"`);
  return readSnapshotStateFromFile(resolved);
}

function readSnapshotStateFromFile(snapshotPath) {
  const snap = JSON.parse(readFileSync(snapshotPath, 'utf8'));
  return restoreSnapshotDocumentKeys(snap?.state ?? snap, snap);
}

/**
 * Resolve a file to a path relative to its git repository root.
 *
 * `git show <rev>:<path>` interprets <path> from the repository root, so a
 * cwd-relative path breaks whenever Flecto runs from a subdirectory. Both sides
 * are canonicalized first: process.cwd() reports a symlink-resolved path while
 * CLI arguments keep the symlinks the user typed, and on macOS /tmp and
 * /var/folders are symlinks, so comparing the two forms directly misresolves.
 * @param {string} filePath
 * @returns {string} POSIX-style path relative to the repository root
 */
function gitRepoRelativePath(filePath) {
  const top = execFileSync('git', ['-C', dirname(filePath), 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  }).trim();
  // Canonicalize the *directory* and keep the name as written. Canonicalizing
  // the file itself resolved its final symlink, so the path handed to
  // `git show` was the link's destination rather than the path the operator
  // gated -- and a pull request that replaced the gated file with a link to any
  // other file unchanged in the baseline got `before == after`, a genuinely
  // empty diff that no --fail-on value catches. Every reason the comment above
  // gives for canonicalizing (Windows 8.3 and case, the macOS /tmp and /var
  // links) is a property of directories, so none of it is lost.
  const nominal = join(canonicalPath(dirname(filePath)), basename(filePath));
  return relative(canonicalPath(top), nominal).replaceAll('\\', '/');
}

/**
 * Is the entry at this path, in this commit, a symbolic link?
 *
 * Git stores a link as mode 120000 whose blob is the *target path*, so reading
 * one as a config file yields the target string rather than any configuration.
 * That is a baseline Flecto cannot honestly compare against, and saying so
 * beats emitting a diff between a filename and a document.
 * @param {string} commit
 * @param {string} rel
 * @param {string} dir
 * @returns {boolean}
 */
function baselineEntryIsSymlink(commit, rel, dir) {
  return baselineEntryMode(commit, rel, dir) === '120000';
}

/**
 * The git mode of the entry at this path in this commit: '' when the commit
 * has no such path, null when git could not answer.
 * @param {string} commit
 * @param {string} rel
 * @param {string} dir
 * @returns {string | null}
 */
function baselineEntryMode(commit, rel, dir) {
  try {
    // `rel` is relative to the repository root, and without --full-tree
    // ls-tree resolves it against `dir`: for any file below the root it looked
    // up `sub/sub/file`, found nothing, and the symlink check never fired.
    return execFileSync(
      'git',
      ['-C', dir, 'ls-tree', '--full-tree', '--format=%(objectmode)', '--end-of-options', commit, '--', rel],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
  } catch {
    return null;
  }
}

/**
 * Returned in place of a baseline state when `--new-files added` is set and the
 * baseline commit does not contain the file. A distinct value rather than an
 * empty document, so the caller cannot mistake "this file is new" for "this
 * file was empty" (#186), and has to say which one it is reporting.
 */
const NEW_FILE = Symbol('new file');

/**
 * An empty baseline of the same shape as the head document, so every key
 * diffs as `added`. Not `parseContent(path, '')`: JSON has no empty document.
 * @param {unknown} after
 */
function emptyBaselineLike(after) {
  if (Array.isArray(after)) return [];
  if (after !== null && typeof after === 'object') return {};
  return null;
}

/**
 * True for a parsed document with nothing in it: `null`, `{}` or `[]`. An
 * empty file parses to one of these, depending on its format.
 * @param {unknown} state
 * @returns {boolean}
 */
function isEmptyDocument(state) {
  if (state === null || state === undefined) return true;
  if (Array.isArray(state)) return state.length === 0;
  return typeof state === 'object' && Object.keys(state).length === 0;
}

/**
 * Resolve symlinks where possible, falling back to the input when the path does
 * not exist on disk.
 *
 * `realpathSync.native` is tried first because on Windows it asks the OS for the
 * final path, which resolves 8.3 short names and normalizes case. Those are not
 * cosmetic here: `git rev-parse --show-toplevel` reports the long form, while
 * `os.tmpdir()` and many shells hand Flecto the short one
 * (`C:\Users\RUNNER~1\...`). The JS `realpathSync` leaves both as written, so
 * the two spellings of one directory compare as different and `relative()`
 * produces a path that climbs out of the repository -- making
 * `--snapshot-ref <git-ref>` fail on a file that is plainly tracked.
 *
 * On Linux and macOS the two agree for any path that exists, so this only ever
 * changes the Windows result.
 * @param {string} path
 * @returns {string}
 */
function canonicalPath(path) {
  try {
    return realpathSync.native(path);
  } catch {
    // Falls back for a path that does not exist yet, and for the rare platform
    // where the native call is unavailable.
  }
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function gitFailureReason(err) {
  if (err?.code === 'ENOENT') return 'git is not installed or not on PATH';
  if (err?.status === 128) return 'this is not a git repository';
  // The most likely remaining cause by far: `--end-of-options` arrived in git
  // 2.24 (2019), and an older git rejects it as an unknown option. Naming a
  // version someone can check beats printing the raw spawn failure.
  return 'git rejected the command -- Flecto needs git 2.24 or newer'
    + ` (${String(err?.message ?? 'unknown error').split('\n')[0]})`;
}

/**
 * Resolve a ref to the single commit it names, or null when it names none.
 *
 * `git show` accepts far more than a commit: `A..B` is a *range*, and asking
 * it to show one succeeds while printing nothing. An empty read then parses as
 * an empty document, every key looks `added` rather than `changed`, and the
 * default `--fail-on changed,policy,error` never fires -- the same silent-pass
 * chain as the `--output=` injection, reached without a single dash.
 * `rev-parse --verify <ref>^{commit}` refuses anything that is not exactly one
 * commit, which closes the whole shape rather than the one spelling of it.
 *
 * Resolving also means the value handed to `git show` afterwards is a hex SHA
 * this function produced, not a string the attacker wrote.
 * @param {string} ref
 * @param {string} dir a directory inside the repository
 * @returns {string | null} the commit SHA, or null when `ref` is not a revision
 */
function resolveGitCommit(ref, dir) {
  try {
    const out = execFileSync(
      'git',
      ['-C', dir, 'rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
    return { usable: true, commit: out || null };
  } catch (err) {
    // Exactly one failure means "git works, that revision is not here": exit 1
    // from `--verify --quiet`. Everything else -- git missing (ENOENT), not a
    // repository (128), an option this git does not know (pre-2.24) -- means
    // Flecto cannot tell whether the ref exists. Collapsing those into "not a
    // revision" is what let a missing git turn a baseline into whatever file
    // happened to share the ref's name.
    if (err?.status === 1) return { usable: true, commit: null };
    return { usable: false, commit: null, reason: gitFailureReason(err) };
  }
}

/**
 * Is this value written the way a *path* is written, rather than a revision?
 *
 * `--snapshot-ref` has always accepted either a git revision or a snapshot
 * file, and that ambiguity is the vulnerability: the file is resolved against
 * the checkout root, whose file names an untrusted pull request controls. A
 * pull request that commits a file named after the operator's ref replaces the
 * baseline with one the attacker wrote, and since they can make it match their
 * own tip exactly, the diff is genuinely empty -- no `--fail-on` setting
 * catches it.
 *
 * The first attempt at this asked "does the value look like a revision?" and
 * refused the file branch when it did. That is a denylist over a value space
 * identical to the one it is trying to exclude: branch and tag names are
 * ordinary words, so `origin/main`, `main`, and `v1.2.3` all fell through it
 * and stayed exploitable -- and `origin/main` is the form this project's own
 * documentation puts in a workflow.
 *
 * So the polarity is inverted. The *file* branch must prove itself, and the
 * proof is a shape the git ref grammar cannot produce: an absolute path, or an
 * explicit `./` or `../`. Everything else must resolve as a revision or the run
 * fails, pointing at `--snapshot-file`. The failure mode is now "a snapshot
 * file named like a ref is refused, and says which flag to use" rather than
 * "an attacker's file is read as the baseline".
 * @param {string} value
 * @returns {boolean}
 */
function isExplicitPath(value) {
  // git-check-ref-format forbids a ref whose component begins with `.` and a
  // ref beginning with `/`, so none of these can name a revision. An earlier
  // version of this also accepted a `.json`/`.yaml` suffix, which was the same
  // mistake a third time: those ARE legal in a ref name, so `release/v1.json`
  // skipped git entirely and read an attacker's committed file in preference to
  // a real, resolvable tag of that name. A suffix is a convention; these are a
  // grammar.
  return isAbsolute(value)
    || value.startsWith('./')
    || value.startsWith('../')
    || value.startsWith('.\\')
    || value.startsWith('..\\');
}

function readSnapshotStateFromRef(filePath, snapshotRef, store, snapshotFile, { newFiles = 'fail' } = {}) {
  if (snapshotRef === '') {
    // The same unset-CI-variable case readSnapshotFile refuses. Falling back to
    // the store here would compare against something the operator did not
    // choose -- and on an untrusted pull request a committed shared store is
    // something the change under review wrote.
    throw new Error('--snapshot-ref was given an empty value');
  }
  // `--snapshot-file` is the unambiguous form: a path, never a revision. It
  // exists because overloading one flag with both is what made an
  // attacker-committed file able to stand in for the operator's baseline.
  if (snapshotFile !== undefined) {
    return readSnapshotFile(String(snapshotFile), '--snapshot-file');
  }
  if (!snapshotRef) {
    // Failing closed here is right — a diff with no baseline is not a clean
    // diff — but an ENOENT on a hashed filename explains nothing. The default
    // store is local to the working directory, so this is what an ephemeral CI
    // runner hits on every run; the message names the store it looked in and
    // the two ways to give it one (#141).
    const record = store.readLatest(filePath);
    if (!record) {
      throw new Error(`no snapshot has been saved for this file (${store.emptyHint})`);
    }
    return record.state;
  }
  // The path decision comes before assertSafeGitRef, which refuses `..` -- a
  // legitimate `../snapshots/base.json` is a path, not a commit range.
  if (isExplicitPath(String(snapshotRef))) {
    return readSnapshotFile(String(snapshotRef), '--snapshot-ref');
  }

  const ref = assertSafeGitRef(snapshotRef);
  const repoDir = dirname(resolve(filePath));
  const { usable, commit, reason } = resolveGitCommit(ref, repoDir);
  if (!usable) {
    // Never fall through to a file here. Not knowing whether the revision
    // exists is exactly when reading a same-named file is most dangerous.
    throw new Error(
      `cannot resolve "${ref}" as a git revision: ${reason}.`
      + ' Pass --snapshot-file <path> if you meant a snapshot file.',
    );
  }
  if (!commit) {
    const shadow = resolve(ref);
    throw new Error(
      `"${ref}" does not resolve to a git revision here`
      + ' (a shallow clone is the usual reason -- on a pull request, actions/checkout does not'
      + ' create origin/<base> unless you fetch it; try fetch-depth: 0).'
      + (existsSync(shadow)
        ? ` A file named "${ref}" exists and was NOT read as the baseline: a pull request can`
        + ' commit such a file, and reading it would let the change under review choose what it'
        + ' is compared against. Pass --snapshot-file if you genuinely meant that file.'
        : ' Pass --snapshot-file <path> if you meant a snapshot file.'),
    );
  }

  const rel = gitRepoRelativePath(filePath);
  // A file the baseline commit does not have is a file this change adds. The
  // default is still to fail closed: a rename reads as a new file too, and
  // turns every `changed` into an `added` that the Action's default --fail-on
  // does not gate. `--new-files added` is the explicit, CLI-only opt-in. The
  // commit is the operator's, so the change under review cannot fake absence.
  if (baselineEntryMode(commit, rel, repoDir) === '') {
    if (newFiles === 'added') return NEW_FILE;
    throw new Error(
      `"${rel}" is not in ${ref}, so there is no baseline to diff it against.`
      + ' If this change adds the file, pass --new-files added to report every key as added'
      + ' (policies still run); the default fails closed because a rename looks the same.',
    );
  }
  if (baselineEntryIsSymlink(commit, rel, repoDir)) {
    throw new Error(
      `"${rel}" is a symbolic link in ${ref}, so the baseline there is a path, not a configuration.`
      + ' Point --snapshot-ref at a revision where it is a regular file, or gate the file the link'
      + ' resolves to.',
    );
  }
  // `-C repoDir` matches where the revision was resolved, and the operand is a
  // SHA this process produced rather than any string the attacker wrote.
  // maxBuffer matches the LSP's reader: a megabyte-scale baseline blob is
  // ordinary, and the default 1 MB dies with a raw ENOBUFS.
  const raw = execFileSync(
    'git',
    ['-C', repoDir, 'show', '--end-of-options', `${commit}:${rel}`],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 },
  );
  return parseContent(filePath, raw);
}

function shouldFailFromPolicy(findings, failOn) {
  if (failOn.has('policy') && findings.length > 0) return true;
  if (failOn.has('error') && highestSeverity(findings) === 'error') return true;
  if (failOn.has('warn') && (highestSeverity(findings) === 'warn' || highestSeverity(findings) === 'error')) return true;
  return false;
}

/**
 * Parse a file's inline suppressions and split its findings into active and
 * suppressed. A directive missing its mandatory reason is a hard error: applying
 * it would hide a finding with no justification, and skipping it silently would
 * fail the build confusingly.
 *
 * A directive that resolves to nothing — an array element, or a file type with
 * no comment syntax — is a warning instead of an error. It already fails closed,
 * because the finding it meant to accept still fires and still gates, so failing
 * the build a second time adds nothing; what was missing was any signal at all
 * that the directive did not take effect.
 * @param {string} filepath
 * @param {import('./src/policy.js').PolicyFinding[]} findings
 * @returns {{ active: any[], suppressed: Array<{ finding: any, reason: string }> }}
 */
function resolveSuppressed(filepath, findings) {
  const format = suppressionFormat(filepath);

  let raw;
  try {
    raw = readFileSync(filepath, 'utf8');
  } catch {
    return { active: findings, suppressed: [] };
  }
  const { suppressions, errors, warnings } = parseSuppressions(raw, format);
  const rel = relative(process.cwd(), filepath) || filepath;
  if (errors.length > 0) {
    const detail = errors.map((e) => `  ${rel}:${e.line}: ${e.message}`).join('\n');
    throw new Error(`Inline suppression is missing a required reason:\n${detail}`);
  }
  for (const warning of warnings) renderNote(`${rel}:${warning.line}: ${warning.message}`);
  return applySuppressions(findings, suppressions);
}

function shouldFailFromChanges(events, failOn) {
  if (events.length === 0) return false;
  if (failOn.has('changed') && events.some((e) => e.type === 'changed')) return true;
  if (failOn.has('added') && events.some((e) => e.type === 'added')) return true;
  if (failOn.has('removed') && events.some((e) => e.type === 'removed')) return true;
  return false;
}

function escapeWorkflowCommandData(value) {
  return String(value)
    .replaceAll('%', '%25')
    .replaceAll('\r', '%0D')
    .replaceAll('\n', '%0A');
}

function escapeWorkflowCommandProperty(value) {
  return escapeWorkflowCommandData(value)
    .replaceAll(':', '%3A')
    .replaceAll(',', '%2C');
}

/**
 * Write to stdout and resolve only once the bytes have actually left.
 *
 * `process.exit()` does not flush a pending stdout write, and Node writes to a
 * pipe asynchronously. So `flecto ci --format json | jq`, or any CI harness
 * capturing stdout, silently lost everything past the 64 KB pipe buffer -- and
 * still saw exit 0. A truncated envelope stream that reports success is the
 * worst shape a machine consumer can be handed: it does not look like a
 * failure, it looks like a clean run over fewer files.
 *
 * Redirecting to a file hid this, because Node writes to a file descriptor
 * synchronously. It only appeared through a pipe, which is how every consumer
 * that matters reads it.
 *
 * The callback form fires when that specific chunk drains, and stream writes
 * are ordered, so awaiting the last one means every earlier one is out too.
 *
 * The trailing newline is appended unconditionally, which is exactly what
 * `console.log` did. Adding it only when one is missing would silently drop a
 * byte from any payload that already ends in a newline -- `--format pr-comment`
 * does -- and the point of this change is that the rendered output is identical.
 * @param {string} text
 * @returns {Promise<void>}
 */
function writeStdout(text) {
  return new Promise((resolveWrite) => {
    process.stdout.write(`${text}\n`, () => resolveWrite());
  });
}

/**
 * Collapse the envelopes for files that were scanned and had nothing to report
 * into a single manifest entry.
 *
 * `ci` emits one envelope per *scanned* file rather than per *changed* file, so
 * the output grows with the size of the repository instead of the size of the
 * change -- measured on 250 service configs with one file edited, 113.4 KB of
 * output for 0.2 KB of semantic content. For a human that is invisible, because
 * the renderer already prints only what changed; it is the machine consumers
 * (webhooks, NDJSON sinks, and any agent handed the JSON) that pay for it.
 *
 * Dropping those files outright is not safe. An envelope for a scanned but
 * unchanged file is *evidence Flecto looked*, and a consumer diffing two runs
 * can tell "checked and clean" from "not checked at all" -- silently removing
 * that distinction would weaken a gate someone relies on, in the same way a
 * silently skipped plugin would. So the evidence is kept, in the one place it
 * costs almost nothing: a single `lifecycle` envelope carrying the list of
 * paths, instead of a full envelope with its own pair of UUIDs, timestamp, and
 * absolute path for every file.
 *
 * The path list rides on the result wrapper rather than the envelope, which is
 * closed by schemas/flecto-envelope-2.0.json -- the same arrangement `baseline`
 * already uses. Nothing about schema 2.0 changes, and the default output is
 * untouched, so this is opt-in rather than a reshaping of a documented contract.
 *
 * Each envelope keeps its own `batch_id`: that field is documented as grouping
 * the events from one file change, not one run.
 * @param {any[]} results
 * @returns {any[]}
 */
function collapseUnchangedResults(results) {
  const reported = [];
  /** @type {string[]} */
  const scanned = [];

  for (const result of results) {
    const hasChanges = (result.envelope.changes?.length ?? 0) > 0;
    const hasFindings = (result.envelope.policies?.length ?? 0) > 0;
    if (hasChanges || hasFindings) reported.push(result);
    else scanned.push(result.file);
  }

  if (scanned.length === 0) return reported;
  return [
    ...reported,
    {
      // No `file`: this entry is not about one file. Consumers discriminate on
      // `envelope.event_type === "lifecycle"`, which schema 2.0 already carries.
      scanned,
      envelope: createEnvelope({
        source: 'ci',
        file: '',
        lifecycle: {
          type: 'scanned',
          message:
            `${scanned.length} file${scanned.length === 1 ? '' : 's'} scanned `
            + 'with no changes and no policy findings',
        },
      }),
      policies: [],
    },
  ];
}

/**
 * Render the machine-readable CI output and wait for it to flush.
 *
 * The payload is assembled and written once rather than line by line, so a
 * caller has a single write to await -- see {@link writeStdout} for why that
 * matters. The rendered bytes are unchanged.
 * @param {any[]} results
 * @param {string} format
 * @returns {Promise<void>}
 */
async function printCiOutput(results, format) {
  if (format === 'json') {
    await writeStdout(JSON.stringify(results, null, 2));
    return;
  }
  if (format === 'ndjson') {
    if (results.length === 0) return;
    await writeStdout(results.map((result) => JSON.stringify(result)).join('\n'));
    return;
  }
  if (format === 'sarif') {
    const sarif = buildSarif(results, { cwd: process.cwd(), toolVersion: PKG.version });
    await writeStdout(JSON.stringify(sarif, null, 2));
    return;
  }
  if (format === 'github-annotations') {
    const lines = [];
    for (const result of results) {
      for (const event of result.envelope.changes) {
        const title = `flecto ${event.type}`;
        const detail = event.note ? `${event.path} (${event.note})` : event.path;
        lines.push(`::warning file=${escapeWorkflowCommandProperty(result.file)},title=${escapeWorkflowCommandProperty(title)}::${escapeWorkflowCommandData(detail)}`);
      }
      for (const finding of result.policies) {
        const level = finding.severity === 'error' ? 'error' : 'warning';
        const pack = finding.pack ? ` [${finding.pack}]` : '';
        const title = `flecto policy ${finding.id}${pack}`;
        const detail = `${finding.path}: ${finding.message}`;
        lines.push(`::${level} file=${escapeWorkflowCommandProperty(result.file)},title=${escapeWorkflowCommandProperty(title)}::${escapeWorkflowCommandData(detail)}`);
      }
    }
    if (lines.length === 0) return;
    await writeStdout(lines.join('\n'));
  }
}

/**
 * Deliver the sticky PR comment without ever changing the CI outcome: a
 * delivery problem warns, and the exit code stays with the diff/policy result.
 * @param {string} body
 * @param {boolean} enabled
 * @param {string} [provider] force a delivery adapter instead of detecting one
 */
async function deliverPrCommentSafely(body, enabled, provider) {
  if (!enabled) return;
  try {
    const result = await deliverPrComment(body, { enabled: true, provider });
    if (result.posted) {
      renderNote(`PR comment ${result.action}${result.url ? `: ${result.url}` : ''}`);
      return;
    }
    renderWarn(`Could not post the PR comment: ${result.reason}`);
  } catch (err) {
    renderWarn(`Could not post the PR comment: ${err.message}`);
  }
}

/**
 * `ci --explain` (#143): narration for the run, or null.
 *
 * Called only after the gate is decided, and it cannot change it: every failure
 * here — no provider configured, over budget, network, refusal — is a warning
 * and a null, never a thrown error. Status goes to stderr, so the machine
 * output on stdout is byte-for-byte what it is without the flag.
 * @param {import('./src/explain.js').ExplainInputFile[]} files unmasked; the payload builder masks
 * @param {{ dryRun: boolean, cwd: string }} options
 * @returns {Promise<{ text: string, provider: string, model: string, cached: boolean, truncated: boolean } | null>}
 */
async function narrateForCi(files, { dryRun, cwd }) {
  try {
    const payload = buildExplainPayload(files, { cwd });
    if (payload.files.length === 0) {
      renderNote('flecto explain: nothing to narrate — no changes and no findings.');
      return null;
    }
    const resolved = resolveExplainConfig({}, process.env, { dryRun });
    if (!resolved.ok) {
      renderWarn(`No narration: ${resolved.reason}.`);
      return null;
    }
    if (dryRun) {
      const request = describeRequest(buildExplainRequest(payload, resolved.config), resolved.config);
      renderNote(
        `flecto explain --explain-dry-run: nothing was sent. ~${estimateInputTokens(request.body)} input`
        + ` tokens (estimated), output capped at ${resolved.config.maxTokens}. The request:`,
      );
      process.stderr.write(`${JSON.stringify(request, null, 2)}\n`);
      return null;
    }
    const result = await narrate(payload, resolved.config, { onNote: renderNote });
    if (!result.ok) {
      renderWarn(`No narration: ${result.reason}.`);
      return null;
    }
    return result;
  } catch (err) {
    renderWarn(`No narration: ${err.message}.`);
    return null;
  }
}

program
  .name('flecto')
  .description('Flecto — semantic config watcher for meaningful structured file changes')
  .version(PKG.version);

program
  .command('watch [files...]')
  .description('Watch config files/globs for semantic changes')
  .option('-p, --profile <name>', 'Use profile from .flectorc (else FLECTO_PROFILE)')
  .option('-i, --interval <ms>', 'Polling fallback interval in ms', '100')
  .option('--polling', 'Force polling mode (useful on network drives / some editors)', false)
  .option('-m, --mode <mode>', 'Output mode: compact | verbose', 'compact')
  .option('-c, --command <cmd>', 'Shell command to run on every change')
  .option('-w, --webhook <url>', 'POST change payload to this URL on change')
  .option('--webhook-header <header>', 'Extra webhook header (repeatable), e.g. "Authorization: Bearer TOKEN"', (v, acc) => {
    acc.push(v);
    return acc;
  }, [])
  .option('--webhook-format <service>', `Webhook payload format: ${WEBHOOK_FORMAT_CHOICES.join(' | ')}`)
  .option('--delivery-mode <mode>', 'Alert delivery mode: best-effort | at-least-once', 'best-effort')
  .option('--on-alert-failure <mode>', 'Alert failure behavior: warn | exit | retry', 'warn')
  .option('--webhook-timeout <ms>', 'Webhook timeout in ms', '5000')
  .option('--webhook-retries <n>', 'Webhook retries', '2')
  .option('--ignore <keys>', 'Comma-separated key paths to ignore (e.g. "updated_at,meta.ts")')
  .option('--policies <ids>', 'Comma-separated policy pack ids (default: default)')
  .option('--plugins <paths>', 'Comma-separated local ESM plugin paths')
  .option('--array-id-key <key>', 'Diff arrays by this object identity key')
  .option('--no-array-id', 'Diff arrays by index instead of object identity')
  .option('--array-ignore-order', 'Treat array order as insignificant', false)
  .option('--mask-secrets', 'Mask secret-like values in human output', false)
  .option('--mask-secrets-webhooks', 'Also mask secrets in webhook payloads', false)
  .option('--snapshot', 'Save current state as baseline instead of watching')
  .option('--diff', 'Diff current file against saved baseline and exit')
  .option('--snapshot-store <id>', `Snapshot store: ${SNAPSHOT_STORE_IDS.join(' | ')} (shared is repo-relative and meant to be committed)`)
  .option('--snapshot-dir <path>', 'Directory holding the snapshot store (default: .flecto-snapshots local, .flecto/snapshots shared)')
  .option('--snapshot-mask <mode>', `How the store records secret-like values: ${SNAPSHOT_MASK_MODES.join(' | ')} (default: hash for shared, none for local)`)
  .option('--snapshot-retention <n>', 'Snapshots kept per file, 0 keeps every one (default: 20 for shared, unlimited for local)')
  .option('--allow-empty', 'Allow --snapshot to succeed when nothing was written', false)
  .action(async (files, opts, command) => {
    try {
      const { config } = loadRcConfig(process.cwd());
      const profile = resolveProfileName(opts.profile);
      const cliOverrides = stripUnsetCliOverrides(opts, command);
      const effective = resolveEffectiveOptions(config, profile, cliOverrides);
      assertAlertActionsFromCli(effective, cliOverrides);
      const { policies, plugins, severityRemap } = resolvePolicyOptions(effective, { pluginsFromCli: cliOverrides.plugins !== undefined });
      const targets = (await resolveTargetFiles(files, config)).map((f) => resolve(f));
      if (targets.length === 0) {
        throw new Error('No files matched. Provide files or configure .flectorc files/include.');
      }

      const ignorePaths = parseCsv(effective.ignore);
      const webhookHeaders = parseHeaders(effective.webhookHeader);
      const interval = parseInt(String(effective.interval ?? '100'), 10);
      validateInterval(interval);
      const mode = String(effective.mode ?? 'compact');
      validateMode(mode);
      const maskSecrets = Boolean(effective.maskSecrets);
      const maskSecretsWebhooks = Boolean(effective.maskSecretsWebhooks);
      const webhookFormat = resolveWebhookFormat(effective.webhookFormat, effective.webhook);
      const dOpts = diffOptionsFromEffective(effective, ignorePaths);
      const snapshotStore = snapshotStoreFromEffective(effective);

      if (effective.snapshot) {
        mkdirSync(snapshotStore.root, { recursive: true });
        // Snapshots carry config values, so a store directory that is itself a
        // link out of the project would write them somewhere the repository does
        // not control. Same rule as a target, checked after mkdir so an existing
        // link is seen rather than a path that does not exist yet.
        assertTargetContained(snapshotStore.root, process.cwd());
        let written = 0;
        let pruned = 0;
        const warnings = new Set();
        for (const filepath of targets) {
          if (!existsSync(filepath)) {
            renderWarn(`Skipping missing file: ${filepath}`);
            continue;
          }
          if (!isSupported(filepath)) {
            renderWarn(`Skipping unsupported file: ${filepath}`);
            continue;
          }
          const state = parseFile(filepath);
          // Only a multi-document file records `documents`, so an ordinary
          // snapshot is byte-for-byte what it was before this field existed.
          const result = snapshotStore.write(filepath, {
            state,
            documents: documentKeysOf(state) ?? [],
          });
          if (result.warning) warnings.add(result.warning);
          pruned += result.pruned;
          console.log(chalk.green(`✓ Snapshot saved: ${result.path}`));
          written += 1;
        }
        for (const warning of warnings) renderWarn(warning);
        if (pruned > 0) {
          renderNote(
            `Pruned ${pruned} snapshot${pruned === 1 ? '' : 's'} beyond the`
            + ` ${snapshotStore.retention}-entry retention of the ${snapshotStore.id} store.`,
          );
        }
        if (written > 0 && snapshotStore.id === 'shared') {
          renderNote(
            `Shared store: commit ${snapshotStore.label} so every runner reads the same history.`
            + (snapshotStore.maskMode === 'none'
              ? ' Masking is off, so these files carry config values verbatim into git history.'
              : ' Secret-like values are stored as digests, not plaintext.'),
          );
        }
        if (written === 0 && !effective.allowEmpty) {
          throw new Error(
            'No snapshots written — all targets were missing or unsupported.' +
              ' Pass --allow-empty to allow an empty snapshot run.',
          );
        }
        return;
      }

      if (effective.diff) {
        let hasChanges = false;
        let compared = 0;
        let missing = 0;
        for (const filepath of targets) {
          const record = snapshotStore.readLatest(filepath);
          if (!record) {
            renderWarn(`No snapshot found for "${filepath}" in ${snapshotStore.label}`);
            missing += 1;
            continue;
          }
          const before = record.state;
          const after = alignStateWithStore(parseFile(filepath), snapshotStore);
          const events = diffTrees(before, after, dOpts);
          renderDiff(filepath, events, { maskSecrets });
          compared += 1;
          if (events.length > 0) hasChanges = true;
        }
        // Exiting 0 having compared nothing is the worst answer available: the
        // caller reads it as "no drift" when the truth is "no baseline to drift
        // from" (#141). Snapshot history lives in the working directory, so this
        // is the normal state of a fresh CI runner.
        if (compared === 0) {
          throw new Error(
            `No snapshot found for any target in ${snapshotStore.label}, so nothing was compared.`
              + ' Run "flecto watch <file> --snapshot" first — no history is not no drift.',
          );
        }
        if (missing > 0) {
          renderNote(
            `${missing} of ${targets.length} targets had no snapshot and were not compared.`,
          );
        }
        process.exit(hasChanges ? 1 : 0);
      }

      const watchers = [];
      let closing = false;
      const closeAll = async (exitCode) => {
        if (closing) return;
        closing = true;
        await Promise.all(watchers.map((w) => w.close()));
        if (exitCode === 0) {
          console.log(chalk.dim('\nflecto stopped.'));
        }
        process.exit(exitCode);
      };
      const alertOptions = {
        command: effective.command,
        webhook: effective.webhook,
        webhookHeaders,
        webhookTimeoutMs: parseInt(String(effective.webhookTimeout ?? '5000'), 10),
        webhookRetries: parseInt(String(effective.webhookRetries ?? '2'), 10),
        webhookFormat,
        deliveryMode: effective.deliveryMode,
        onAlertFailure: effective.onAlertFailure,
      };
      const deliverAlert = async (envelope) => {
        const result = await fireAlerts(alertOptions, envelope);
        if (!result.ok && effective.onAlertFailure === 'exit') {
          await closeAll(1);
        }
      };

      for (const filepath of targets) {
        if (!existsSync(filepath)) {
          renderWarn(`Skipping missing file: ${filepath}`);
          continue;
        }
        if (!isSupported(filepath)) {
          renderWarn(`Skipping unsupported file: ${filepath}`);
          continue;
        }

        renderInfo(`flecto watching ${chalk.cyan(filepath)}`);
        const watcher = startWatcher(
          filepath,
          { interval, mode, ignorePaths, polling: Boolean(effective.polling), ...dOpts },
          async (event) => {
            if (event.kind === 'changes') {
              renderChanges(event.filepath, event.events, mode, { maskSecrets });
              let policyFindings = [];
              try {
                policyFindings = await evaluatePolicies(event.events, {
                  cwd: process.cwd(),
                  file: event.filepath,
                  profile: profile ?? null,
                  source: 'watch',
                  policies,
                  plugins,
                  severityRemap,
                });
              } catch (err) {
                renderError(`policy evaluation failed: ${err.message}`);
                process.exit(1);
              }
              renderPolicyFindings(maybeMaskFindings(policyFindings, event.events, maskSecrets));
              if (effective.command || effective.webhook) {
                const outboundChanges = maybeMaskChanges(event.events, maskSecretsWebhooks);
                const envelope = createEnvelope({
                  source: 'watch',
                  file: event.filepath,
                  changes: outboundChanges,
                  policies: maybeMaskFindings(
                    policyFindings,
                    event.events,
                    maskSecretsWebhooks,
                  ),
                });
                await deliverAlert(envelope);
              }
            } else {
              renderInfo(`[lifecycle] ${event.filepath}: ${event.lifecycle.type} - ${event.lifecycle.message}`);
              if (effective.command || effective.webhook) {
                const envelope = createEnvelope({
                  source: 'watch',
                  file: event.filepath,
                  lifecycle: event.lifecycle,
                });
                await deliverAlert(envelope);
              }
            }
          }
        );
        watchers.push(watcher);
      }

      if (watchers.length === 0) {
        throw new Error('No valid files to watch.');
      }
      renderInfo('Press Ctrl+C to stop.\n');

      process.on('SIGINT', () => void closeAll(0));
      process.on('SIGTERM', () => void closeAll(0));
    } catch (err) {
      renderError(err.message);
      process.exit(1);
    }
  });

program
  .command('history [files...]')
  .description('Summarize drift across saved snapshots')
  .option('-l, --limit <n>', 'Number of recent snapshots to show', '10')
  .option('--snapshot-store <id>', `Snapshot store to read: ${SNAPSHOT_STORE_IDS.join(' | ')}`)
  .option('--snapshot-dir <path>', 'Directory holding the snapshot store (default: .flecto-snapshots local, .flecto/snapshots shared)')
  .option('-p, --profile <name>', 'Use profile from .flectorc (else FLECTO_PROFILE)')
  .option('--ignore <keys>', 'Comma-separated key paths to ignore (e.g. "updated_at,meta.ts")')
  .option('--array-id-key <key>', 'Diff arrays by this object identity key (opt-in)')
  .option('--array-ignore-order', 'Treat array order as insignificant', false)
  .action(async (files, opts, command) => {
    try {
      const limit = Number.parseInt(String(opts.limit), 10);
      if (!Number.isInteger(limit) || limit < 1) {
        throw new Error('--limit must be a positive integer');
      }

      const { config } = loadRcConfig(process.cwd());
      const profile = resolveProfileName(opts.profile);
      const cliOverrides = stripUnsetCliOverrides(opts, command);
      const effective = resolveEffectiveOptions(config, profile, cliOverrides);
      const ignorePaths = parseCsv(effective.ignore);
      const dOpts = diffOptionsFromEffective(effective, ignorePaths);

      const snapshotStore = snapshotStoreFromEffective(effective);
      const allSnapshots = snapshotStore.readHistory();
      let snapshots = allSnapshots;
      if (files.length > 0) {
        const targets = new Set((await resolveTargetFiles(files, config)).map((file) => resolve(file)));
        snapshots = snapshots.filter((snapshot) => targets.has(resolve(snapshot.file)));
      }

      const summaries = summarizeSnapshotHistory(snapshots, limit, dOpts);
      if (summaries.length === 0) {
        if (files.length > 0 && allSnapshots.length > 0) {
          throw new Error(
            `No snapshots in ${snapshotStore.label} matched the given files.`
            + ' Omit files to view all saved snapshot history.',
          );
        }
        throw new Error(
          `No snapshots found in ${snapshotStore.label}.`
          + ` Run "flecto watch <file> --snapshot${snapshotStore.id === 'shared' ? ' --snapshot-store shared' : ''}" first`
          + ' — no history is not no drift.',
        );
      }

      console.log(
        `Snapshot history from ${snapshotStore.label} (${summaries.length} snapshots, ${snapshotStore.id} store)`,
      );
      let baselines = 0;
      for (const snapshot of summaries) {
        const file = relative(process.cwd(), snapshot.file) || snapshot.file;
        // A snapshot with nothing before it was never compared, so printing
        // "0 changes" for it states a result that was never computed (#141).
        if (!snapshot.previousCreatedAt) baselines += 1;
        const changes = snapshot.previousCreatedAt
          ? `${snapshot.changeCount} change${snapshot.changeCount === 1 ? '' : 's'}`
          : 'baseline (no earlier snapshot to compare against)';
        console.log(`${snapshot.createdAt}  ${file} — ${changes}`);
      }
      if (baselines === summaries.length) {
        renderNote(
          'Nothing was compared: every snapshot shown is the first of its file.'
            + ' That is no history, not no drift.',
        );
      } else if (baselines > 0) {
        renderNote(
          `${baselines} of ${summaries.length} snapshots shown are the first of their file`
            + ' and were not compared against anything.',
        );
      }
    } catch (err) {
      renderError(err.message);
      process.exit(1);
    }
  });

program
  .command('report [files...]')
  .description('Render saved snapshot history as a self-contained HTML report')
  .option('-o, --output <path>', 'Write the report to this path', 'flecto-report.html')
  .option('--snapshot-store <id>', `Snapshot store to read: ${SNAPSHOT_STORE_IDS.join(' | ')}`)
  .option('--snapshot-dir <path>', 'Directory holding the snapshot store (default: .flecto-snapshots local, .flecto/snapshots shared)')
  .option('-l, --limit <n>', 'Number of recent snapshots to include', '10')
  .option('-p, --profile <name>', 'Use profile from .flectorc (else FLECTO_PROFILE)')
  .option('--ignore <keys>', 'Comma-separated key paths to ignore (e.g. "updated_at,meta.ts")')
  .option('--policies <ids>', 'Comma-separated policy pack ids (default: default)')
  .option('--plugins <paths>', 'Comma-separated local ESM plugin paths')
  .option('--array-id-key <key>', 'Diff arrays by this object identity key')
  .option('--no-array-id', 'Diff arrays by index instead of object identity')
  .option('--array-ignore-order', 'Treat array order as insignificant', false)
  .option('--mask-secrets', 'Mask secret-like values in the report', false)
  .action(async (files, opts, command) => {
    try {
      const { config } = loadRcConfig(process.cwd());
      const profile = resolveProfileName(opts.profile);
      const cliOverrides = stripUnsetCliOverrides(opts, command);
      const effective = resolveEffectiveOptions(config, profile, cliOverrides);
      const { policies: packIds, plugins, severityRemap } = resolvePolicyOptions(effective, { pluginsFromCli: cliOverrides.plugins !== undefined });

      const limit = Number.parseInt(String(effective.limit ?? '10'), 10);
      if (!Number.isInteger(limit) || limit < 1) {
        throw new Error('--limit must be a positive integer');
      }
      const ignorePaths = parseCsv(effective.ignore);
      const dOpts = diffOptionsFromEffective(effective, ignorePaths);
      const maskSecrets = Boolean(effective.maskSecrets);
      const outputPath = resolve(String(effective.output ?? 'flecto-report.html'));
      assertWriteDestinationContained(outputPath, {
        option: '--output',
        fromCli: cliOverrides.output !== undefined,
      });

      // Same snapshot source, filtering, and errors as `flecto history` — this
      // command only changes how that history is rendered.
      const snapshotStore = snapshotStoreFromEffective(effective);
      const allSnapshots = snapshotStore.readHistory();
      let snapshots = allSnapshots;
      if (files.length > 0) {
        const targets = new Set((await resolveTargetFiles(files, config)).map((file) => resolve(file)));
        snapshots = snapshots.filter((snapshot) => targets.has(resolve(snapshot.file)));
      }

      const summaries = summarizeSnapshotHistory(snapshots, limit, dOpts);
      if (summaries.length === 0) {
        if (files.length > 0 && allSnapshots.length > 0) {
          throw new Error(
            `No snapshots in ${snapshotStore.label} matched the given files.`
            + ' Omit files to report on all saved snapshot history.',
          );
        }
        throw new Error(
          `No snapshots found in ${snapshotStore.label}.`
          + ` Run "flecto watch <file> --snapshot${snapshotStore.id === 'shared' ? ' --snapshot-store shared' : ''}" first`
          + ' — no history is not no drift.',
        );
      }

      const reportSnapshots = [];
      for (const summary of summaries) {
        // Policies run on the unmasked events: masking first would hide the
        // very values the secret rules match on. Redaction happens after, on
        // everything that reaches the page.
        const findings = await evaluatePolicies(summary.changes, {
          cwd: process.cwd(),
          file: summary.file,
          profile: profile ?? null,
          source: 'diff',
          policies: packIds,
          plugins,
          severityRemap,
        });
        reportSnapshots.push({
          file: summary.file,
          createdAt: summary.createdAt,
          previousCreatedAt: summary.previousCreatedAt,
          changeCount: summary.changeCount,
          changes: maybeMaskChanges(summary.changes, maskSecrets),
          policies: maybeMaskFindings(findings, summary.changes, maskSecrets),
        });
      }

      const html = renderReportHtml({
        snapshots: reportSnapshots,
        generatedAt: new Date().toISOString(),
        cwd: process.cwd(),
        version: PKG.version,
        limit,
        maskSecrets,
        store: snapshotStore.label,
      });
      mkdirSync(dirname(outputPath), { recursive: true });
      writeFileSync(outputPath, html, 'utf8');
      console.log(chalk.green(
        `✓ Report written: ${outputPath} (${summaries.length} snapshot${summaries.length === 1 ? '' : 's'})`,
      ));
    } catch (err) {
      renderError(err.message);
      process.exit(1);
    }
  });

program
  .command('ci [files...]')
  .description('Run semantic diff in CI mode')
  .option('-p, --profile <name>', 'Use profile from .flectorc (else FLECTO_PROFILE)')
  .option('--snapshot-ref <ref>', 'Baseline git revision (a snapshot path also works if it is path-shaped)')
  .option('--snapshot-file <path>', 'Baseline snapshot file, never consulted as a git revision')
  .option('--new-files <mode>', 'A file not in the --snapshot-ref commit: fail (default) | added (every key reported as added)')
  .option('--snapshot-store <id>', `Snapshot store to read: ${SNAPSHOT_STORE_IDS.join(' | ')}`)
  .option('--snapshot-dir <path>', 'Directory holding the snapshot store (default: .flecto-snapshots local, .flecto/snapshots shared)')
  .option('--format <type>', 'Output format: json | ndjson | sarif | github-annotations | pr-comment', 'json')
  .option('--pr-comment-post', 'With --format pr-comment, upsert the comment on the PR (needs a token + merge request context)', false)
  .option('--pr-provider <name>', `Force the comment delivery target: ${PR_PROVIDER_IDS.join(' | ')} (default: detect from CI)`)
  .option('--fail-on <rules>', 'Comma-separated fail rules: changed,added,removed,policy,error,warn', 'changed,policy,error')
  .option('--baseline <file>', 'Gate only on findings not already recorded in this baseline file')
  .option('--update-baseline', 'Rewrite the --baseline file from the current findings (explicit, never automatic)', false)
  .option('--ignore <keys>', 'Comma-separated key paths to ignore')
  .option('--policies <ids>', 'Comma-separated policy pack ids')
  .option('--plugins <paths>', 'Comma-separated local ESM plugin paths')
  .option('--array-id-key <key>', 'Diff arrays by this object identity key')
  .option('--no-array-id', 'Diff arrays by index instead of object identity')
  .option('--array-ignore-order', 'Treat array order as insignificant', false)
  .option('--mask-secrets', 'Mask secret-like values in CI output', false)
  .option('--show-suppressed', 'List inline-suppressed findings instead of only counting them', false)
  .option('--changed-only', 'With --format json|ndjson, replace envelopes for unchanged files with one scanned manifest', false)
  .option('--allow-empty', 'Allow CI to succeed when no files were diffed', false)
  .option('--explain', 'Add model-generated narration of the masked diff (advisory; provider set by FLECTO_EXPLAIN_* env)', false)
  .option('--explain-dry-run', 'Print the narration request that --explain would send, and send nothing', false)
  .action(async (files, opts, command) => {
    try {
      const { config } = loadRcConfig(process.cwd());
      const profile = resolveProfileName(opts.profile);
      const cliOverrides = stripUnsetCliOverrides(opts, command);
      const effective = resolveEffectiveOptions(config, profile, cliOverrides);
      assertExplainNotFromRc(effective, cliOverrides);
      assertSnapshotRefFromCli(effective, cliOverrides);
      const explainDryRun = Boolean(cliOverrides.explainDryRun);
      const explainRequested = Boolean(cliOverrides.explain) || explainDryRun;
      const { policies: packIds, plugins, severityRemap } = resolvePolicyOptions(effective, { pluginsFromCli: cliOverrides.plugins !== undefined });
      const targets = (await resolveTargetFiles(files, config)).map((f) => resolve(f));
      if (targets.length === 0) {
        throw new Error('No files matched. Provide files or configure .flectorc files/include.');
      }

      const ignorePaths = parseCsv(effective.ignore);
      const failOn = parseFailOn(effective.failOn ?? 'changed,policy,error');
      const newFiles = String(effective.newFiles ?? 'fail');
      if (newFiles !== 'fail' && newFiles !== 'added') {
        throw new Error(`--new-files must be fail or added (got ${newFiles})`);
      }
      const format = String(effective.format ?? 'json');
      if (format === 'human') {
        throw new Error(
          '--format human is not available for `ci`, whose output is meant to be consumed by a machine. Use pr-comment to read it yourself, or json to parse it. (human is the default for `plan` and `compare`.)',
        );
      }
      // Listed once: the check and the message drift apart otherwise, and the
      // message is the only place a user finds out what is allowed. The wording
      // is unchanged -- this is a dedup, not a rewording.
      const CI_FORMATS = ['json', 'ndjson', 'sarif', 'github-annotations', 'pr-comment'];
      if (!CI_FORMATS.includes(format)) {
        const listed = `${CI_FORMATS.slice(0, -1).join(', ')}, or ${CI_FORMATS.at(-1)}`;
        throw new Error(`--format must be ${listed}`);
      }
      const prCommentPost = Boolean(effective.prCommentPost);
      if (effective.prProvider && !PR_PROVIDER_IDS.includes(String(effective.prProvider))) {
        throw new Error(`--pr-provider must be one of: ${PR_PROVIDER_IDS.join(', ')}`);
      }
      if (prCommentPost && format !== 'pr-comment') {
        renderWarn('Ignoring --pr-comment-post: it only applies to --format pr-comment.');
      }
      const maskSecrets = Boolean(effective.maskSecrets);
      const showSuppressed = Boolean(effective.showSuppressed);
      const changedOnly = Boolean(effective.changedOnly);
      // github-annotations and pr-comment already render only what changed, so
      // there is nothing for the flag to collapse there. Say so rather than
      // accepting it and quietly doing nothing.
      if (changedOnly && format !== 'json' && format !== 'ndjson') {
        renderWarn(`Ignoring --changed-only: it only applies to --format json or ndjson (got ${format}).`);
      }
      const dOpts = diffOptionsFromEffective(effective, ignorePaths);

      const snapshotStore = snapshotStoreFromEffective(effective);

      const cwd = process.cwd();
      const baselinePath = effective.baseline ? resolve(cwd, String(effective.baseline)) : null;
      if (baselinePath) {
        assertWriteDestinationContained(baselinePath, {
          option: '--baseline',
          fromCli: cliOverrides.baseline !== undefined,
          cwd,
        });
      }
      // `--update-baseline` accepts every finding this run produced, so honoring
      // it from `.flectorc` would let a pull request turn its own failing gate
      // green — including one whose `--fail-on` was set explicitly on the command
      // line. It is an action, not a setting: the CLI is the only place it can
      // come from, and a declaration in the rc file is refused rather than
      // ignored, so a repository that meant it finds out.
      if (effective.updateBaseline && cliOverrides.updateBaseline === undefined) {
        throw new Error(
          'updateBaseline is declared in .flectorc, and it is refused there: it accepts every'
          + ' current finding, which would turn a failing gate green from a file a pull request'
          + ' can edit. Pass --update-baseline on the command line when you mean to record a'
          + ' baseline.',
        );
      }
      const updateBaseline = Boolean(effective.updateBaseline);
      if (updateBaseline && !baselinePath) {
        throw new Error('--update-baseline requires --baseline <file> naming the file to write.');
      }

      /** @type {Array<{ filepath: string, relFile: string, events: any[], outboundChanges: any[], outboundFindings: any[], changesFail: boolean }>} */
      const perFile = [];
      /** @type {Array<{ file: string, finding: any, reason: string }>} */
      const allSuppressed = [];
      let diffed = 0;

      for (const filepath of targets) {
        if (!existsSync(filepath)) {
          renderWarn(`Skipping missing file: ${filepath}`);
          continue;
        }
        if (!isSupported(filepath)) {
          renderWarn(`Skipping unsupported file: ${filepath}`);
          continue;
        }
        // A `--snapshot-ref` baseline is read straight from git, so it is never
        // masked; only a store-provided baseline needs the live side aligned.
        const after = (effective.snapshotRef || effective.snapshotFile)
          ? parseFile(filepath)
          : alignStateWithStore(parseFile(filepath), snapshotStore);
        let before;
        try {
          before = readSnapshotStateFromRef(
            filepath, effective.snapshotRef, snapshotStore, effective.snapshotFile, { newFiles },
          );
        } catch (err) {
          throw new Error(
            `Failed to resolve snapshot baseline for "${filepath}"` +
            `${effective.snapshotRef ? ` (ref: ${effective.snapshotRef})` : ''}: ${err.message}`
          );
        }
        let isNew = false;
        if (before === NEW_FILE) {
          renderWarn(
            `${relative(cwd, filepath).replaceAll('\\', '/')} is not in ${effective.snapshotRef}: reporting it as a new file,`
            + ' every key added (--new-files added).',
          );
          before = emptyBaselineLike(after);
          isNew = true;
        } else if (isEmptyDocument(before) && !isEmptyDocument(after)) {
          // The baseline exists and holds nothing, so the diff below is all
          // "added". Say so: a run that compared against nothing otherwise
          // reads the same as a run where nothing changed (#219). A warning
          // only; the exit code is decided as before.
          const where = effective.snapshotFile !== undefined
            ? `in ${effective.snapshotFile}`
            : effective.snapshotRef ? `at ${effective.snapshotRef}` : 'in the snapshot store';
          renderWarn(
            `Baseline for "${relative(cwd, filepath).replaceAll('\\', '/')}" ${where} is an empty document, so every key`
            + ' reads as "added". Add "added" to --fail-on if this run should gate on them.',
          );
        }
        const events = diffTrees(before, after, dOpts);
        const rawFindings = await evaluatePolicies(events, {
          cwd,
          file: filepath,
          profile: profile ?? null,
          source: 'ci',
          policies: packIds,
          plugins,
          severityRemap,
        });

        // Inline suppressions run first: a deliberately-accepted finding is
        // removed before the baseline, the gate, and the output ever see it, so
        // it is never also counted by a baseline. A directive missing its
        // mandatory reason is refused loudly rather than applied.
        const { active: policyFindings, suppressed } = resolveSuppressed(filepath, rawFindings);
        for (const item of suppressed) {
          allSuppressed.push({ file: filepath, finding: item.finding, reason: item.reason });
        }

        perFile.push({
          filepath,
          relFile: baselineRelativePath(filepath, cwd),
          events,
          outboundChanges: maybeMaskChanges(events, maskSecrets),
          outboundFindings: maybeMaskFindings(policyFindings, events, maskSecrets),
          changesFail: shouldFailFromChanges(events, failOn),
          isNew,
        });
        diffed += 1;
      }

      if (diffed === 0 && !effective.allowEmpty) {
        throw new Error(
          'No files were diffed — all targets were missing or unsupported.' +
            ' Pass --allow-empty to allow an empty CI run.',
        );
      }

      // Suppressed findings are still surfaced — a count by default, the full
      // list with --show-suppressed — so a gate you cannot see the shape of does
      // not quietly grow. All of this goes to stderr, leaving machine output clean.
      if (allSuppressed.length > 0) {
        renderNote(
          `${allSuppressed.length} finding${allSuppressed.length === 1 ? '' : 's'} suppressed inline`
          + `${showSuppressed ? ':' : ' (use --show-suppressed to list them).'}`,
        );
        if (showSuppressed) {
          for (const { file, finding, reason } of allSuppressed) {
            const rel = relative(cwd, file) || file;
            renderNote(`  ${rel} ${finding.path}: ${finding.id} — ${reason}`);
          }
        }
      }

      // Every finding this run produced, paired with its repo-relative file, so
      // the baseline can be matched, updated, and stale-checked on stable keys.
      const located = perFile.flatMap((f) =>
        f.outboundFindings.map((finding) => ({ file: f.relFile, finding })));

      // Without a baseline, every finding is active — behavior is unchanged.
      let activeByFile = new Map(perFile.map((f) => [f.relFile, f.outboundFindings]));
      let baselineSummary = null;
      if (baselinePath) {
        const { entries: recorded } = loadBaseline(baselinePath);

        if (updateBaseline) {
          // Recording the current state accepts all of it: the file is rewritten
          // from every finding, and nothing is "new" relative to what was just
          // written, so the gate passes on the policy axis.
          writeBaselineFile(baselinePath, buildBaselineFile(located, recorded));
          renderNote(
            `Baseline updated: ${baselineRelativePath(baselinePath, cwd)} `
            + `(${located.length} finding${located.length === 1 ? '' : 's'} recorded)`,
          );
          activeByFile = new Map();
          baselineSummary = { active: 0, accepted: located.length, stale: [] };
        } else {
          const { active, accepted, stale } = applyBaseline(located, recorded);
          const activeMap = new Map();
          for (const { file, finding } of active) {
            if (!activeMap.has(file)) activeMap.set(file, []);
            activeMap.get(file).push(finding);
          }
          activeByFile = activeMap;
          baselineSummary = { active: active.length, accepted: accepted.length, stale };
        }
      }

      // Results reflect the *active* findings: with a baseline in effect, an
      // accepted finding is suppressed from output as well as from the gate, so a
      // green run is not buried under hundreds of already-accepted findings.
      const results = perFile.map((f) => {
        const active = activeByFile.get(f.relFile) ?? [];
        return {
          file: f.filepath,
          envelope: createEnvelope({
            source: 'ci',
            file: f.filepath,
            changes: f.outboundChanges,
            policies: active,
          }),
          policies: active,
          ...(f.isNew ? { isNew: true } : {}),
        };
      });

      // With --update-baseline everything is now accepted, so there are no active
      // findings to gate on; the policy gate simply passes. Change-based triggers
      // are about the diff, not the findings, so they still apply.
      const activeFindings = results.flatMap((r) => r.policies);
      const shouldFail = perFile.some((f) => f.changesFail)
        || shouldFailFromPolicy(activeFindings, failOn);

      if (baselineSummary) {
        const parts = [`${baselineSummary.active} new`, `${baselineSummary.accepted} baselined`];
        if (baselineSummary.stale.length > 0) parts.push(`${baselineSummary.stale.length} stale`);
        renderNote(`Baseline: ${parts.join(', ')}.`);
        if (baselineSummary.stale.length > 0 && !updateBaseline) {
          renderWarn(
            `${baselineSummary.stale.length} baseline `
            + `${baselineSummary.stale.length === 1 ? 'entry no longer occurs' : 'entries no longer occur'}; `
            + 're-run with --update-baseline to prune.',
          );
        }
      }

      // Asked for only once `shouldFail` is settled, and handed nothing that
      // could change it. Narration covers the findings the gate sees — active
      // ones, after baseline and suppressions.
      const narration = explainRequested
        ? await narrateForCi(
          perFile.map((f) => ({ file: f.filepath, changes: f.events, findings: activeByFile.get(f.relFile) ?? [] })),
          { dryRun: explainDryRun, cwd },
        )
        : null;

      if (format === 'pr-comment') {
        const body = renderPrComment(results, { cwd, failed: shouldFail, narration });
        await writeStdout(body);
        await deliverPrCommentSafely(body, prCommentPost, effective.prProvider);
      } else {
        const collapsible = changedOnly && (format === 'json' || format === 'ndjson');
        await printCiOutput(collapsible ? collapseUnchangedResults(results) : results, format);
        if (narration) process.stderr.write(`\n${formatNarration(narration)}\n`);
      }
      process.exit(shouldFail ? 1 : 0);
    } catch (err) {
      renderError(err.message);
      process.exit(1);
    }
  });

program
  .command('explain [files...]')
  .description('Narrate the masked semantic diff with a model you configure — advisory, opt-in, bring your own key (#143)')
  .option('-p, --profile <name>', 'Use profile from .flectorc (else FLECTO_PROFILE)')
  .option('--snapshot-ref <ref>', 'Baseline git revision (a snapshot path also works if it is path-shaped)')
  .option('--snapshot-file <path>', 'Baseline snapshot file, never consulted as a git revision')
  .option('--snapshot-store <id>', `Snapshot store to read: ${SNAPSHOT_STORE_IDS.join(' | ')}`)
  .option('--snapshot-dir <path>', 'Directory holding the snapshot store (default: .flecto-snapshots local, .flecto/snapshots shared)')
  .option('--provider <id>', `Model provider: ${EXPLAIN_PROVIDERS.join(' | ')} (else FLECTO_EXPLAIN_PROVIDER)`)
  .option('--model <name>', 'Model id (else FLECTO_EXPLAIN_MODEL; anthropic defaults to claude-opus-5)')
  .option('--max-tokens <n>', 'Output token cap (else FLECTO_EXPLAIN_MAX_TOKENS; default 16000)')
  .option('--format <type>', 'Output format: human | json', 'human')
  .option('--dry-run', 'Print the exact request that would be sent, and send nothing', false)
  .option('--no-cache', 'Neither read nor write the narration cache')
  .option('--ignore <keys>', 'Comma-separated key paths to ignore')
  .option('--policies <ids>', 'Comma-separated policy pack ids')
  .option('--plugins <paths>', 'Comma-separated local ESM plugin paths')
  .option('--array-id-key <key>', 'Diff arrays by this object identity key')
  .option('--no-array-id', 'Diff arrays by index instead of object identity')
  .option('--array-ignore-order', 'Treat array order as insignificant', false)
  .action(async (files, opts, command) => {
    try {
      const { config } = loadRcConfig(process.cwd());
      const profile = resolveProfileName(opts.profile);
      const cliOverrides = stripUnsetCliOverrides(opts, command);
      const effective = resolveEffectiveOptions(config, profile, cliOverrides);
      assertExplainNotFromRc(effective, cliOverrides);
      assertSnapshotRefFromCli(effective, cliOverrides);
      // Everything that shapes the request is read from the command line, never
      // from the merged options: `.flectorc` can name a `format` or `model` for
      // other commands, and none of it may steer where the diff goes.
      const format = String(cliOverrides.format ?? 'human');
      if (!['human', 'json'].includes(format)) {
        throw new Error('--format must be human or json');
      }
      const dryRun = Boolean(cliOverrides.dryRun);
      const snapshotRef = cliOverrides.snapshotRef;
      const snapshotFile = cliOverrides.snapshotFile;
      const { policies: packIds, plugins, severityRemap } = resolvePolicyOptions(effective, { pluginsFromCli: cliOverrides.plugins !== undefined });
      const targets = (await resolveTargetFiles(files, config)).map((f) => resolve(f));
      if (targets.length === 0) {
        throw new Error('No files matched. Provide files or configure .flectorc files/include.');
      }
      const dOpts = diffOptionsFromEffective(effective, parseCsv(effective.ignore));
      const snapshotStore = snapshotStoreFromEffective(effective);
      const cwd = process.cwd();

      /** @type {import('./src/explain.js').ExplainInputFile[]} */
      const diffed = [];
      for (const filepath of targets) {
        if (!existsSync(filepath)) {
          renderWarn(`Skipping missing file: ${filepath}`);
          continue;
        }
        if (!isSupported(filepath)) {
          renderWarn(`Skipping unsupported file: ${filepath}`);
          continue;
        }
        const after = (snapshotRef || snapshotFile)
          ? parseFile(filepath)
          : alignStateWithStore(parseFile(filepath), snapshotStore);
        let before;
        try {
          before = readSnapshotStateFromRef(filepath, snapshotRef, snapshotStore, snapshotFile);
        } catch (err) {
          throw new Error(
            `Failed to resolve snapshot baseline for "${filepath}"`
            + `${snapshotRef ? ` (ref: ${snapshotRef})` : ''}: ${err.message}`,
          );
        }
        const events = diffTrees(before, after, dOpts);
        const rawFindings = await evaluatePolicies(events, {
          cwd,
          file: filepath,
          profile: profile ?? null,
          source: 'diff',
          policies: packIds,
          plugins,
          severityRemap,
        });
        const { active } = resolveSuppressed(filepath, rawFindings);
        diffed.push({ file: filepath, changes: events, findings: active });
      }
      if (diffed.length === 0) {
        throw new Error('No files were diffed — all targets were missing or unsupported.');
      }

      // The operator sees what is narrated, masked the way it is sent.
      if (format === 'human') {
        for (const { file, changes, findings } of diffed) {
          renderDiff(file, changes, { maskSecrets: true, baseline: snapshotRef ?? 'snapshot' });
          renderPolicyFindings(maskFindings(findings, changes));
        }
      }

      const payload = buildExplainPayload(diffed, { cwd });
      if (payload.files.length === 0) {
        if (format === 'json') {
          await writeStdout(JSON.stringify({ advisory: true, narration: null, reason: 'no changes and no findings', payload }, null, 2));
        } else {
          renderInfo('Nothing to narrate: no semantic changes and no policy findings.');
        }
        process.exit(0);
      }

      const resolved = resolveExplainConfig(
        {
          provider: cliOverrides.provider,
          model: cliOverrides.model,
          maxTokens: cliOverrides.maxTokens,
          cache: cliOverrides.cache,
        },
        process.env,
        { dryRun },
      );
      if (!resolved.ok) throw new Error(`Cannot narrate: ${resolved.reason}.`);

      if (dryRun) {
        const request = describeRequest(buildExplainRequest(payload, resolved.config), resolved.config);
        renderNote(
          `flecto explain --dry-run: nothing was sent. ~${estimateInputTokens(request.body)} input tokens`
          + ` (estimated), output capped at ${resolved.config.maxTokens}.`,
        );
        await writeStdout(JSON.stringify(request, null, 2));
        process.exit(0);
      }

      const result = await narrate(payload, resolved.config, { onNote: renderNote });
      if (format === 'json') {
        await writeStdout(JSON.stringify({
          advisory: true,
          narration: result.ok
            ? {
              model_generated: true,
              provider: result.provider,
              model: result.model,
              cached: result.cached,
              truncated: result.truncated,
              text: result.text,
            }
            : null,
          reason: result.ok ? undefined : result.reason,
          payload,
        }, null, 2));
      } else if (result.ok) {
        await writeStdout(`\n${formatNarration(result)}`);
      }
      if (!result.ok) renderWarn(`No narration: ${result.reason}.`);
      process.exit(0);
    } catch (err) {
      renderError(err.message);
      process.exit(1);
    }
  });

program
  .command('plan <planFiles...>')
  .description('Diff Terraform plan JSON (terraform show -json) and run policies on it')
  .option('-p, --profile <name>', 'Use profile from .flectorc (else FLECTO_PROFILE)')
  .option('--format <type>', 'Output format: human | json | ndjson | github-annotations | pr-comment', 'human')
  .option('--pr-comment-post', 'With --format pr-comment, upsert the comment on the PR (needs a token + merge request context)', false)
  .option('--pr-provider <name>', `Force the comment delivery target: ${PR_PROVIDER_IDS.join(' | ')} (default: detect from CI)`)
  .option('--fail-on <rules>', 'Comma-separated fail rules: changed,added,removed,policy,error,warn', PLAN_DEFAULT_FAIL_ON)
  .option('--ignore <keys>', 'Comma-separated key paths to ignore, e.g. "**.tags_all,**.#action"')
  .option('--policies <ids>', `Comma-separated policy pack ids (default: ${PLAN_DEFAULT_POLICIES})`)
  .option('--plugins <paths>', 'Comma-separated local ESM plugin paths')
  .option('--mask-secrets', 'Also mask Flecto-detected secret-like values (Terraform-sensitive values are always redacted)', false)
  .action(async (planFiles, opts, command) => {
    try {
      const { config } = loadRcConfig(process.cwd());
      const profile = resolveProfileName(opts.profile);
      const cliOverrides = stripUnsetCliOverrides(opts, command);
      const effective = resolveEffectiveOptions(config, profile, cliOverrides);
      // A plan carries Terraform-shaped paths, so the config-file packs are not
      // the useful default here; `terraform` is. An explicit --policies or a
      // .flectorc entry still wins.
      const { policies: packIds, plugins, severityRemap } = resolvePolicyOptions(
        effective.policies === undefined
          ? { ...effective, policies: PLAN_DEFAULT_POLICIES }
          : effective,
        { pluginsFromCli: cliOverrides.plugins !== undefined },
      );

      const ignorePaths = parseCsv(effective.ignore);
      const failOn = new Set(parseCsv(effective.failOn ?? PLAN_DEFAULT_FAIL_ON));
      const format = String(effective.format ?? 'human');
      if (!['human', 'json', 'ndjson', 'github-annotations', 'pr-comment'].includes(format)) {
        throw new Error('--format must be human, json, ndjson, github-annotations, or pr-comment');
      }
      const prCommentPost = Boolean(effective.prCommentPost);
      if (effective.prProvider && !PR_PROVIDER_IDS.includes(String(effective.prProvider))) {
        throw new Error(`--pr-provider must be one of: ${PR_PROVIDER_IDS.join(', ')}`);
      }
      if (prCommentPost && format !== 'pr-comment') {
        renderWarn('Ignoring --pr-comment-post: it only applies to --format pr-comment.');
      }
      const maskSecrets = Boolean(effective.maskSecrets);

      /** @type {any[]} */
      const results = [];
      let shouldFail = false;

      for (const planFile of planFiles) {
        const filepath = resolve(planFile);
        if (!existsSync(filepath)) {
          throw new Error(`File not found: ${filepath}`);
        }
        const plan = readTerraformPlanFile(filepath);
        const { changes, summary, formatVersion, terraformVersion, warnings } =
          diffTerraformPlan(plan, { ignorePaths });
        for (const warning of warnings) renderWarn(warning);

        // Terraform-sensitive values were already replaced during conversion,
        // so policies never see them. --mask-secrets adds Flecto's own
        // value-shaped detection on top, for credentials Terraform did not mark.
        const policyFindings = await evaluatePolicies(changes, {
          cwd: process.cwd(),
          file: filepath,
          profile: profile ?? null,
          source: 'ci',
          policies: packIds,
          plugins,
          severityRemap,
        });
        const outboundChanges = maybeMaskChanges(changes, maskSecrets);
        const envelope = createEnvelope({
          source: 'ci',
          file: filepath,
          changes: outboundChanges,
          policies: maybeMaskFindings(policyFindings, maskSecrets),
        });
        results.push({ file: filepath, envelope, policies: envelope.policies });

        if (format === 'human') {
          const version = [
            formatVersion ? `plan format ${formatVersion}` : null,
            terraformVersion ? `terraform ${terraformVersion}` : null,
          ].filter(Boolean).join(', ');
          renderInfo(`${filepath}${version ? ` — ${version}` : ''}`);
          renderInfo(formatPlanSummary(summary));
          renderDiff(filepath, outboundChanges, { maskSecrets, baseline: 'the current state' });
          renderPolicyFindings(envelope.policies);
        }

        if (shouldFailFromChanges(changes, failOn) || shouldFailFromPolicy(policyFindings, failOn)) {
          shouldFail = true;
        }
      }

      if (format === 'pr-comment') {
        const body = renderPrComment(results, { cwd: process.cwd(), failed: shouldFail });
        await writeStdout(body);
        await deliverPrCommentSafely(body, prCommentPost, effective.prProvider);
      } else if (format !== 'human') {
        await printCiOutput(results, format);
      }
      process.exit(shouldFail ? 1 : 0);
    } catch (err) {
      renderError(err.message);
      process.exit(1);
    }
  });

program
  .command('compare <fileA> <fileB>')
  .description('Diff two config files against each other (fileA is the baseline)')
  .option('-p, --profile <name>', 'Use profile from .flectorc (else FLECTO_PROFILE)')
  .option('--format <type>', 'Output format: human | json | ndjson | github-annotations', 'human')
  .option('--fail-on <rules>', 'Comma-separated fail rules: changed,added,removed,policy,error,warn', 'changed,added,removed,policy,error')
  .option('--ignore <keys>', 'Comma-separated key paths to ignore')
  .option('--policies <ids>', 'Comma-separated policy pack ids')
  .option('--plugins <paths>', 'Comma-separated local ESM plugin paths')
  .option('--array-id-key <key>', 'Diff arrays by this object identity key')
  .option('--no-array-id', 'Diff arrays by index instead of object identity')
  .option('--array-ignore-order', 'Treat array order as insignificant', false)
  .option('--mask-secrets', 'Mask secret-like values in output', false)
  .action(async (fileA, fileB, opts, command) => {
    try {
      const { config } = loadRcConfig(process.cwd());
      const profile = resolveProfileName(opts.profile);
      const cliOverrides = stripUnsetCliOverrides(opts, command);
      const effective = resolveEffectiveOptions(config, profile, cliOverrides);
      const { policies: packIds, plugins, severityRemap } = resolvePolicyOptions(effective, { pluginsFromCli: cliOverrides.plugins !== undefined });

      const ignorePaths = parseCsv(effective.ignore);
      const failOn = parseFailOn(effective.failOn ?? 'changed,added,removed,policy,error');
      const format = String(effective.format ?? 'human');
      if (!['human', 'json', 'ndjson', 'github-annotations'].includes(format)) {
        throw new Error('--format must be human, json, ndjson, or github-annotations');
      }
      const maskSecrets = Boolean(effective.maskSecrets);
      const dOpts = diffOptionsFromEffective(effective, ignorePaths);

      const baselinePath = resolve(fileA);
      const targetPath = resolve(fileB);
      // Both sides are named explicitly, so a missing one is an error rather
      // than the skip-and-warn `ci` applies to expanded globs.
      for (const filepath of [baselinePath, targetPath]) {
        if (!existsSync(filepath)) {
          throw new Error(`File not found: ${filepath}`);
        }
      }

      // fileA is the baseline: "removed" is present only in fileA, "added" only
      // in fileB. Every format parses to a plain tree, so the two sides need not
      // share one — parseFile rejects unsupported extensions with the same
      // message every other command uses.
      const before = parseFile(baselinePath);
      const after = parseFile(targetPath);
      const events = diffTrees(before, after, dOpts);
      const policyFindings = await evaluatePolicies(events, {
        cwd: process.cwd(),
        file: targetPath,
        profile: profile ?? null,
        source: 'diff',
        policies: packIds,
        plugins,
        severityRemap,
      });
      const outboundFindings = maybeMaskFindings(policyFindings, events, maskSecrets);

      if (format === 'human') {
        if (events.length > 0) {
          renderInfo('"+" exists only in the compared file, "-" only in the baseline, "~" differs');
        }
        renderDiff(targetPath, events, { maskSecrets, baseline: baselinePath });
        renderPolicyFindings(outboundFindings);
      } else {
        const envelope = createEnvelope({
          source: 'diff',
          file: targetPath,
          changes: maybeMaskChanges(events, maskSecrets),
          policies: outboundFindings,
        });
        // Same envelope and printer as `ci`, so machine consumers see one shape.
        // `baseline` rides on the result wrapper rather than the envelope, which
        // is closed by schemas/flecto-envelope-2.0.json.
        await printCiOutput(
          [{ file: targetPath, baseline: baselinePath, envelope, policies: outboundFindings }],
          format,
        );
      }

      const shouldFail = shouldFailFromChanges(events, failOn)
        || shouldFailFromPolicy(policyFindings, failOn);
      process.exit(shouldFail ? 1 : 0);
    } catch (err) {
      renderError(err.message);
      process.exit(1);
    }
  });

{
  const policies = program
    .command('policies')
    .description('Work with policy packs and plugins');

  policies
    .command('test <fixtureDir>')
    .description('Assert policy findings from a fixture directory')
    .option('--config <name>', 'Fixture config file name', 'flecto-policy-test.json')
    .action(async (fixtureDir, opts) => {
      try {
        const result = await testPolicyFixture(fixtureDir, { configName: opts.config });
        console.log(chalk.green(
          `✓ Policy fixture passed: ${result.fixtureDir} (${result.findings.length} findings)`,
        ));
      } catch (err) {
        renderError(err.message);
        process.exitCode = 1;
      }
    });

  policies
    .command('list')
    .description('List built-in and local policy packs')
    .option('--json', 'Output machine-readable JSON')
    .action((opts) => {
      try {
        const packs = listPolicyPacks(process.cwd());
        if (opts.json) {
          console.log(JSON.stringify(packs, null, 2));
          return;
        }

        console.log('Resolution order: policies/<id>.json, .yaml, .yml, then built-in packs.');
        console.log('id\tsource path\trules\toverrides builtin\tpackage');
        for (const pack of packs) {
          console.log(
            `${pack.id}\t${pack.sourcePath}\t${pack.ruleCount}\t${pack.overridesBuiltin ? 'yes' : 'no'}\t${pack.package ?? '-'}`,
          );
        }
      } catch (err) {
        renderError(err.message);
        process.exit(1);
      }
    });

  policies
    .command('add <name>')
    .description('Install a policy pack from an installed flecto-pack-* npm package')
    .option('--force', 'Overwrite an existing local pack with the same id')
    .action((name, opts) => {
      try {
        const added = addPolicyPackFromPackage(name, {
          cwd: process.cwd(),
          force: Boolean(opts.force),
        });
        const version = added.packageVersion ? `@${added.packageVersion}` : '';
        const verb = added.overwritten ? 'Updated' : 'Added';
        renderInfo(
          `${verb} policy pack "${added.id}" from ${added.packageName}${version} `
          + `→ ${relative(process.cwd(), added.targetPath)} `
          + `(${added.ruleCount} rule${added.ruleCount === 1 ? '' : 's'})`,
        );
        if (added.overridesBuiltin) {
          renderWarn(`Pack "${added.id}" now overrides the built-in pack of the same id.`);
        }
        for (const path of added.shadowed) {
          renderWarn(`${relative(process.cwd(), path)} is no longer used: ${added.id}.json wins.`);
        }
        if (added.shipsCode) {
          renderInfo(
            `${added.packageName} also ships JavaScript. It was ignored: only the declarative `
            + 'pack file is read, and no package code is ever imported or run.',
          );
        }
        renderInfo(`Activate it with: flecto ci <files> --policies ${added.id}`);
      } catch (err) {
        renderError(err.message);
        process.exit(1);
      }
    });
}

program
  .command('init')
  .description('Create starter .flectorc configuration from detected stack signals')
  .action(() => {
    const { path, created, detection } = initRcFile(process.cwd());
    if (!created) {
      renderWarn(`Config already exists: ${path} (left unchanged)`);
      return;
    }
    renderInfo(`Initialized config: ${path}`);
    if (detection.signals.length === 0) {
      renderInfo('No stack signals detected — wrote the generic starter config.');
      return;
    }
    for (const signal of detection.signals) {
      renderInfo(signal.summary);
    }
    renderInfo(`Policy packs: ${detection.packs.join(', ')}`);
  });

program
  .command('mcp')
  .description('Run Flecto as a read-only Model Context Protocol server over stdio (#140)')
  .action(async () => {
    // The server writes JSON-RPC to stdout and nothing else, so diagnostics go
    // to stderr. Tools invoke the read-only `ci` path as a subprocess of this
    // same CLI; the seam is the JSON envelope, so this lifts cleanly into a
    // standalone flecto-mcp package later without touching the protocol code.
    const cliPath = fileURLToPath(import.meta.url);
    const runFlecto = makeCliRunner({ nodeExec: process.execPath, cliPath, cwd: process.cwd() });
    // Readiness goes to stderr — stdout must carry JSON-RPC and nothing else.
    renderNote('flecto mcp: read-only server ready (stdio). Secrets masked by default.');
    await runStdioServer({ version: PKG.version, cwd: process.cwd(), runFlecto });
  });

program
  .command('lsp')
  .description('Run a Language Server Protocol server over stdio: findings and changes as editor diagnostics (#142)')
  .option('--stdio', 'Talk LSP over stdin/stdout (the only transport; accepted because editors pass it)')
  .option('-p, --profile <name>', 'Use profile from .flectorc (else FLECTO_PROFILE)')
  .option('--snapshot-ref <ref>', 'Git ref to diff open files against', 'HEAD')
  .option('--snapshot-store <id>', `Diff against a snapshot store instead of git: ${SNAPSHOT_STORE_IDS.join(' | ')}`)
  .option('--snapshot-dir <path>', 'Directory holding the snapshot store')
  .option('--plugins <paths>', 'Comma-separated absolute paths of ESM policy plugins to load (never read from .flectorc)')
  .option('--changes <level>', 'How semantic changes appear: hint | info | none', 'hint')
  .option('--debounce <ms>', 'Wait this long after the last edit before analyzing', '250')
  .option('--timeout <ms>', 'Stop an analysis that runs longer than this', '10000')
  .action(async (opts) => {
    try {
      const changes = String(opts.changes);
      if (!['hint', 'info', 'none'].includes(changes)) {
        throw new Error('--changes must be hint, info, or none');
      }
      const debounceMs = Number(opts.debounce);
      const timeoutMs = Number(opts.timeout);
      if (!Number.isInteger(debounceMs) || debounceMs < 0) throw new Error('--debounce must be a whole number of milliseconds');
      if (!Number.isInteger(timeoutMs) || timeoutMs < 100) throw new Error('--timeout must be at least 100 milliseconds');
      const plugins = opts.plugins === undefined ? undefined : parseCsv(opts.plugins);
      // A relative path would resolve against whichever repository the editor
      // opens — including one that ships a file at exactly that path.
      for (const plugin of plugins ?? []) {
        if (!isAbsolute(plugin)) {
          throw new Error(`--plugins must be absolute paths in the language server (got "${plugin}"): a relative path would resolve inside whatever repository is open.`);
        }
      }
      renderNote('flecto lsp: ready (stdio). Plugins from .flectorc are never loaded here.');
      const { done } = startLanguageServer({
        input: process.stdin,
        output: process.stdout,
        version: PKG.version,
        cwd: process.cwd(),
        debounceMs,
        timeoutMs,
        settings: {
          profile: resolveProfileName(opts.profile),
          plugins,
          snapshotRef: opts.snapshotRef,
          snapshotStore: opts.snapshotStore,
          snapshotDir: opts.snapshotDir,
          changes: /** @type {'hint' | 'info' | 'none'} */ (changes),
        },
      });
      process.exit(await done);
    } catch (err) {
      renderError(err.message);
      process.exit(1);
    }
  });

program
  .command('doctor')
  .description('Check Flecto setup, config, and environment')
  .action(async () => {
    try {
      const { path, config } = loadRcConfig(process.cwd());
      if (path) {
        renderInfo(`config: ${path}`);
      } else {
        renderWarn('No .flectorc found (optional). Run "flecto init" to scaffold.');
      }

      const files = await resolveFiles({
        cwd: process.cwd(),
        files: config?.files ?? [],
        include: config?.include ?? [],
        exclude: config?.exclude ?? [],
      });
      renderInfo(`resolved files: ${files.length}`);
      const [major, minor] = process.versions.node.split('.').map(Number);
      if (major < 20 || (major === 20 && minor < 19)) {
        throw new Error(`Node.js ${process.versions.node} is unsupported. Use Node.js >= 20.19.0.`);
      }
      renderInfo(`node: ${process.versions.node}`);
      if (typeof fetch !== 'function') {
        throw new Error('Global fetch unavailable. Use Node.js >= 20.19.0.');
      }
      renderInfo('fetch: available');
      renderInfo(`version: ${PKG.version}`);
      renderInfo('doctor: OK');
    } catch (err) {
      renderError(`doctor failed: ${err.message}`);
      process.exit(1);
    }
  });

await program.parseAsync(process.argv);

if (!process.argv.slice(2).length) {
  program.help();
}
