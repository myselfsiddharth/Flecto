# Changelog

All notable changes to Flecto will be documented in this file.

The format is based on [Keep a Changelog], and this project adheres to
[Semantic Versioning].

## [Unreleased]

## [4.4.3] - 2026-12-29

### Security

- **js-yaml 4.3.3** ([#284]). The upstream release limits string length when
  converting array keys to strings, which could otherwise be used to slow a
  parse down. Flecto parses YAML from the pull request it is checking, so the
  update is worth taking.

### Changed

- **Compose service `volumes` diff by mount target, so removing one mount is one
  removal** ([#283], by [@DYYKARE](https://github.com/DYYKARE) in [#281] and
  [#285]). A real pull request that removed the first of three
  mounts read as `changed volumes[0]`, `changed volumes[1]` and `removed
  volumes[2]`, each change pairing two unrelated mounts. It now reads as
  `removed volumes["/app/src"]`. Short items are keyed by their container path
  (`./src:/app/src:ro`, `named:/data`, an anonymous `/data`, and a Windows source
  such as `C:\src:/app/src`), long-form items by `target`, so a changed source is
  `volumes["/app/src"].source`. Only lists at `services.<name>.volumes` count,
  and only when every item parses and every target is unique; anything else
  keeps the position diff, and `--no-array-id` turns it off. Kubernetes
  `spec.volumes` is unchanged.

  Paths for these lists change from `volumes[2]` to
  `volumes["/var/run/docker.sock"]`. Custom packs, suppressions and baselines
  that match `volumes\[\d+\]` stop matching them; the built-in `compose` rules
  match both forms since [#281]. The `compose` pack now also looks inside a
  mount or service that is added whole, as the `kubernetes` pack does, so a
  long-form Docker socket or `/etc` mount, or a new `privileged: true` service,
  produces a finding it didn't before. A mount target is not read as a key name when
  deciding what to mask, so `volumes["/run/secrets/api_token"]` is not treated
  as a secret.

[#281]: https://github.com/myselfsiddharth/Flecto/pull/281
[#285]: https://github.com/myselfsiddharth/Flecto/pull/285
[#283]: https://github.com/myselfsiddharth/Flecto/issues/283

### Fixed

- **`newFiles: "fail"` is accepted from `.flectorc`** ([#273], fixed by
  [@Divyanshgupta2580](https://github.com/Divyanshgupta2580) in [#275]).
  `fail` is already the default, so writing it down cannot loosen the gate.
  Every other value is still refused from `.flectorc`, and the refusal now says
  why ([#244], fixed by [@nova-loop](https://github.com/nova-loop) in [#272]):
  a renamed file looks new, so `added` would turn each `changed` key into an
  `added` one.

- **`flecto ci` warns when the baseline is an empty document** ([#219], fixed
  by [@DYYKARE](https://github.com/DYYKARE) in [#282]). Every key then reads
  as `added`, so a run against nothing looked the same as a run where nothing
  changed. The warning names the baseline and suggests adding `added` to
  `--fail-on`. The exit code is unchanged.

- **The PR comment says when findings did not fail the check** ([#245], fixed
  by [@nova-loop](https://github.com/nova-loop) in [#276]). A passing check
  above a list of findings read like a bug; the comment now adds that this
  run's `--fail-on` does not fail on them.

- **Google Place IDs and IPFS CIDv0 hashes are no longer reported as secrets**
  ([#218], fixed by [@DYYKARE](https://github.com/DYYKARE) in [#280]). Both are
  public identifiers that cleared the high-entropy check
  (`ChIJN1t_tDeuEmsRUsoyG83frY4`, `QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG`).

- **The PR comment marks a file that is new in this PR** ([#246], fixed by
  [@Adityaaop](https://github.com/Adityaaop) in [#259]). With `--new-files
  added`, a new file's heading read like an edit to an existing one; it is now
  ``**`path`** (new file) — N changes``. `--format json` and `ndjson` gain
  `"isNew": true` on that file's entry, outside the envelope.

- **The `node-runtime` pack catches Compose's list-form environment** ([#242],
  fixed by [@kragent66-glitch](https://github.com/kragent66-glitch) in
  [#249]). `- NODE_OPTIONS=--inspect=...` and `- NODE_TLS_REJECT_UNAUTHORIZED=0`
  produced no findings, while the same variables in map form did, including
  the error-level TLS one. Each rule now matches both forms.

[#242]: https://github.com/myselfsiddharth/Flecto/issues/242
[#249]: https://github.com/myselfsiddharth/Flecto/pull/249
[#246]: https://github.com/myselfsiddharth/Flecto/issues/246
[#259]: https://github.com/myselfsiddharth/Flecto/pull/259
[#218]: https://github.com/myselfsiddharth/Flecto/issues/218
[#219]: https://github.com/myselfsiddharth/Flecto/issues/219
[#244]: https://github.com/myselfsiddharth/Flecto/issues/244
[#245]: https://github.com/myselfsiddharth/Flecto/issues/245
[#272]: https://github.com/myselfsiddharth/Flecto/pull/272
[#273]: https://github.com/myselfsiddharth/Flecto/issues/273
[#275]: https://github.com/myselfsiddharth/Flecto/pull/275
[#276]: https://github.com/myselfsiddharth/Flecto/pull/276
[#280]: https://github.com/myselfsiddharth/Flecto/pull/280
[#282]: https://github.com/myselfsiddharth/Flecto/pull/282
[#284]: https://github.com/myselfsiddharth/Flecto/pull/284

## [4.4.2] - 2026-10-11

### Fixed

- **Removing or renaming a container or resource no longer reads as weakening
  it** ([#253]). The `kubernetes` pack expanded a removed sidecar, a renamed
  Deployment, or last release's ClusterServiceVersion into leaf removals, so
  `k8s-allow-privilege-escalation`, `k8s-run-as-non-root-weakened` and
  `k8s-resource-limits-removed` fired on settings that went away with their
  owner. That was 4 of the 5 strongest-looking findings across 116 real
  repositories. A removed list element or whole document is no longer expanded;
  a removed block inside something that remains (a container's
  `securityContext`) still is, and still fires.

[#253]: https://github.com/myselfsiddharth/Flecto/issues/253

## [4.4.1] - 2026-10-11

### Fixed

- **A secret word anywhere above a value no longer makes it a "secret"**
  ([#248]). Key-name matching tested the whole path, inside longer words too,
  so it masked and flagged `capabilities.drop[0]` under `redisSecretInit`,
  `matchLabels.app` under `apiKey`, `tokenizer.flavor`, `server-tokens:
  "false"`, and the `type`/`description` of every CRD schema property named
  `clientSecret`. Measured over every YAML leaf in 24 real repositories, 1,102
  leaves were flagged; now 222, and none that were not flagged before.

  A key now names a credential when the word is whole (after camelCase and
  punctuation splitting, or ending a compound like `DBPASSWORD`) and its last
  word is not metadata (`secretName`, `createSecretJob`, `tokenTTL`). A leaf
  is a secret when its own key names one, or an ancestor does with no
  structure or metadata key in between (`secrets.prod.db` yes;
  `apiKey.selector.matchLabels.app` no), or it sits in a credential's
  `data`/`stringData` under any name. `key` and `id` stay credential words
  (`apiKey`, Vault `secret_id`). Display masking, the snapshot store, and
  `secret-key-changed` all use this rule; the value detector still runs on
  every value regardless.

[#248]: https://github.com/myselfsiddharth/Flecto/issues/248

## [4.4.0] - 2026-10-05

### Changed

- **Flag lists diff by flag name, so removing one arg is one removal**
  ([#238]). A real pull request that removed the first of eight container
  `args` read as 7 `changed` and 1 `removed`, each pairing two unrelated flags.
  It now reads as `removed args["--keytoolPath"]`. A list counts when every item
  is `-x`, `--name` or `--name=value` with unique names; a repeated `--set`,
  `["--port", "8080"]`, and `["-c", "echo hi"]` keep the position diff, and
  `--no-array-id` turns it off. Paths change from `args[0]` to
  `args["--name"]` for these lists. No built-in pack rule matches an `args`
  index.

[#238]: https://github.com/myselfsiddharth/Flecto/issues/238

## [4.3.0] - 2026-10-05

### Fixed

- **A secret-sounding key no longer hides, or raises an error over, a value
  that cannot be a secret** ([#224]). Masking and `secret-key-changed` decided
  on the key name alone, so on real Helm charts `secretCreatePolicy: { enabled:
  true }` printed as `***` (hiding the one line the PR was about), and
  `adminPasswordKey: keycloak-admin-password` (the *name* of a key inside a
  Kubernetes Secret) failed as an error. Four of six repositories checked
  during outreach hit it.

  Under such a key a value is now judged leaf by leaf, and is not treated as a
  secret when it is a boolean, `null`, an empty string, a reference-only
  placeholder (`${NAME}`, `${NAME:-}`, `$(NAME)`, `{{ ... }}`, or `KEY=` one of
  those), or a plain identifier under a key that names a Secret
  (`existingSecret*`, `*SecretName`, `*SecretRef`, `*PasswordKey`,
  `secretKeyRef.name`/`.key`). Numbers, `${NAME:-literal}`, and anything the
  value detector flags are still masked and still fire. Display masking, the
  committed snapshot store, and the rule share one predicate, so they cannot
  disagree. It is exposed to packs as `afterSecretCandidate`.

  A shared snapshot store that recorded one of these values as a digest will
  report it as changed once, when it is first written in plain text.

[#224]: https://github.com/myselfsiddharth/Flecto/issues/224

## [4.2.0] - 2026-10-05

The first npm release since 4.1.1. The `v4.1.2` tag moved the documented Action
pins but its npm publish failed (the version was never bumped), so the fixes
below reach npm for the first time here.

### Added

- **`--new-files added`: a pull request that adds a config file no longer has to
  fail the gate.** `flecto ci --snapshot-ref` stopped with "Failed to resolve
  snapshot baseline" whenever a target was not in the base commit, so any PR
  that added a values file or a manifest matched by the gate's glob went red,
  whatever `--fail-on` said. With `--new-files added` (Action input
  `new-files: added`), such a file is reported as new, every key `added`, and
  policies still run on it.

  The default is unchanged and still fails closed, and the error now names the
  flag. A renamed file looks exactly like a new one, and would turn every
  `changed` into an `added`, which the Action's `policy,error` does not gate,
  so this is opt-in and refused from `.flectorc`, as `snapshotRef` is.

  Found by replaying Flecto over a real repository's infra history, where one
  commit in twelve added a values file.

### Changed

- **`KEY=VALUE` lists diff by KEY, so one inserted variable is one addition**
  ([#226]). Compose writes `environment`, `labels` and `build.args` as a map or
  as a list of `KEY=VALUE` strings, and means the same by both. The list form
  diffed by position: a real pull request that inserted ten `OIDC_*` variables
  read as 31 `changed` rows, each pairing two unrelated variables. It now reads
  as 9 additions under `environment["OIDC_ISSUER_URL"]` and so on, and the
  language server places diagnostics on the right line.

  Paths for these lists change from `environment[3]` to `environment["KEY"]`.
  `--no-array-id` restores index paths. A list counts only when every item is a
  `KEY=VALUE` or bare `KEY` with unique keys and at least one `=`, so `command:
  [python, app.py]` and `args: [--a=1]` keep their order-sensitive diff.

[#226]: https://github.com/myselfsiddharth/Flecto/issues/226

### Fixed

- **A connection string whose password is a reference is no longer reported as
  a leaked credential** ([#225]). `postgres://app:$(DB_PASSWORD)@db/app`, the
  Kubernetes form of env-var expansion, and `{{ .Values.x }}` Helm expressions
  were flagged `url-credentials` (error), although `${DB_PASSWORD}` already
  was not. A literal password in the same position is still caught. Found on
  a real repository's ConfigMap during outreach.

- **The symlinked-baseline check never fired below the repository root.** It
  asked `git ls-tree` for a root-relative path from inside the file's own
  directory, so for `config/app.yaml` it looked up `config/config/app.yaml`,
  found nothing, and let the baseline through as the link's target path. Only
  files at the root were protected.

- **Pointing Flecto at a Helm chart says so, instead of reporting broken YAML**
  ([#210]). `flecto ci "helm/**/*.yaml"` is the first thing a Helm user tries,
  and it failed with a syntax error pointing inside a chart template that is
  perfectly valid — sending them to debug their chart rather than their command.

  A YAML file that **fails to parse** and carries Go template delimiters now
  reports what it is and the two ways to read it: render the chart, or point at
  `values.yaml`. The check runs only after a parse failure, so valid YAML
  holding `{{ ... }}` in a string — a Prometheus alert rule, say — is untouched.

  Found by running Flecto against real repositories instead of our own fixtures.

- **`flecto ci --format human` now explains itself** ([#211], fixed by
  [@DYNOSuprovo](https://github.com/DYNOSuprovo) in [#212]). `human` is the
  default for `plan` and `compare` and what `watch` prints, so reaching for it on
  `ci` is the natural mistake — especially when running `ci` locally to see what
  the gate will say. The old error listed the valid values without saying that
  `human` was deliberately excluded, so it read as a typo or an inconsistency. It
  now names the reason and both ways out: `pr-comment` to read a run, `json` to
  parse it. An actual typo still gets the list.

- **A command killed by a signal is a failed delivery, not a success**
  ([#185], fixed by [@nova-loop](https://github.com/nova-loop) in [#214]).
  `watch --command` checked only the exit code, which is `null` when a signal
  ends the process, so an OOM-killed or timed-out hook counted as delivered:
  `--on-alert-failure` never fired and at-least-once deliveries were marked done.
  The warning now names the signal.

[#210]: https://github.com/myselfsiddharth/Flecto/issues/210
[#185]: https://github.com/myselfsiddharth/Flecto/issues/185
[#211]: https://github.com/myselfsiddharth/Flecto/issues/211
[#212]: https://github.com/myselfsiddharth/Flecto/pull/212
[#214]: https://github.com/myselfsiddharth/Flecto/pull/214
[#225]: https://github.com/myselfsiddharth/Flecto/issues/225

## [4.1.1] - 2026-09-29

### Fixed

- **The root `action.yml` description was too long to list on the Marketplace.**
  GitHub rejects a listing whose description is 125 characters or more; 4.1.0
  shipped 194. It is now 119, and a test pins the limit — the constraint is not
  in GitHub's metadata-syntax documentation and the publish form only reports it
  at publish time, by which point the release is already cut.

  The rest of the pitch — that Flecto never runs `terraform`, `helm`, or `sops`,
  and never decrypts — lives in the README, which has room for it.

- **Documented Action pins moved from `@v4.0.0` to `@v4.1.0`.** Tags are
  immutable, and the fix that stopped the bundled Actions installing the pre-4.0
  CLI shipped *in* 4.1.0 — so while the examples said `@v4.0.0` they pointed at a
  tag whose `flecto-ci` and `flecto-pr-risk` still run `flecto@3`, the line
  exposed to the baseline-shadowing bypass 4.0 closed.

  **If you pinned `@v4.0.0` following an earlier example, repin to `@v4.1.0`.**
  The CLI at `flecto@4.0.0` is fine; it is only the bundled Action metadata at
  that tag that is not. [docs/ci.md](docs/ci.md#pinning) now warns against it.

  [RELEASE.md](RELEASE.md) gained a step that repins the documented Actions as
  part of every release. That step is the real fix — the bug was not the pin, it
  was that nothing tied the documented pin to the release that fixed what it
  pointed at.

## [4.1.0] - 2026-09-29

### Added

- **A root [`action.yml`](action.yml), so the Action can be listed on the GitHub
  Marketplace.** GitHub only lists an action whose metadata file sits at a public
  repository's root; Flecto's Actions live in `.github/actions/`, which is why
  they were never listable. The listed action is `flecto-pr-risk` — the pull
  request risk comment — with branding and the wedge description.

  `.github/actions/flecto-pr-risk/action.yml` **stays exactly where it is**, so
  nothing referencing that path changes. The two files' `runs:` blocks are
  byte-identical and a test enforces it, so a fix to one is a CI failure until it
  lands in both.

  Docs continue to reference
  `myselfsiddharth/Flecto/.github/actions/flecto-pr-risk@v4.0.0` until a release
  carrying the root file exists. The shorter `myselfsiddharth/Flecto@vX.Y.Z` form
  becomes correct at that point; see [RELEASE.md](RELEASE.md) step 5.

- **`flecto-pr-risk` takes a Terraform plan directly.** A new `terraform-plan`
  input points at `terraform show -json` output and switches the Action to
  `flecto plan`, so reviewing a plan on every pull request is two steps:

  ```yaml
  - run: terraform plan -out=tf.plan && terraform show -json tf.plan > plan.json
  - uses: myselfsiddharth/Flecto/.github/actions/flecto-pr-risk@v4.0.0
    with:
      terraform-plan: plan.json
      fail-on: error
  ```

  Because a plan JSON carries its own before and after, **no baseline is resolved
  and no git history is needed** in this mode — the `fetch-depth: 0` that config
  mode wants does not apply, and the Action runs on events with no pull request
  base commit. A missing plan file fails the step rather than letting Flecto
  report nothing. `targets` is ignored; add a second step without
  `terraform-plan` to also check config files.

  Config mode is unchanged, including its fail-closed behaviour when no baseline
  can be resolved. A complete workflow is in
  [`examples/github-action/flecto-terraform-plan.yml`](examples/github-action/flecto-terraform-plan.yml).

- [docs/stability.md](docs/stability.md): what the public contract covers (the
  `schema_version: "2.0"` envelope, exit codes, `.flectorc`, the CLI surface),
  what it deliberately does not, and the deprecation sequence — one minor release
  carrying a warning before any removal, with security fixes the stated
  exception.

### Fixed

- **The bundled GitHub Actions installed the pre-4.0 CLI.** `flecto-ci`
  hardcoded `npx --yes flecto@3` and `flecto-pr-risk` defaulted
  `flecto-version: "3"`, so both shipped Actions ran the 3.x line after 4.0.0
  released. Two consequences: `flecto-ci`'s advertised `snapshot-file:` input
  passed a flag that does not exist before 4.0, and its default
  `snapshot-ref: HEAD~1` against a 3.x CLI is the baseline-shadowing bypass 4.0
  closed — a pull request commits a file named `HEAD~1`, it is read instead of
  the revision, the diff comes back empty and no `--fail-on` value catches it.

  Both now default to `4`. `flecto-ci` gains a `flecto-version` input so the CLI
  can be pinned without forking, matching `flecto-pr-risk`. A test asserts the
  floor across both Actions, including hardcoded installs that would bypass the
  input.

  **If you copied an earlier README example you are affected**: the examples
  referenced the Actions `@main`, which resolved to a 3.x install. Re-pin to
  `@v4.0.0` — every example in the README and [docs/ci.md](docs/ci.md) now does,
  with SHA pinning documented for security-sensitive users.

## [4.0.0] - 2026-09-23

**A security release.** Every breaking change below exists because a pull
request could otherwise make `flecto ci` report a clean run on a change that was
not clean. If you run Flecto on untrusted pull requests, upgrading is not
optional.

See **[docs/migrating-to-4.md](docs/migrating-to-4.md)** for what to change, and
the [security advisories](https://github.com/myselfsiddharth/Flecto/security/advisories)
for what was wrong.

### Breaking

- `snapshotRef` and `snapshotFile` declared in `.flectorc` are refused
  (`FLECTO_ALLOW_RC_BASELINE=1` opts back in).
- `--snapshot-ref` takes a git revision. A bare snapshot filename needs
  `--snapshot-file`, or a `./` prefix. The bundled `flecto-ci` Action gains a
  `snapshot-file:` input.
- Policy-pack regular expressions outside `src/packs/` are compiled with RE2:
  lookaround, backreferences, `\uXXXX` escapes, and `v`-flag set subtraction now
  fail at load, and a few constructs match differently.
- `.flecto-queue/` is keyed by destination. A 3.x backlog is kept but not
  auto-delivered.
- The `--command` spill file is deleted when the command exits, so a script must
  read `FLECTO_CHANGES_FILE` while the command is still running.
- Flecto now requires git 2.24 or newer.

### Added

- **`flecto explain` and `ci --explain`: opt-in, advisory narration of a diff by
  a model you configure** ([#143]). `pool_size: 5 → 20` is mechanical; "this
  quadruples connections per replica, so check `max_connections`" is judgment,
  and it is what a reviewer wants at 2 AM. Bring your own key: `anthropic`
  (Messages API, default model `claude-opus-5`) or `openai`, which covers any
  OpenAI-compatible server, including a local one. Each is a single `fetch`, so
  no vendor SDK and no new dependency.

  The constraints are the feature. **Only the masked semantic diff is sent**,
  masked unconditionally while the payload is built, never file contents, with
  encrypted values as sentinels. `--dry-run` / `--explain-dry-run` print the exact
  request and send nothing. **It never touches an exit code**: `ci` decides the
  gate first, and every failure (no provider, over budget, timeout, HTTP error,
  refusal) is a warning. `ci`'s stdout is byte-identical except under
  `--format pr-comment`, where the narration goes in its own labeled section,
  fenced so links, images, mentions, and HTML render as text. **The operator
  configures it and the repository cannot**: `explain*` options in `.flectorc`
  are refused, provider, endpoint, and key come only from the CLI and
  `FLECTO_EXPLAIN_*` variables, redirects are refused rather than forwarding
  `x-api-key`, and `FLECTO_EXPLAIN=0` is a runner-wide kill switch. **Cost is
  stated before the call**, with estimated input tokens and the output cap.
  Diffs over an input budget are skipped, not truncated. Identical requests are
  served from a cache outside the repository, keyed with an HMAC of the API key
  so a pull request cannot plant an entry. See [docs/explain.md](docs/explain.md).

- **`flecto mcp` — a read-only Model Context Protocol server over stdio**
  ([#140]). An agent asked to debug a config incident no longer has to read a
  two-thousand-line manifest into its context to learn that `pool_size` doubled;
  Flecto already computes that small answer and now hands it over as a structured
  tool result. Three read-only tools — `flecto_diff`, `flecto_check`, and
  `flecto_explain` — each run the same `ci` path a pull request triggers and
  return the JSON envelope.

  The security posture is inherited from `ci` by construction: the tools can only
  reach what `ci` reaches (no `--command`, no writes, no webhooks, no plugins —
  the last enforced regardless of `FLECTO_ALLOW_RC_PLUGINS`), no tool argument is
  ever parsed as a CLI option, tool-argument paths — including a `ref` that names
  a snapshot file — are contained before anything spawns, and results are
  bounded. **Secrets are masked by default here, inverted from the CLI**,
  because the consumer is a model context that is transmitted and often logged;
  `mask: false` is an explicit, documented opt-out. Adds no runtime dependency —
  the stdio JSON-RPC framing is spoken directly. See [docs/mcp.md](docs/mcp.md).

- **`flecto lsp`: findings and semantic changes as editor diagnostics while a
  config file is being edited** ([#142]). It's a Language Server Protocol server
  over stdio, compared against `HEAD` by default (`--snapshot-ref`,
  `--snapshot-store`), and it **agrees with the merge gate**: it uses the same
  `.flectorc`, packs, `severityRemap`, scope (`files`/`include`/`exclude`), inline
  suppressions, and `--baseline` file as `ci`. A suppression missing its reason
  is the error CI fails on. The hard part the issue named, positions, is a new
  module (`src/positions.js`) that maps a diff path back into the source text for
  YAML (including anchors, merge keys, and multi-document manifests), JSON/JSONC,
  dotenv, INI, and TOML. A position is used only where an independent scan of
  the text agrees with the parsed tree. Anything else anchors at the nearest
  verified ancestor, never at a guess. Across every fixture and example in the
  repository, no exact position lands on the wrong key. Analyses run in a worker
  thread, debounced, cancelled by a newer edit, and stopped at `--timeout`, so a
  catastrophic pack regex costs one warning instead of a wedged server.
  **Plugins declared in `.flectorc` are never loaded**, even with
  `FLECTO_ALLOW_RC_PLUGINS=1`, since opening a repository in an editor is the
  untrusted-PR threat model. `--plugins` must be absolute paths. See
  [docs/editor.md](docs/editor.md).

- **`flecto-drift`: compare a declared config file against what is actually
  running** ([#144]). A **separate binary**, deliberately: every other Flecto
  command authenticates to nothing, and reading live state cannot keep that
  promise, so it does not share an entry point with the tool that can. `flecto
  ci` cannot reach it and installing Flecto does not enable it.
  It holds **no credentials** — Kubernetes and SSM are read through `kubectl`
  and `aws`, which you have already authenticated, so Flecto inherits exactly
  what those are entitled to. Read-only is structural: argv is built from a
  fixed verb allowlist and nothing from the URI can reach it as a flag. Values
  from a secret store are compared **by shape** (length and digest), never by
  value, with no flag to change that; SSM is read without `--with-decryption`.
  Terraform state exposes only `outputs`. See [docs/drift.md](docs/drift.md).

### Security

- **BREAKING: `snapshotRef` declared in `.flectorc` is refused** ([#121]). The
  baseline decides what counts as a change, so a pull request that sets it
  decides the verdict: a committed `{"defaults": {"snapshotRef": "HEAD"}}`
  compared every file against the pull request's own tip and exited 0 on a
  config that disabled TLS. Pass `--snapshot-ref` on the command line — the form
  every example and the shipped Action already use — or set
  `FLECTO_ALLOW_RC_BASELINE=1` if the rc file is trusted.
- **`--snapshot-file <path>` is added, and `--snapshot-ref` is a git revision**
  ([#121]). Overloading one flag with both is what let an attacker-committed
  file stand in for the operator's baseline. **This is breaking**: only a value
  that is unambiguously a path — absolute, or starting `./` or `../`, shapes
  git's ref format cannot produce — is still read as a file by
  `--snapshot-ref`. A bare `--snapshot-ref snapshots/base.json` now fails and
  says to use `--snapshot-file`. The bundled `flecto-ci` Action gains a
  `snapshot-file:` input for the same reason.
  When git is missing, too old, or not looking at a repository, Flecto refuses
  rather than falling back to a file.
- **A baseline ref can no longer be crafted into a file write, a shadowed
  baseline, or an empty diff** ([#121]). Three shapes, one property:
  `--output=pwned` was read by git as an *option* and wrote a file while the
  emptied read made every key look `added` so the default `--fail-on` never
  fired; a committed file named after the operator's ref (`HEAD~1`, the shipped
  Action's default) shadowed the baseline with one the attacker wrote; and a
  commit range such as `HEAD:..` succeeded while printing nothing, for the same
  silent pass. Refs now resolve through `git rev-parse --verify <ref>^{commit}`,
  revision before file, and `git show` receives the resolved SHA.
- **BREAKING: pack-supplied regular expressions are compiled with RE2**
  ([#121]). A policy pack is attacker input on an untrusted pull request --
  `policies/*.json` is committed and `.flectorc` selects which packs run -- and
  Node's engine backtracks, so `^(a+)+$` took **97 seconds** against a 44-character
  value and grew exponentially. No in-process timeout could help: the
  backtracking happens inside one uninterruptible call into the engine. Packs
  outside `src/packs/` now use a linear-time engine (`re2js`, pure JS, no native
  build), which answers the same pattern in 3 ms. The packs Flecto ships keep
  the native engine. RE2 does not support lookaround, backreferences, `\uXXXX`
  escapes, or `v`-flag set subtraction, so a pack using them now fails to load
  with a message naming the rule; a few constructs also *match* differently, and
  [docs/policy-packs.md](docs/policy-packs.md#regular-expressions-in-packs)
  tables both sets.
- **A pack regex with the `g` flag no longer fires on alternate files.** Packs
  are cached and shared across every file in a run, and a `g` regex carries a
  mutable `lastIndex` that `.test()` advances, so such a rule matched every
  other value it saw.

### Fixed

- **The shared snapshot store now refuses a Windows target on another drive or
  a UNC share** ([#141], [#121]). The store keys a snapshot by its repo-relative
  path and refuses a file outside the repository, but recognised "outside" only
  as a `..`-prefixed path. On Windows, `path.relative` cannot reach another drive
  or a share and returns the target absolute instead, which was accepted as a
  key: a cross-drive write failed on a raw `ENOENT`, and a UNC one was written
  under a meaningless `server/share/…` key. Neither left `.flecto/snapshots/`.
  Both are now refused with the same message as any other outside target.

- **`watch --command`/`--webhook`/`--webhook-header` declared in `.flectorc`
  are refused, not honored** ([#121]). All three merge through the ordinary
  options path with no other gate, unlike
  `--plugins`/`--output`/`--baseline`/`--update-baseline`, which were already
  refused there. `command` spawns a shell command on every change;
  `.flectorc` is attacker-controlled on an untrusted pull request, so a
  `.flectorc` naming one got arbitrary shell execution on the next `flecto
  watch` — no `--command` flag required. Confirmed end to end: a hostile
  `.flectorc` alone, with nothing passed on the command line, ran a command that
  wrote a marker file outside anything the run otherwise touched. `webhook` is
  the same shape one step down — it sends the change payload to a URL the
  pull request chose. `webhook-header` is reachable even when `webhook` itself
  is the operator's own flag: an rc-declared header rides along on that
  already-approved request and can override it. All three are refused with the
  message the plugin and write guards already use, `FLECTO_ALLOW_RC_ALERTS=1`
  opts out for a repository that configures one in `.flectorc` on purpose, and
  any of the three named on the command line is untouched, because that is the
  operator. `--delivery-mode`/`--on-alert-failure` are untouched either way —
  they only tune failure handling for an alert the operator already chose, the
  same "operator delegates a setting" shape `--fail-on` already has, and
  `flecto init` writes both into the config it generates.

## [3.1.0] - 2026-09-15

### Added

- **A shared, git-tracked snapshot store** ([#141]). Snapshot history lived in
  `.flecto-snapshots/`, keyed by each file's *absolute* path — right for a laptop
  and meaningless anywhere else. An ephemeral runner starts with that directory
  empty on every run, so `history` and `report` were local-only by construction
  and `ci` had to be handed `--snapshot-ref`.

  `--snapshot-store shared` (or `"snapshotStore": "shared"` in `.flectorc`, which
  is the better place for it) writes `.flecto/snapshots/` instead: keyed by
  repo-relative path, one file per config file with its history inside, keys
  sorted at every level. Commit it and every runner reads the baseline the author
  saved, with no cache, no ref, and no setup step. `watch`, `ci`, `history`, and
  `report` all read whichever store is selected, and every "nothing found"
  message names the store it looked in.

  **Committing snapshots commits config values into git history permanently**, so
  the shared store masks by default: values that trip Flecto's secret detection —
  by shape *or* by key name, the same names `--mask-secrets` recognizes — are
  stored as `flecto:sha256:<digest>`. The digest is a change detector, not a
  vault — a rotated credential still reports as drift, because a store that
  silently missed one would be worse than no store, and the live side of a diff is
  masked the same way so an untouched secret produces no change.
  `--snapshot-mask none` opts out and says so.

  Retention (`--snapshot-retention`, 20 per file in the shared store) prunes
  oldest-first, because an append-forever store inside a repository becomes its
  own problem. The `local` store is untouched: same filenames, same JSON, same
  unbounded history, still the default.

### Security

- **The merge gate could be turned green from `.flectorc`** ([#121]).
  `--update-baseline` accepts every finding of the current run, and it resolved
  through the ordinary options merge — so a pull request that added four lines of
  `.flectorc` turned a failing `flecto ci --fail-on error` into a passing one,
  overriding a `--fail-on` given on the command line. `updateBaseline` is now
  refused from `.flectorc` (and from a profile) rather than honored: it is an
  action, not a setting. `--update-baseline` on the command line is unchanged.

- **Write destinations could be redirected out of the repository** ([#121]).
  `--output` (`flecto report`) and `--baseline` (`flecto ci`) can both be declared
  in `.flectorc`, so a pull request could point them at any file the job could
  reach — through `..`, or through a symlink — and both files carry content that
  pull request partly wrote. A destination declared in `.flectorc` must now
  resolve inside the project (`FLECTO_ALLOW_RC_WRITES=1` opts out), and a
  destination that leaves the project through a symlink is refused whoever named
  it (`FLECTO_ALLOW_SYMLINK_TARGETS=1` opts out) — including a link whose target
  does not exist yet, which `existsSync` reports as absent and which would have
  Flecto *create* a file outside the repository rather than overwrite one. A
  destination named on the command line is operator intent and is unchanged.

- **The GitLab token followed redirects** ([#121]). `fetch` strips
  `Authorization` when a redirect crosses origins and strips only that header;
  GitLab authenticates with `PRIVATE-TOKEN`, which was forwarded to the redirect
  target in full — verified against a local server. Provider API requests are now
  issued with `redirect: 'manual'` and refuse a 3xx, naming the origin it pointed
  at. Bitbucket workspace and repository segments are URL-encoded alongside,
  matching GitLab's project id.

  The API host comes from runner environment rather than pull request content, so
  this needed a hostile or misconfigured API host to reach.

## [3.0.2] - 2026-09-06

### Security

- **Assessed 2.x against GHSA-wq8m-fc3q-8m5x and corrected the advisory range**
  ([#125]). The advisory's own proof-of-concept was run against a clean install
  of every released version: 2.0.0, 2.1.0, and 3.0.0 execute an rc-declared
  plugin; 1.0.x predate the `plugins` option, and 3.0.1 is fixed. So the true
  affected range is `>= 2.0.0, <= 3.0.0`, not the `<= 3.0.0` the draft advisory
  recorded — which wrongly swept in 1.x. The 2.x backport is merged on
  `release/2.x` (2.1.1) and blocks both the exploit and its path-traversal
  variant, but **2.1.1 was never published**, so the highest installable 2.x is
  the still-vulnerable 2.1.0. `SECURITY.md` now says so, and the full matrix and
  publish recommendation are in
  [`docs/ghsa-wq8m-fc3q-8m5x-2x.md`](docs/ghsa-wq8m-fc3q-8m5x-2x.md).

- **Two denial-of-service vectors fixed, found while resuming the 3.0 security
  review** ([#121]). (1) Secret detection (`src/secrets.js`), which runs on every
  changed string value under the `default` pack, had two `O(n²)` regexes — the
  PEM private-key and URL-credential patterns — so a single ~500 KB value in a
  pull request could hang the CI job. Both are now linear; 1 MB scans in under a
  second, and detection of real (including unterminated) keys is unchanged. (2) A
  YAML alias bomb ("billion laughs") — a few hundred bytes of nested aliases that
  `normalizeParsedValue` expanded into an exponentially large tree — now fails
  fast against a node budget instead of exhausting memory. Regression tests for
  both in `test/security.test.js`. The review's findings and its "checked, solid"
  list are recorded in [docs/security-review.md](docs/security-review.md); a
  residual limitation (attacker-supplied regexes in custom packs, which Node
  cannot time out) is noted in [SECURITY.md](SECURITY.md).

- **Terraform plan JSON is refused by every command except `flecto plan`.**
  Terraform's `before_sensitive` / `after_sensitive` redaction is applied only by
  `flecto plan`; a plan file is ordinary JSON, so `ci`, `watch`, `compare`,
  `report`, and snapshot writes read it as a plain config tree and printed the
  values Terraform itself refuses to print. `--mask-secrets` was not a backstop —
  it fires on the attribute *name*, and `user_data` does not match. Realistic
  ways to hit it: `flecto ci "**/*.json"`, a committed `tfplan.json`, or
  `.flectorc` `files` patterns that sweep JSON. Those commands now fail with a
  pointer to `flecto plan`, mirroring the guard `flecto plan` already had in the
  other direction. ([#113])

### Added

- **Inline suppressions in JSON** ([#158]). `.json` and `.jsonc` are parsed as
  JSONC, so they carry comments — but `flecto-ignore-next-line` was still skipped
  there, and skipped silently: the directive parsed as an ordinary comment, the
  finding fired anyway, and nothing told the author their suppression had been
  ignored. That is the failure mode inline suppressions exist to avoid, pointed
  the wrong way.

  The JSON resolver reuses the parser's comment stripper rather than recognising
  `//` and block comments a second time — comments are blanked in place, so line
  numbers still line up — and then walks the brace/bracket depth and enclosing
  key stack to the same dotted path the differ reports.

  Anything inside an **array** is refused, as it already is in YAML: an array
  element's diff path is its index or its `--array-id-key` identity depending on
  how the run is configured, so resolving one would suppress the wrong finding
  under the other. Over-suppression is the dangerous direction for a security
  tool, and the refusal is covered per array mode rather than by one happy path.

- **Coverage measurement in CI, focused on the modules where a gap is a security
  question** ([#149]). CI ran `npm test` and `npm run pack:check` and nothing
  else, so "is the plugin-loading path from GHSA-wq8m-fc3q-8m5x covered, and is
  every branch of it covered?" was answered by reading `test/security.test.js`
  and hoping.

  `npm run coverage` runs the suite under `node --test
  --experimental-test-coverage` — a flag, not a dependency — and prints a report
  for `config.js` (plugin resolution), `policy.js` (pack loading), `secrets.js`,
  `encrypted.js`, `pr-comment.js`, and `pr-providers.js` (token handling), worst
  branch coverage first, with the count of branches that never executed.
  Reporting those separately is the point: one repo-wide average is the number
  that hides them.

  **No threshold gates the job.** A number chosen before anyone has read the
  report is arbitrary, and the usual outcome is tests written to satisfy the gate
  rather than to find defects. The report prints in the job log, so reading it
  needs no artifact download. The one thing that *does* fail the job is a focused
  module missing from the report — a renamed module would otherwise drop out of
  the table silently, leaving a report that covers less than it claims to.

  No linter. The style argument is the weak one, the project is consistent
  without it, and a rule set worth having is a separate decision from this one.
  See [security review](docs/security-review.md#knowing-what-has-been-exercised).

- `afterAnyMatches`, a policy matcher that applies a regular expression to the
  elements of an array value. `afterMatches` requires a string, so the edit that
  widens a scalar into a list — `runs-on: ubuntu-latest` →
  `runs-on: [self-hosted, linux]` — was invisible to every value predicate: the
  differ reports it as one `changed` event whose `after` is an array and does not
  descend into a type change, so no per-element leaf exists to match either. The
  scan is flat and array-only: a non-array value never matches, non-string
  elements are skipped, and it does not recurse into nested arrays or objects, so
  what a rule matches stays readable from the rule text. `afterMatches` keeps its
  exact meaning, so no existing pack changes behavior. The `github-actions` pack's
  `github-actions-self-hosted-runner` rule now pairs the two in an `anyOf` and
  covers the fourth `runs-on` shape it previously documented as a limitation.
  ([#159])

- **Merge request comments on GitLab and Bitbucket.** The sticky review comment
  was GitHub-only: `src/pr-comment.js` and both composite actions spoke
  `GITHUB_TOKEN`, `GITHUB_EVENT_PATH`, and the issue-comments API directly, so
  the flagship review experience was unavailable to every team not on GitHub.

  Delivery is now an adapter (`src/pr-providers.js`); everything upstream of it —
  the differ, the policy engine, the envelope, and the rendered markdown body —
  was already provider-agnostic. The host is detected from CI variables and
  `--pr-provider github|gitlab|bitbucket` forces one. All three upsert a single
  sticky comment by marker, skip the write when the body is unchanged, redact
  the token from error text, and leave the exit code to the diff and policy
  result.

  **GitLab's `CI_JOB_TOKEN` cannot post merge request notes.** Flecto does not
  attempt it, because the resulting 401 reads like a broken setup rather than a
  missing permission; it names `FLECTO_GITLAB_TOKEN` and the `api` scope
  instead. See [CI](docs/ci.md#providers). ([#138])

- Inline suppressions: `# flecto-ignore-next-line <rule> — <reason>` on the line
  above a deliberate finding accepts that one finding in place, the companion to
  the baseline's bulk acceptance. **A reason is mandatory** — a directive without
  one is refused with a pointer to the file and line, never silently applied or
  dropped — so a repo does not accumulate unexplained suppressions. It is scoped
  to the next line and the named rule, and resolves to that line's full key path
  (nesting for YAML, section/table for INI/TOML, flat for dotenv), so a
  suppression on one `pool_size` cannot hide an uncommented `pool_size` elsewhere
  in the file. Works in every commented format Flecto parses — YAML, TOML, INI,
  dotenv, and (since [#158]) JSON. Suppressed findings
  are still surfaced — a count by default, the full list with `--show-suppressed`
  — so the gate stays legible. ([#119])

- Adoption baseline for `flecto ci`: `--baseline <file>` gates only on findings
  not already recorded, and `--update-baseline` rewrites the file from the
  current findings. This is how a repo with years of pre-existing config turns on
  enforcement without first fixing everything or silencing rules it still wants
  on new config. A finding is keyed on `(rule id, file, path)` — not its value —
  so an accepted `pool-size-jump` stays accepted as the number drifts, and the
  file does not churn. Recorded findings are suppressed from the gate and the
  output; new ones still fail. The file is diff-friendly (one sorted entry per
  finding, with severity, message, `acceptedAt`, and an optional hand-written
  `reason` that updates preserve). Stale entries — recorded findings that no
  longer occur — are reported so the file shrinks; updating is always explicit,
  never automatic, so a run cannot launder new risk into the accepted set.
  Change-based `--fail-on` triggers still fire, since the baseline accepts policy
  findings, not the diff. ([#118])

- `flecto ci --format sarif` emits SARIF 2.1.0 for upload to GitHub code
  scanning (`github/codeql-action/upload-sarif`). Policy findings render on the
  pull request diff and in the Security tab, with GitHub handling dedup,
  new-vs-existing, and fixed-finding tracking. Each pack rule maps to a
  `reportingDescriptor` (id, short description, pack, level); `severity` maps to
  SARIF `level` (`error`/`warning`/`note`). `--mask-secrets` applies, since a
  SARIF file is uploaded and retained. Results are **file-level** for now —
  Flecto reports a semantic path, not a source line, so each result anchors at
  the top of the file and preserves the full path as a SARIF logical location;
  GitHub still renders and tracks the alert. Recipe and required
  `security-events: write` permission are in [docs/ci.md](docs/ci.md). ([#120])

- `flecto init` now detects Kubernetes manifests and SOPS usage — the two file
  shapes 3.0 was built around — and enables the `kubernetes` and `sops` packs
  accordingly. Detection is content-based: a YAML document must actually carry
  `apiVersion` + `kind` to count as a manifest (a config with a bare `kind:`
  field does not), and SOPS is recognized from a top-level metadata block or a
  `.sops.yaml` creation-rules file. Sniffing is bounded — the repo root plus the
  conventional `k8s/` / `kubernetes/` / `manifests/` / `deploy/` directories, a
  cap on files read, and files over 256 KB skipped — so `init` never turns into
  a full-tree scan. The "detected nothing" generic fallback is unchanged. ([#123])

- **JSON with comments and trailing commas is parsed** ([#152]). `.json` was
  read with bare `JSON.parse`, so a single `//` failed the whole file — and a
  config watcher installed into a JavaScript repository could not read the
  `tsconfig.json`, `.vscode/settings.json`, `jsconfig.json`, or
  `devcontainer.json` sitting next to it. Worse, it failed with a *parse error*
  rather than an unsupported-format skip, so it looked broken rather than out of
  scope.

  Both comment styles and trailing commas are now accepted, and `.jsonc` is a
  recognised extension. No new dependency: comments are blanked in place, one
  space per stripped character, with newlines kept — so byte offsets and line
  numbers in a genuine syntax error still point at the line in your file.

  The strip tracks string state, because the naive version corrupts exactly the
  values config files carry: `{"url": "https://example.com"}` is a URL, not a
  comment. Comments are not preserved on the parsed value; Flecto never rewrites
  config, and a comment-only edit is not a semantic change. See
  [JSON with comments](docs/configuration.md#json-with-comments).

  Inline suppressions followed, in [#158] — a directive written in a file that
  visibly supports comments no longer does nothing.
- **`ci --changed-only`** ([#151]). `ci --format json` emitted an envelope for
  every **scanned** file, not every **changed** one, so the output grew with the
  size of the repository rather than the size of the change. Each envelope
  carries `schema_version`, two UUIDs, an ISO timestamp, and an absolute path —
  on 250 service configs with one file edited, roughly 88% of the output
  described files that did not change.

  For a human that is invisible, since the terminal renderer already prints only
  what changed. It is the machine consumers that pay: webhook sinks, NDJSON
  readers, and any agent handed the JSON.

  | change (250 configs) | default | `--changed-only` | reduction |
  |---|---|---|---|
  | nothing changed | 112.8 KB | 13.3 KB | 88% |
  | one file changed | 113.4 KB | 14.3 KB | 87% |
  | every 10th file changed | 126.8 KB | 37.3 KB | 71% |

  **The evidence that Flecto looked is kept.** An envelope for a scanned but
  unchanged file tells a consumer diffing two runs that a file was *checked and
  clean* rather than *not checked at all*, and dropping it would quietly weaken
  a gate someone relies on. Those files collapse into a single `lifecycle`
  envelope carrying the list of paths, so what is removed is the per-file
  overhead rather than the signal.

  **Off by default**, so `schema_version` stays `2.0` and existing consumers see
  byte-for-byte identical output. A file with policy findings but no changes is
  never collapsed. Settable as `changedOnly` in `.flectorc`. See
  [CI usage](docs/ci.md#--changed-only).

- **`github-actions` policy pack** ([#139]). Workflow YAML is the one config
  file in most repositories where a bad change is a security incident rather
  than an outage, and Flecto already parses it. Eleven declarative rules over
  the CI-takeover shapes: `pull_request_target` added, a new scheduled, manual,
  or reusable-workflow trigger, the `permissions` block removed or widened to
  `write-all` or to `write` on one scope, an action referenced by mutable tag
  instead of a commit SHA, a checkout of the pull-request head, `secrets.*`
  interpolated into `run:`, and a job moved to a self-hosted runner. Enabled by
  `flecto init` when `.github/workflows/` exists. No engine change — the pack
  auto-registers from `src/packs/`.

  It reports **what the pull request changed**, not what the workflow already
  contained; `actionlint` and `zizmor` already lint the state well. Two limits
  are documented rather than papered over: severity cannot depend on the
  trigger, because a rule sees one change event and cannot consult the rest of
  the document, and `runs-on` changing from a string to a list produces one
  event whose value is an array, which no matcher inspects. Every rule carries
  its reasoning in [policy packs](docs/policy-packs.md#github-actions-workflows),
  and four fixtures pin the boundary — including one asserting **zero** findings
  for changes that only look risky.

- **Context-savings measurement in the benchmark harness.** Section 5 of
  `npm run bench` reports the size of the semantic diff against the size of the
  config it describes, in bytes, at three mutation rates plus a single-file
  crossover table. Published in [performance](docs/performance.md#context-savings).

  The result is more qualified than the claim it was written to check. A sparse
  change in a large file is 50x to 1270x cheaper to read as a diff than as the
  file, and the advantage compounds because a change event plus its envelope
  costs a fixed ~600 bytes while the file grows. But a *dense* change is not
  cheaper at all — at roughly a quarter of a file's keys the payload runs about
  3x the size of the files it covers — and `ci --format json` currently emits an
  envelope for every **scanned** file rather than every changed one, so with one
  file changed out of 250 roughly 98% of the output is boilerplate for files that
  did not change. ([#137])

### Changed
- The 3.0 integrations were verified against the real tools they integrate with,
  not only fixtures ([#122]). The HTML report was opened in a real browser — both
  themes render with no JS errors, and the filter, expand/collapse, and
  disclosure triangle work. The encrypted-file path is now tested against output
  from the real `age` binary (`test/fixtures/encrypted-real/`), confirming a real
  age file is detected and never leaks ciphertext through a diff. The
  `flecto-pr-risk` Action was statically reviewed (no runner here to execute a
  live PR) and its flagged mechanics are correct. What was verified, and what
  still needs a real runner / `terraform` / `sops`, is recorded in
  [docs/integration-verification.md](docs/integration-verification.md) — which
  also notes that `flecto report` has no `--mask-secrets` yet, so it renders
  secret values in the clear (a follow-up). ([#122])

- **CI runs on Windows and macOS** ([#148]). The matrix varied the Node version
  and nothing else, so every job ran on `ubuntu-latest` — for a tool whose
  primary local mode is watching files by glob, the two platforms where that
  behavior differs had never been tested. Linux keeps the full Node matrix;
  Windows and macOS run one version each, since what they add is the operating
  system rather than the runtime.

- **Fuzzing for the boundary an untrusted pull request controls** ([#150]).
  `flecto ci` runs on a pull request, and everything it reads there is
  attacker-supplied: the config files, their names, `.flectorc`, and the regexes
  inside a policy pack the same pull request can add. GHSA-wq8m-fc3q-8m5x came
  out of that surface, and the two DoS vectors fixed after it were found by hand
  — which finds what someone thought to look for.

  `npm run fuzz` runs eleven structure-aware targets over it: `parseContent` per
  format, `diffTrees`, `expandChangeSubtrees`, Flecto's own regexes in
  `secrets.js` and `encrypted.js`, and pack loading and evaluation. The shared
  invariant is that each either succeeds or throws a clean `Error` — never hangs,
  never exhausts memory, never returns a prototype-polluted object.

  **No fuzzing dependency.** The inputs are config text, trees, and regex sources
  rather than binary protocols, so the generators are hand-written over a seeded
  PRNG in `test/fuzz/`. That is also what makes a case `(target, seed, index)`
  and nothing else, so `--case N` replays one case without walking the N-1 before
  it.

  **The time budget is enforced from outside the process.** A hang cannot be
  observed from inside the process that hung, so cases run in a child that writes
  its case index before running the case, and the driver kills the child when the
  heartbeat stops. A failing input is then shrunk — each candidate in its own
  child, so a candidate that hangs shrinks like any other failure.

  **A finding becomes a regression test by moving one file.** The minimized input
  lands in `test/fuzz/findings/`; moving it to `test/fixtures/fuzz/` is the whole
  procedure, because `test/fuzz-regressions.test.js` replays everything there as
  part of `npm test`. The corpus ships seeded with the already-fixed vectors from
  the security review record.

  Scheduled nightly, never on a pull request — a fuzz run is a wall-clock budget
  against a random seed, and gating a merge on one is a flaky merge gate — and it
  files nothing automatically, because a finding on this boundary may be
  exploitable rather than merely a hang and those go private per `SECURITY.md`.

### Fixed

- **"No snapshot history" no longer renders as "no drift"** ([#141]).
  `.flecto-snapshots/` lives in the working directory and is not committed, so on
  an ephemeral CI runner it is empty on every run — and the drift commands read
  that emptiness as an all-clear. For a tool whose job is making risk visible,
  rendering a clean result from a missing input is the worst failure available.

  - `flecto watch --diff` exited **0** when no target had a snapshot: nothing
    was compared, and the caller was told the files match their baseline. It now
    errors, and a run where only *some* targets lack a snapshot reports how many
    were skipped instead of quietly diffing the rest.
  - `flecto history` printed `0 changes` for the first snapshot of a file — a
    result that was never computed. First snapshots now read as
    `baseline (no earlier snapshot to compare against)`, and a listing with no
    comparisons in it says so.
  - `flecto report` said "No semantic changes from the previous snapshot" on
    cards that had no previous snapshot. Those now name themselves as first
    snapshots, the summary gains a **Comparisons** tile beside **Changes**, and a
    report in which nothing was compared carries a banner saying so above the
    fold.
  - `flecto ci` already failed closed on a missing baseline, but did it with a
    raw `ENOENT` on a hashed filename. The error now names both ways out —
    save a snapshot, or pass `--snapshot-ref <git-ref>`.

  The shared snapshot store the issue also asks for is not part of this change;
  what is fixed here is every consumer's answer when the history is empty.

- **Symlinked targets could read files from outside the repository** ([#121]).
  A pull request adding a config file that is a symlink out of the checkout had
  that file parsed and its **values** emitted — into the job log, the JSON
  envelope, and the `--format pr-comment` markdown that `--pr-comment-post`
  writes to a comment on the pull request. The attacker never controls the
  linked-to file, which is what makes it worth reading: on a CI runner that
  includes `~/.npmrc`, `~/.docker/config.json`, and `~/.aws/credentials` — which
  is INI, and parses perfectly. Opening a pull request is the whole attack.

  Every resolved target, and `.flecto-snapshots/` before a snapshot is written,
  is now checked for escape rather than for location, so the legitimate cases are
  untouched: a link that stays inside the project still resolves, and a path
  *named* from outside the project (`flecto compare /a.yaml /b.yaml`) is operator
  intent. Only a path inside the project that resolves out of it is refused —
  loudly, naming `FLECTO_ALLOW_SYMLINK_TARGETS=1` for a checkout that links
  config in from a sibling directory on purpose.

- **Prototype pollution in the INI parser** ([#121]). A `.ini` file containing a
  `[__proto__]` section wrote every key in that section onto `Object.prototype`
  for the rest of the process: `parseIni` looked the section up as
  `out[section]`, which resolves to `Object.prototype` for that name — and
  `Object.prototype` passes `isPlainObject`, because its own prototype is
  `null`, so the existing guard did not catch it.

  The blast radius went past the attacker's own file. `severityRemap[rule.id]`
  is a plain-object lookup, so `dangerous-toggle-enabled=off` under
  `[__proto__]` silenced that rule for **every file in the same run**, turning a
  failing `flecto ci --fail-on error` green. Config file contents are
  attacker-controlled on a pull request, which is the case `flecto ci` exists
  to run in.

  Sections are now read with `Object.hasOwn` and every key written with
  `Object.defineProperty`, so a reserved name is an ordinary own key holding
  ordinary data — and stays *visible* in the diff, rather than being dropped.
  Two same-class sites were hardened alongside it, neither exploitable: the
  masking walk in `src/renderer.js` and the copy loops in `src/encrypted.js`
  moved a `__proto__` subtree onto the result's prototype, dropping the key from
  the output instead of rendering it. Both now rebuild with
  `Object.fromEntries`.

  Found by the fuzz harness added in [#150] on its first full-length run.

- **A `flecto-ignore-next-line` that resolves to nothing now says so** ([#158]).
  A directive on an array element, in a multi-document YAML file, or in a file
  type with no comment syntax at all was accepted, resolved to no path, matched
  nothing, and produced no output — the operator believed a finding was accepted
  and had no way to learn otherwise. Every such directive now warns on stderr,
  naming the file, the line, and `--baseline` as the way to accept the finding.

  A warning rather than an error, deliberately: the case already fails closed,
  because the finding the directive meant to accept still fires and still gates
  the build. Failing it a second time adds nothing the first failure did not
  already say. What was missing was the signal, not the gate. (The
  mandatory-reason check stays a hard error — there, a suppression *would* have
  hidden a finding, with no justification recorded.)

- Adding a second YAML document beside an existing one no longer re-paths the
  whole file. A lone Kubernetes-shaped document (`apiVersion` + `kind` +
  `metadata.name`) is now keyed by identity — `kind/namespace/name` — exactly as
  it is inside a multi-document file, so a `Service` added next to a `Deployment`
  reads as one addition instead of reporting the untouched Deployment as removed
  and re-added. Ordinary single-document YAML (anything without both
  `apiVersion` and `kind`) is unchanged. ([#124])

  **Migration:** paths for a *single*-document manifest change from bare
  (`spec.replicas`) to identity-prefixed (`Deployment/prod/api.spec.replicas`).
  Snapshots and CI baselines taken of a single manifest before this release will
  show one-time churn on the next diff; `--ignore` entries and custom pack path
  regexes written against the bare paths need the prefix. Multi-document files
  and non-manifest config are unaffected.

- `flecto policies test` now resolves packs installed by `flecto policies add`.
  The harness searched only the fixture directory's `policies/`, while
  `policies add` writes to the invoking project's — so the two commands added in
  the same release did not compose. A fixture's own `policies/` still wins, so
  self-contained fixtures are unaffected; the project is a fallback. The
  "unknown pack" error now names every directory it searched instead of
  suggesting a path that already existed. ([#114])

- **`--snapshot-ref <git-ref>` no longer fails on Windows** ([#148]). The
  repository-relative path is derived by comparing `git rev-parse
  --show-toplevel` against the file's own path, and Windows spells one directory
  two ways: git reports the long form, while `os.tmpdir()` and many shells hand
  Flecto the 8.3 short form (`C:\Users\RUNNER~1\...`). Node's JS `realpathSync`
  reconciles neither, so the two compared as different directories and the
  computed relative path climbed out of the repository — `git show` then failed
  on a file that was plainly tracked. Canonicalization now prefers
  `realpathSync.native`, which asks the OS for the final path and so resolves
  short names and normalizes case. Linux and macOS are unaffected: the two calls
  agree for any path that exists. Found by the new Windows runner.

- **Glob patterns written with Windows separators now match** ([#148]).
  `resolveFiles` passed user patterns straight to `fast-glob`, which requires
  POSIX separators and reads `\\` as an escape character — so on Windows
  `config\\*.yaml` asked for a file literally named `config*.yaml`, matched
  nothing, and reported `No files matched`, blaming the user for a platform bug.
  Since PowerShell and cmd tab-completion produce backslash paths, that was the
  default way a Windows user would invoke Flecto.

  Patterns are now rewritten to POSIX separators **on Windows only** — on Linux
  and macOS a backslash is a legal filename character and a meaningful glob
  escape, so rewriting there would break patterns that work today. `exclude`
  patterns get the same rewrite, since an exclude that silently stops excluding
  widens what Flecto reports on. Resolved paths stay native.
- **`ci --format json` no longer truncates at 64 KB through a pipe** ([#155]).
  Output was printed with `console.log` and followed immediately by
  `process.exit()`, which does not flush a pending write — and Node writes to a
  pipe asynchronously. Everything past the 64 KB pipe buffer was dropped, and
  the command still exited with its normal status.

  Redirecting to a file hid it, because Node writes to a file descriptor
  synchronously. It appeared only through a pipe — which is how every consumer
  that matters reads it: `| jq`, `$(...)` capture, and any CI harness collecting
  stdout.

  A truncated envelope stream that exits normally is the worst shape for a
  consumer: it reads as a clean run over fewer files rather than as a failure.
  With `ndjson` it is quieter still, since every line before the cut is valid
  JSON, so a line-by-line reader consumes a clean prefix and never learns the
  rest existed.

  Affected `ci`, `plan`, and `diff`/`compare` on `--format json`, `ndjson`,
  `sarif`, and `github-annotations`. A truncated SARIF document is rejected
  outright by `upload-sarif`, but only after the gate has already reported
  success. `--format pr-comment` was never affected — its body is capped at
  60,000 characters to fit GitHub's comment limit, which lands under one pipe
  buffer.

## [3.0.1] - 2026-08-07

### Security

- **Policy plugins declared in `.flectorc` are no longer loaded**
  ([GHSA-wq8m-fc3q-8m5x], critical). A pull request that added a `.flectorc`
  with a `plugins` entry achieved **arbitrary code execution on the CI runner** —
  `flecto ci` is what teams run on pull requests, and it honoured the attacker's
  config with no opt-in, no allowlist, and no path containment. The attacker's
  code ran with whatever the workflow exposed, including `GITHUB_TOKEN`, and the
  path was not contained, so `../../../../tmp/x.mjs` loaded a module from
  anywhere on disk.

  Plugins now load only from an explicit `--plugins` flag. If a config file is
  genuinely trusted, set `FLECTO_ALLOW_RC_PLUGINS=1`; even then an rc-declared
  plugin must live inside the working directory. Flecto **fails loudly** rather
  than skipping the plugin silently, because a policy plugin that stopped running
  without saying so would quietly weaken a gate the operator believes is
  enforced.

  Policy *packs* are declarative and were never affected. `--plugins` is
  unchanged, including paths outside the project, since the flag is operator
  intent rather than attacker input.

  **If you run Flecto on untrusted pull requests, upgrade.** If you rely on
  `plugins` in `.flectorc`, move it to `--plugins` or set the opt-in.

  The trust boundary is now documented in [plugin authoring](docs/plugins.md);
  it previously was not stated anywhere.


## [3.0.0] - 2026-08-06

### Migration notes

Flecto 3.0.0 is additive in surface — no command, flag, or envelope field was
removed, exit codes are unchanged, and `schema_version` is still `2.0`. Two
behavior changes can turn a green 2.1.0 pipeline red, so read these first.

**1. The `default` policy pack catches more.** Value-pattern secret detection
and the SOPS decryption rules were added to `default`, so a credential-shaped
value under an innocuous key name — or a secret committed in the clear — is now
an `error`. A pipeline using `--fail-on policy` can fail on config that passed
in 2.1.0:

```
flecto ci config.yaml --fail-on policy,error
#  2.1.0 -> exit 0        3.0.0 -> exit 1
```

That is the intended behavior, but it is worth a dry run before upgrading CI.
To keep the 2.1.0 rule set while you triage, name the packs explicitly and
silence the new rules with `severityRemap`:

```json
{ "profiles": { "ci": { "severityRemap": {
  "secret-value-detected": "off",
  "sops-file-decrypted": "off",
  "sops-value-decrypted": "off"
} } } }
```

**2. Unknown `--fail-on` triggers are now an error.** A typo previously matched
nothing and the run exited `0`, so the gate was silently absent:

```
flecto ci config.yaml --fail-on "polciy,eror"
#  2.1.0 -> exit 0, ignored        3.0.0 -> exit 1, "unknown triggers: polciy, eror"
```

Any pipeline carrying a typo will go red on upgrade. That is the bug being
fixed — those runs were never actually gated — but the failure is new.

**Also worth knowing, unlikely to break a build:**

- **Multi-document YAML now parses** instead of failing the file. Paths inside
  such a file are prefixed with the document identity (`Deployment/prod/api.…`),
  so `--ignore` entries and custom pack path regexes written against
  single-document paths will not match. Single-document files are unchanged.
- **Encrypted files no longer emit ciphertext to machine consumers.** 2.1.0 put
  `ENC[AES256_GCM,data:…]` in the diff; 3.0.0 emits sentinels. Anything parsing
  the JSON/NDJSON envelope for SOPS files needs updating.
- **`flecto init` no longer overwrites an existing config.** 2.1.0 silently
  regenerated `.flectorc.json`, destroying edits. Both still exit `0`, so a
  script relying on regeneration now gets a no-op.
- **`--mask-secrets` masks more than before** — value-shaped detection and
  nested values, not only top-level sensitive key names.

### Added

- A test that every runtime dependency's `engines.node` is satisfiable by the
  Node version Flecto itself declares, plus a check that the CI matrix actually
  exercises that floor. This class of bug has now happened twice ([#22], and
  chalk 6 requiring Node >=22 in [#104]) and CI could not catch it: `engines` is
  advisory, so the Node 20 job passes while npm warns users with `EBADENGINE`.
  The check reads each manifest off disk rather than through `require()`,
  because a package whose `exports` map hides `./package.json` — chalk 6 is
  exactly that — would otherwise be skipped silently. `chalk` majors are held in
  Dependabot alongside `commander` and `js-yaml`. ([#104])
- Pre-merge review of rendered Kubernetes manifests, and a `kubernetes` policy
  pack to gate it. ArgoCD, Flux, and `helm diff` compare a cluster to the
  repository; this compares the manifests a pull request *would* produce against
  the ones the merge target produces, before `helm upgrade` runs. The workflow
  needs no new command and no new dependency: render both sides to plain
  multi-document YAML with whatever you already use — `helm template`,
  `kustomize build`, `kubectl kustomize`, `jsonnet`, `cdk8s` — and diff them with
  `flecto compare base.yaml head.yaml --policies kubernetes`. Repositories that
  commit their rendered output can use `flecto ci manifests/prod.yaml
  --snapshot-ref origin/main` instead and render once. **Flecto never invokes
  `helm` or `kustomize`**; neither is a dependency and neither has to exist on
  the runner, which is what keeps the renderer your choice. The pack carries ten
  rules for changes that are risky at review time: `privileged`, host
  namespaces, weakened `runAsNonRoot`, `allowPrivilegeEscalation`, `SYS_ADMIN` /
  `NET_ADMIN` / `ALL` capabilities, images that resolve to `:latest`,
  `imagePullPolicy` moving to `Always`, replica jumps, removed resource limits,
  and Services becoming `LoadBalancer` or `NodePort`. Thresholds are tuned so
  routine work stays quiet — a replica jump needs both a 3× multiple and an
  increase of at least 3, so `1 → 2` does not fire. Policy packs also gained an
  optional pack-level `expandSubtrees`, which expands added and removed subtrees
  into the leaf changes they imply before rules run; without it a brand-new
  `Service` document is a single change carrying the whole manifest, and a rule
  anchored at `spec.type` never sees inside it. It is opt-in per pack and off by
  default, so every existing pack behaves exactly as before. ([#76])
- SOPS- and age-aware diffing, structural and **without ever decrypting**.
  Encrypted files were previously the ones Flecto helped with least: skipped, or
  read as ordinary YAML with ciphertext blobs filling the diff. They are now
  detected from their **contents** — a SOPS metadata block (a `sops` map with a
  version plus a MAC, a modification stamp, or a key group; also the flat
  `sops_*` form used for dotenv and INI), or a recognized ciphertext container
  (`ENC[AES256_GCM,…]`, an armored age blob, an armored PGP message). Filenames
  are only a hint: teams commit fully encrypted `values.prod.yaml`, and
  `.sops.yaml` is a *plaintext* creation-rules config. A config that merely pins
  `sops.version` is not mistaken for an encrypted file. `.age` files, and any
  file that is one armored blob, are now supported as a single opaque value.
  Every ciphertext-bearing value is replaced **in the parser** with an opaque
  `<encrypted:SCHEME:DIGEST>` sentinel, so no diff, snapshot, webhook payload,
  PR comment, or HTML report can carry ciphertext — there is no code path that
  produces any, with or without `--mask-secrets`. Human output collapses it
  further, to `~ db.password: <encrypted value changed>`. What you get instead
  is the structure: keys added and removed, which encrypted values moved, the
  `sops` metadata block, and — the useful part — the recipient list. Public
  identifiers stay visible (age recipient, PGP fingerprint, KMS ARN) while the
  data key sealed to each is redacted, and the key groups are re-keyed by
  recipient identity so a recipient inserted at the front reads as one addition
  rather than "every recipient changed". Two synthetic paths carry what a
  key-by-key walk cannot express: `<encryption>` when a file gains or loses
  encryption, and `<encryption.mac>` when the MAC moves while every value it
  covers stays put. Both respect `--ignore` like any other path. A value that
  stopped being encrypted is reported as changed with the new value withheld —
  the event is that it was exposed, and a CI log should not widen that. A new
  built-in `sops` policy pack covers recipient added (`error`), recipient
  removed (`warn`), a lone MAC change (`warn`), a file that became encrypted
  (`info`), and `.sops.yaml` creation-rule recipient changes (`warn`); the
  `default` pack gains the two that catch a secret committed in the clear,
  `sops-file-decrypted` and `sops-value-decrypted`, both `error`. Flecto never
  shells out to `sops`, `age`, or `gpg`, never reads a key file, agent socket,
  or KMS credential, and has no flag that turns decryption on. Unencrypted files
  are untouched: a tree with nothing to redact comes back from the encryption
  pass as the same object, and a diff between two of them returns the very array
  it always did. ([#77])
- A second bundled composite Action, `flecto-pr-risk`, that packages the pull
  request risk comment as a one-line adoption: `uses:` it after
  `actions/checkout` and the defaults do the rest (`format: pr-comment`,
  posting on, `fail-on: policy,error`, secret masking on, the workflow token).
  It resolves the baseline from the pull request instead of `HEAD~1`, which is
  the wrong commit on a PR — `github.event.pull_request.base.sha`, refined to
  the merge base with `HEAD` when the checkout carries enough history. A
  missing base commit is fetched if it can be; when it still cannot be resolved
  the job fails with a message naming `fetch-depth: 0`, rather than reporting
  "no changes" and letting a risky edit through. Posting degrades instead of
  breaking: a fork's read-only token, a missing `pull-requests: write`, or an
  empty `github-token` produce a workflow warning and a report in the log,
  never a failed check — the exit code stays with the diff and policy result.
  `flecto-version` pins the CLI without forking the Action. The existing
  `flecto-ci` Action is untouched, inputs and defaults included, and is now
  covered by tests that parse both committed `action.yml` files. ([#74])
- `flecto report [files...]`: a static HTML drift report rendered from the local
  snapshot history `flecto history` already reads, written to
  `--output` (default `flecto-report.html`). The page carries a per-file
  timeline — each snapshot with its UTC timestamp, the snapshot it is measured
  against, its semantic changes, and the policy findings those changes produced
  — plus a summary and every finding grouped by severity. `--limit`,
  `--profile`, `--ignore`, `--policies`, `--plugins`, and the array-identity
  flags resolve through the same effective-options path as every other command,
  so a report matches what `flecto history` and `flecto watch --diff` report.
  The file is **fully self-contained**: inline CSS, one small inline script for
  filtering and collapsing, and nothing else — no fonts, no images, no CDN
  scripts, no analytics, and no network access when it is opened. It follows the
  viewer's light or dark theme, is responsive, and prints. Every config value,
  path, and message is HTML-escaped, so a value containing markup renders as
  text rather than as part of the page. `--mask-secrets` (flag or profile)
  applies the same key-name and value-pattern redaction used elsewhere, and also
  redacts policy messages that interpolate values — a report is a shareable
  artifact, so a leak there is worse than one in a terminal. With no snapshots
  it prints the same guidance `flecto history` does and writes no file. ([#75])
- A convention for distributing policy packs, plus `flecto policies add <name>`
  to install one. A community pack is an npm package named `flecto-pack-<id>`
  (or `@scope/flecto-pack-<id>`) with a `flecto-pack.json`, `flecto-pack.yaml`,
  or `flecto-pack.yml` at its root — no build step, no entry point, no code. A
  package that builds its pack elsewhere can point at it with a `"flecto"` field
  in its package.json (`{ "pack": "dist/pack.json" }`, or the bare path).
  `flecto policies add` takes either the pack id or the full package name,
  resolves the already-installed package from `node_modules`, validates it with
  the same validator that runs at evaluation time, and writes it to
  `policies/<id>.json` so the existing resolution order picks it up unchanged. A
  malformed third-party pack is rejected at add time rather than failing later
  during evaluation, and an existing local pack is never overwritten without
  `--force`. Nothing from the package is imported or executed: only the
  declarative pack file is read, JavaScript shipped in a pack package is ignored
  (and reported), and a `"flecto"` field pointing at a `.js` file is rejected.
  Plugins, which do run code, are deliberately out of scope for this command.
  `flecto policies list` now reports the originating npm package for packs
  installed this way, tracked in `policies/.flecto-packs.json`; hand-written
  local packs list exactly as before. ([#71])
- Value-pattern secret detection. Secrets are now found by what the value looks
  like, not only by the key name: known token formats (AWS `AKIA…`/`ASIA…`,
  GitHub `ghp_…`/`gho_…`/`ghu_…`/`ghs_…`/`ghr_…`, Slack `xox[abprs]-…`, Google
  `AIza…`, Stripe `sk_live_…`/`rk_live_…`, JWTs, PEM private-key blocks, and
  credentials embedded in a `scheme://user:password@host` URL) plus a
  conservative high-entropy fallback for opaque strings. The same detection
  drives `--mask-secrets` redaction and the new `secret-value-detected` rule in
  the built-in `default` and `strict-prod` packs, so a credential under a boring
  key such as `db.connstr` is both flagged and masked. Packs can use it directly
  through the new `afterLooksSecret` / `beforeLooksSecret` predicates. Key-name
  detection is unchanged. ([#66])
- Native Slack, Discord, and Microsoft Teams alert payloads:
  `flecto watch --webhook-format <flecto|slack|discord|teams|auto>` (or
  `webhookFormat` in `.flectorc`). The existing webhook path is reused as-is —
  headers, `--webhook-timeout`, `--webhook-retries`, `--delivery-mode`, and
  `--on-alert-failure` all behave identically; only the request body changes, so
  no receiver of your own is needed. Slack gets Block Kit `blocks` with an
  mrkdwn `text` fallback, Discord an embed colored by the highest policy
  severity, Teams a MessageCard. Long change sets truncate to `… +N more`
  within each service's documented limits (Slack 3000 chars per section, Discord
  4096 per embed description, Teams 28 KB per message). `auto` detects the
  format from the webhook host (`hooks.slack.com`, `discord.com/api/webhooks`,
  `*.office.com`) and is opt-in: the default remains `flecto`, which posts the
  raw envelope byte-for-byte as before. `--mask-secrets-webhooks` applies to
  chat payloads too. ([#68])
- `flecto ci --format pr-comment`: a markdown risk summary for pull requests —
  change counts, policy findings grouped by severity with file and path, and the
  per-file change list, collapsed into a `<details>` block past ten changes.
  The body opens with a hidden `<!-- flecto:pr-comment -->` marker, so posting
  updates the one comment Flecto already left instead of adding a new one per
  push; an unchanged report skips the write entirely. Rendering to stdout is the
  default and never touches the network. Posting requires **both** the explicit
  `--pr-comment-post` opt-in and a complete GitHub pull request context
  (`GITHUB_TOKEN`, `GITHUB_REPOSITORY`, and a PR number from `GITHUB_REF` or
  `GITHUB_EVENT_PATH`); `GH_TOKEN` is ignored so a local `gh auth login` cannot
  turn a laptop run into a comment. Delivery problems warn on stderr and leave
  the exit code to the diff and policy result, and the token is never printed.
  The bundled `flecto-ci` Action exposes this as the opt-in `pr-comment-post`
  and `github-token` inputs. ([#67])
- Multi-document YAML support (`---`-separated), the usual shape of a Kubernetes
  manifest. Previously such a file failed to parse. Each document is diffed
  under its own key: `kind/name` for Kubernetes-shaped documents (namespaced
  resources include the namespace), then a top-level `id` or `name`, falling
  back to the document index when no stable identity is available — so a
  document inserted at the top of a file no longer renumbers every other path.
  Empty documents (a leading or trailing `---`, or a template that rendered
  nothing) are dropped. Single-document files are unchanged: they still parse to
  the document itself, with identical diff paths. ([#69])
- Stack-aware `flecto init`: the generated `.flectorc.json` now pre-selects
  policy packs and file patterns from signals in the working directory —
  `docker-compose.yml` / `compose.yaml` enables the `compose` pack and watches
  the compose file, `package.json` enables `node-runtime`, and `config/` plus
  `.env` files shape the `files` patterns. Terraform files are reported as
  context only, since no `terraform` pack ships yet and `.tf` is not a parseable
  format. `init` prints what it detected and why, and falls back to the previous
  generic starter config when nothing is found. ([#72])
- `flecto compare <fileA> <fileB>`: run the differ and policy engine across two
  different files, for environment skew ("works in staging, fails in prod")
  rather than drift in one file over time. `fileA` is the baseline, so `+` is
  present only in `fileB` and `-` only in `fileA`. The two files need not share
  a format — `config/prod.yaml` against `config/prod.json` works, since every
  supported format parses to a plain tree. Respects `--profile`, `--ignore`,
  `--policies`, `--plugins`, `--array-id-key`, `--no-array-id`,
  `--array-ignore-order`, and `--mask-secrets` exactly as `ci` does, and adds
  `--fail-on` with the same triggers (defaulting to
  `changed,added,removed,policy,error`, since environments that should match
  ought to match on added and removed keys too). Output defaults to the
  human-readable renderer; `--format json|ndjson|github-annotations` emits the
  same envelopes and result shape as `ci`, plus a `baseline` field naming
  `fileA`. Exit code is `0` when the files match under the active fail triggers,
  `1` otherwise. ([#70])
- A reproducible large-repo benchmark harness (`npm run bench`) and the findings
  it produced in [docs/performance.md](docs/performance.md). The harness
  generates a synthetic repo at 50/250/1000 config files — including deeply
  nested trees and files with 5,000-entry arrays — snapshots it, mutates it, and
  then measures `flecto ci` end to end while attributing time across glob
  discovery, snapshot load, parse, diff, and policy evaluation. It uses
  `node:perf_hooks` only, adds no dependency, never runs during `npm test`, and
  is excluded from the published package. Developer tooling: nothing in `src/`
  or the CLI depends on it. ([#78])
- `flecto plan <planFiles...>`: diff Terraform plan JSON (`terraform show
  -json`) with the same differ, envelope, and policy engine every other command
  uses. Flecto never runs the `terraform` binary — it only reads the JSON you
  hand it. Paths are keyed by the resource address
  (`aws_security_group.web.ingress[0].cidr_blocks[0]`), and every resource also
  gets a synthetic `#action` attribute so resource-level rules can match one
  event instead of one per attribute: `create` reports as `added`, `delete` as
  `removed`, `update` as `changed`, and — deliberately — a `replace`
  (destroy-and-recreate, in either action ordering) also reports as `removed`
  carrying the value `"replace"`, so `--fail-on removed` catches every replace
  with no policy pack loaded, and the note names the attribute that forced it
  (`(forced by: engine_version)`). Values Terraform cannot resolve until apply
  (`after_unknown`) render as `(known after apply)`, never `null`, except on a
  pure create, where an all-computed attribute is dropped rather than listed.
  Values Terraform marks sensitive are replaced with `(sensitive value)`
  unconditionally — before the policy engine, the envelope, or any formatter
  sees them — independent of `--mask-secrets`; that flag adds Flecto's own
  value-shaped detection on top, for credentials Terraform did not mark.
  `--format human|json|ndjson|github-annotations|pr-comment`, `--ignore`,
  `--policies` (default `terraform`), `--plugins`, and `--fail-on` (default
  `error`, not `changed` — a plan is supposed to contain changes) all work as
  they do elsewhere. Ships with a new `terraform` policy pack, loaded by
  default: a resource replaced or a stateful resource destroyed, security-group
  ingress opened to `0.0.0.0/0` / `::/0`, an IAM policy granting a wildcard
  `Action`/`Resource`, an S3 public-access-block disabled or a public ACL, an
  instance-size change, a capacity setting jumping 2x or more, any
  Terraform-sensitive value changing, and a credential-shaped value Terraform
  did not mark sensitive. See [docs/terraform.md](docs/terraform.md). ([#73])

### Changed

- `flecto init` no longer claims to have initialized a config when one already
  exists. It now checks every `.flectorc` candidate — not just
  `.flectorc.json` — and warns that the existing file was left unchanged instead
  of writing a second config that `loadRcConfig` would shadow. ([#72])
- Policy packs are now cached across a run instead of being re-resolved,
  re-parsed, and re-validated on every file (`ci`) or every change event
  (`watch`). The cache key is the working directory, the resolved pack path,
  and that file's mtime, so a `policies/<id>.json` edited mid-`watch` is picked
  up on the very next change event rather than served stale — watch mode's
  fail-closed behavior on a bad pack edit is unchanged, and per-profile
  `severityRemap` still applies after the cache, so one profile's remap can
  never leak into another's findings. `matchClause()` also compiles each
  rule's `match.path` and `afterMatches` regular expressions once at pack-load
  time instead of once per change event. Measured with `npm run bench`: the
  policy phase of the in-process pipeline at 1,000 files drops by roughly 60%
  (median across two 15-run sessions: ~38 ms to ~15 ms); end-to-end `flecto ci`
  wall time improves more modestly and closer to the harness's documented ±10%
  run-to-run noise. See [docs/performance.md](docs/performance.md).
  ([#92], [#93]) ([#108])

### Fixed

- **SOPS protections no longer disengage on multi-document YAML.** Multi-document
  files ([#69]) wrap each document in a synthetic identity-keyed object, so a
  `sops` metadata block sits one level below the root — and `encryptionState` /
  `normalizeEncrypted` looked only at the root. Every SOPS protection silently
  switched off on exactly the file shape Kubernetes secrets ship in: the
  plaintext of a value that had just been decrypted was printed verbatim (with
  `--mask-secrets` on as well as off), no `sops` or `default` pack rule could
  fire, and a recipient inserted at the front of a document's key list read as
  "every recipient changed". A pull request that added an attacker's decryption
  key *and* committed a secret in the clear passed `--fail-on policy,error`
  while printing the secret into the CI log. Encryption state is now determined
  per document, `sops` pack rules match a document-prefixed path, and recipient
  groups inside a document are re-keyed by identity exactly as they are at the
  root. Ciphertext itself never leaked — `redactCiphertext` always walked the
  whole tree — and single-document behaviour is byte-for-byte unchanged.
  ([#109])
- **`--mask-secrets` no longer masks every value in a document whose resource
  name looks secret-shaped.** Secret-name matching ran against the whole diff
  path, and a multi-document path begins with the document's identity, so any
  resource whose kind or name contained `secret`, `token`, `password`,
  `api_key`, `private_key`, or `credential` — every `kind: Secret`, and any
  Deployment called something like `token-service` — had all of its values
  replaced by `***`, numbers and booleans included. A reviewer could not see
  that `replicas` went 2 → 9 or that `privileged` went false → true, and policy
  messages interpolating those values degraded to nonsense. The parser now
  records the keys it invented for a multi-document file and the renderers match
  secret names against the path *below* that prefix: a resource name is user
  data and never participates. Genuinely sensitive keys inside a document —
  `data.password`, `stringData.token` — are masked exactly as before. Snapshots
  of multi-document files record their document keys so `flecto report` and
  `flecto history` mask correctly too; snapshots of ordinary files are
  unchanged. ([#110])
- Policy finding messages no longer bypass secret masking. `evaluatePolicies`
  runs on unmasked events, so a pack rule whose `messageTemplate` interpolates
  `{before}` / `{after}` could print a credential that `--mask-secrets` had
  redacted from `changes` — across the terminal, webhooks, CI JSON, GitHub
  annotations, and the PR comment. Interpolated values are now masked with the
  same path-aware logic as change events. ([#88])
- **Unknown `--fail-on` triggers are rejected instead of silently ignored.** A
  typo such as `--fail-on polciy,eror` previously matched nothing, so the run
  exited `0` with a real diff present and the CI gate was effectively absent.
  Unknown triggers now fail with the list of valid ones. ([#97])
- YAML and TOML scalars are normalized to a JSON-safe tree before they reach
  snapshots, the differ, or renderers — dates, BigInts, non-finite numbers, and
  objects carrying a `toJSON()`. Previously these could diff or serialize
  inconsistently depending on which parser produced them. Existing snapshots
  are unaffected: `JSON.stringify` already wrote these as strings, so this makes
  the in-memory tree match what was always on disk. ([#94])
- Top-level `include` patterns are merged with `files` instead of being dropped
  whenever `files` was also present in `.flectorc`. ([#95])
- `--on-alert-failure exit` now terminates watch mode. It reported the failure
  but left the watcher running, so a build depending on it to stop never did.
  ([#96])
- `flecto watch` no longer misses changes when a file's valid JSON root is
  `null`. The baseline was treated as absent rather than as the value `null`,
  so the first real change after it went unreported. ([#98])
- `flecto watch --snapshot` no longer degrades quadratically with the number of
  tracked files. Deciding whether a file already had snapshot history listed the
  whole `.flecto-snapshots/` directory once per file — and compiled a regular
  expression once per directory entry — so re-snapshotting a repo cost N
  listings of O(N) entries. The directory is now listed once per run. Measured
  on 1,000 tracked files, re-snapshotting went from 2,229 ms to 546 ms (~4x);
  the first snapshot of a repo, which never took this path, is unchanged.
  ([#78])
- `flecto ci --snapshot-ref <git-ref>` now resolves the baseline correctly when
  run from a subdirectory of the repository. `git show <rev>:<path>` resolves
  `<path>` from the repository root, so the previous cwd-relative path failed
  outside the repo root — a common setup in monorepos. Paths are also
  canonicalized before comparison, fixing baseline resolution under symlinked
  directories such as macOS `/tmp` and `/var/folders`. ([#79])
- `--mask-secrets` now redacts nested secret values in terminal output
  (`watch` and `watch --diff`), matching the masking already applied to
  webhook/CI payloads. Previously a change on a benign-looking path such as
  `database` printed its `password` / `api_key` children in the clear.
  ([#24])
- A YAML file with a self-referential anchor (`a: &x\n  b: *x`) no longer
  fails to parse. js-yaml resolves such an alias to the same object it
  anchors, producing a genuinely cyclic tree; scalar normalization walked it
  and overflowed the call stack (`Maximum call stack size exceeded`) before
  the file could load at all — a bare `Parse error`, not a crash. Cyclic
  back-references now normalize to a fixed `"<circular>"` sentinel, so the
  rest of the file parses, snapshots, and diffs normally, two files with the
  same cycle shape compare equal, and merge keys (`<<: *base`), which resolve
  to an ordinary acyclic tree, are unaffected. ([#103]) ([#107])

## [2.1.0] - 2026-07-24

### Added

- Default-on array identity matching with auto-detect of unique `id`, then
  `name`. Escape hatch: `--no-array-id` or `"arrayId": false` in `.flectorc`.
  Custom keys still work via `--array-id-key`. ([#6])
- `flecto history` for local snapshot drift baselines (`--limit`). ([#7])
- Richer declarative policy predicates: `beforeEquals`, `beforeIn` / `afterIn`,
  `beforeTruthy` / `afterTruthy`, `afterMatches`, `numericDelta`,
  `match.pathEquals` / `match.pathPrefix`, and `allOf` / `anyOf`. ([#34])
- Built-in `compose` and `node-runtime` policy packs. ([#8])
- JSON Schema + load-time validation for policy packs
  (`schemas/flecto-policy-pack-2.0.json`). ([#36])
- `flecto policies list` (+ `--json`) for pack discovery. ([#37])
- `flecto policies test <fixtureDir>` fixture harness for packs/plugins. ([#38])
- Per-profile `severityRemap` to raise, lower, or silence pack rules without
  forking. ([#39])
- Reusable GitHub Action wrapper for `flecto ci`
  (`.github/actions/flecto-ci`). ([#9])
- Policy pack + plugin authoring guides, cookbook, and examples. ([#32], [#35])
- `CHANGELOG.md` with v2.1 migration notes. ([#33])

### Changed

- Node.js requirement raised to **>=20.19.0** (matches chokidar 5). CI matrix
  is 20/22/24; publish uses Node 22. ([#22], [#27])
- `flecto ci` and `flecto watch --snapshot` fail closed when every target is
  missing or unsupported. Pass `--allow-empty` to permit an empty run.
  ([#20], [#29], [#40])
- Only options explicitly set on the CLI override `.flectorc` profiles
  (Commander defaults no longer wipe profile settings). ([#19], [#31])
- Watch mode fails closed on policy pack/plugin load or evaluation errors,
  independent of `--on-alert-failure`. ([#25])
- Secret masking recursively redacts nested secret values when enabled. ([#24])
- Dangerous-toggle rules treat stringy truthy values (`true` / `1` / `yes`) as
  enabled, so `.env` / INI configs are covered. ([#23])

### Fixed

- `arrayIgnoreOrder` no longer false-positives on object key order or throws on
  non-JSON values such as `undefined`. ([#21])
- `fireAlerts` preserves its `{ ok }` result and surfaces queue errors; watch
  consumes rejected alert handlers safely. ([#26])
- GitHub annotation output escapes `%`, newlines, commas, and colons per
  workflow-command rules. ([#28])
- Removed leftover `.sentinel-snapshots/` gitignore entry. ([#30])

### Migration notes

- **Array identity is on by default.** Diff paths may change from index-based
  (`services[0].…`) to identity-based (`services["api"].…`). Review snapshots,
  CI baselines, and any automation that consumes diff paths before upgrading.
- To keep 2.0-style index-based array diffs: `--no-array-id` or
  `"arrayId": false` in `.flectorc`.
- **Node 18 is no longer supported.** Use Node.js 20.19.0 or newer.
- Recursive masking only affects output when secret masking is enabled, but
  nested secret values previously visible in terminal/webhook payloads are now
  redacted.
- `.flectorc` profile settings (for example `mode`, `failOn`, `format`) now
  apply when you omit the corresponding CLI flags.
- Misconfigured policy packs/plugins cause `watch` to exit non-zero instead of
  continuing with no policies.

[Unreleased]: https://github.com/myselfsiddharth/Flecto/compare/v4.4.3...HEAD
[4.4.3]: https://github.com/myselfsiddharth/Flecto/compare/v4.4.2...v4.4.3
[4.4.2]: https://github.com/myselfsiddharth/Flecto/compare/v4.4.1...v4.4.2
[4.4.1]: https://github.com/myselfsiddharth/Flecto/compare/v4.4.0...v4.4.1
[4.4.0]: https://github.com/myselfsiddharth/Flecto/compare/v4.3.0...v4.4.0
[4.3.0]: https://github.com/myselfsiddharth/Flecto/compare/v4.2.0...v4.3.0
[4.2.0]: https://github.com/myselfsiddharth/Flecto/compare/v4.1.1...v4.2.0
[4.1.1]: https://github.com/myselfsiddharth/Flecto/compare/v4.1.0...v4.1.1
[4.1.0]: https://github.com/myselfsiddharth/Flecto/compare/v4.0.0...v4.1.0
[4.0.0]: https://github.com/myselfsiddharth/Flecto/compare/v3.1.0...v4.0.0
[3.1.0]: https://github.com/myselfsiddharth/Flecto/compare/v3.0.2...v3.1.0
[3.0.2]: https://github.com/myselfsiddharth/Flecto/compare/v3.0.1...v3.0.2
[3.0.1]: https://github.com/myselfsiddharth/Flecto/compare/v3.0.0...v3.0.1
[3.0.0]: https://github.com/myselfsiddharth/Flecto/compare/v2.1.0...v3.0.0
[2.1.0]: https://github.com/myselfsiddharth/Flecto/compare/v2.0.0...v2.1.0
[#6]: https://github.com/myselfsiddharth/Flecto/issues/6
[#7]: https://github.com/myselfsiddharth/Flecto/issues/7
[#8]: https://github.com/myselfsiddharth/Flecto/issues/8
[#9]: https://github.com/myselfsiddharth/Flecto/issues/9
[#19]: https://github.com/myselfsiddharth/Flecto/issues/19
[#20]: https://github.com/myselfsiddharth/Flecto/issues/20
[#21]: https://github.com/myselfsiddharth/Flecto/issues/21
[#22]: https://github.com/myselfsiddharth/Flecto/issues/22
[#23]: https://github.com/myselfsiddharth/Flecto/issues/23
[#24]: https://github.com/myselfsiddharth/Flecto/issues/24
[#25]: https://github.com/myselfsiddharth/Flecto/issues/25
[#26]: https://github.com/myselfsiddharth/Flecto/issues/26
[#27]: https://github.com/myselfsiddharth/Flecto/issues/27
[#28]: https://github.com/myselfsiddharth/Flecto/issues/28
[#29]: https://github.com/myselfsiddharth/Flecto/issues/29
[#30]: https://github.com/myselfsiddharth/Flecto/issues/30
[#31]: https://github.com/myselfsiddharth/Flecto/issues/31
[#32]: https://github.com/myselfsiddharth/Flecto/issues/32
[#33]: https://github.com/myselfsiddharth/Flecto/issues/33
[#34]: https://github.com/myselfsiddharth/Flecto/issues/34
[#35]: https://github.com/myselfsiddharth/Flecto/issues/35
[#36]: https://github.com/myselfsiddharth/Flecto/issues/36
[#37]: https://github.com/myselfsiddharth/Flecto/issues/37
[#38]: https://github.com/myselfsiddharth/Flecto/issues/38
[#39]: https://github.com/myselfsiddharth/Flecto/issues/39
[#40]: https://github.com/myselfsiddharth/Flecto/pull/40
[#66]: https://github.com/myselfsiddharth/Flecto/issues/66
[#67]: https://github.com/myselfsiddharth/Flecto/issues/67
[#68]: https://github.com/myselfsiddharth/Flecto/issues/68
[#69]: https://github.com/myselfsiddharth/Flecto/issues/69
[#70]: https://github.com/myselfsiddharth/Flecto/issues/70
[#71]: https://github.com/myselfsiddharth/Flecto/issues/71
[#72]: https://github.com/myselfsiddharth/Flecto/issues/72
[#73]: https://github.com/myselfsiddharth/Flecto/issues/73
[#74]: https://github.com/myselfsiddharth/Flecto/issues/74
[#75]: https://github.com/myselfsiddharth/Flecto/issues/75
[#76]: https://github.com/myselfsiddharth/Flecto/issues/76
[#77]: https://github.com/myselfsiddharth/Flecto/issues/77
[#78]: https://github.com/myselfsiddharth/Flecto/issues/78
[#79]: https://github.com/myselfsiddharth/Flecto/issues/79
[#88]: https://github.com/myselfsiddharth/Flecto/issues/88
[#92]: https://github.com/myselfsiddharth/Flecto/issues/92
[#93]: https://github.com/myselfsiddharth/Flecto/issues/93
[#94]: https://github.com/myselfsiddharth/Flecto/issues/94
[#95]: https://github.com/myselfsiddharth/Flecto/issues/95
[#96]: https://github.com/myselfsiddharth/Flecto/issues/96
[#97]: https://github.com/myselfsiddharth/Flecto/issues/97
[#98]: https://github.com/myselfsiddharth/Flecto/issues/98
[#103]: https://github.com/myselfsiddharth/Flecto/issues/103
[#104]: https://github.com/myselfsiddharth/Flecto/issues/104
[#107]: https://github.com/myselfsiddharth/Flecto/pull/107
[#108]: https://github.com/myselfsiddharth/Flecto/pull/108
[#109]: https://github.com/myselfsiddharth/Flecto/issues/109
[#110]: https://github.com/myselfsiddharth/Flecto/issues/110
[#122]: https://github.com/myselfsiddharth/Flecto/issues/122

[#121]: https://github.com/myselfsiddharth/Flecto/issues/121

[#119]: https://github.com/myselfsiddharth/Flecto/issues/119

[#118]: https://github.com/myselfsiddharth/Flecto/issues/118

[#120]: https://github.com/myselfsiddharth/Flecto/issues/120

[#123]: https://github.com/myselfsiddharth/Flecto/issues/123

[#124]: https://github.com/myselfsiddharth/Flecto/issues/124

[#113]: https://github.com/myselfsiddharth/Flecto/issues/113

[#114]: https://github.com/myselfsiddharth/Flecto/issues/114
[#148]: https://github.com/myselfsiddharth/Flecto/issues/148
[#152]: https://github.com/myselfsiddharth/Flecto/issues/152
[#151]: https://github.com/myselfsiddharth/Flecto/issues/151
[#155]: https://github.com/myselfsiddharth/Flecto/issues/155
[#139]: https://github.com/myselfsiddharth/Flecto/issues/139
[#137]: https://github.com/myselfsiddharth/Flecto/issues/137
[#149]: https://github.com/myselfsiddharth/Flecto/issues/149
[#158]: https://github.com/myselfsiddharth/Flecto/issues/158
[#159]: https://github.com/myselfsiddharth/Flecto/issues/159
[#150]: https://github.com/myselfsiddharth/Flecto/issues/150
[#125]: https://github.com/myselfsiddharth/Flecto/issues/125
[#143]: https://github.com/myselfsiddharth/Flecto/issues/143
[#141]: https://github.com/myselfsiddharth/Flecto/issues/141
[#140]: https://github.com/myselfsiddharth/Flecto/issues/140
[Keep a Changelog]: https://keepachangelog.com/en/1.1.0/
[#138]: https://github.com/myselfsiddharth/Flecto/issues/138
[Semantic Versioning]: https://semver.org/spec/v2.0.0.html
[GHSA-wq8m-fc3q-8m5x]: https://github.com/myselfsiddharth/Flecto/security/advisories/GHSA-wq8m-fc3q-8m5x
[#142]: https://github.com/myselfsiddharth/Flecto/issues/142
[#144]: https://github.com/myselfsiddharth/Flecto/issues/144
