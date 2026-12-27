# Fallow v4 adoption

This repository pins `fallow@4.0.1` exactly. The official v4.0.1 signed tag resolves to commit `e36b983adf074a1382fb1041fa1a40068986a69d`; the npm registry reports package integrity `sha512-LcfTW4CIIZmfN3usIu3lkBIACM5D1ulbJmt/B/GRSDCnGqO8Ryd2gTZrcSBpxbZssvjetI058KbUwhWco8X3NQ==`. The root lockfile pins the CLI and platform packages. Keep CI on that lockfile-installed binary.

## Reporter compatibility

The reporter has two explicit adapters:

| Fallow version | Required report identifiers |
| --- | --- |
| `3.59.1` | `schema_version: 15`, no `protocol_version` |
| `4.0.1` | `protocol_version: 1`, `schema_version: 1` |

CI passes the exact expected version. Each adapter also requires its own findings sections and diagnostics fields. A missing section, unexpected version, zero changed files, invalid exit code, base/head mismatch, malformed report, or degraded analysis becomes an execution error. The reader does not fall back between report shapes or treat an absent finding list as zero.

The common artifact stores only bounded finding identities, verdict, exact refs, attribution counts, and source schema identifiers. The full Fallow JSON and diagnostics remain in the CI log. The validated artifact is retained for seven days.

## Adopting the reader in another repository

1. Keep that repository's current pinned Fallow version. Install it from its lockfile and capture real clean, warning, introduced-finding, and execution-error runs on disposable Git fixtures. Record the Fallow version, exact base/head, raw report, exit status, rule severities, and the test/duplication file set.
2. Copy the reporter and its tests. Set the reporter's expected version to the binary that repository actually locks. A repository staying on `3.59.1` continues to use only the explicit schema-15 adapter.
3. Before switching a repository to v4, pin `4.0.1` exactly and review `fallow migrate v4 --preserve-v3-defaults` output line by line. Preserve its own entries, ignores, rule severities, security candidates, duplicate scopes, test scopes, and existing gates. Set `audit.gateTestFiles: true` when the v3 audit gated complexity in tests. Do not copy this repository's `.fallowrc.json` wholesale.
4. Install with the repository's existing CI flags (`npm ci --ignore-scripts` where already required), check the exact local CLI version, then compare v3 and v4 on the same source trees and positive controls before changing the workflow pin. Keep inherited findings separate from introduced findings. V4 reports complexity findings per rule, so raw complexity counts can differ even when the same functions and verdicts are present.
5. Update that repository's staged and full-PR audit instructions and workflow to use its lockfile-installed binary, one unique full target-branch merge-base SHA, exact full head SHA, and the matching reporter adapter. Keep `git merge-base --all` and reject zero or multiple best bases with a clear execution error; Git leaves the single result unspecified when `--all` is omitted. Keep valid findings advisory, fail on execution errors or incomplete comparisons, and retain the validated artifact for seven days.

The v4 adapter requires `complexity` and `vital-signs` health sections in every profile. It also requires `css` when the workflow runs the default styling analysis. The reporter receives an explicit `enabled` or `disabled` styling mode matching the Fallow command (`--no-css` selects `disabled`). Fallow 4.0.1 emits `css` in the default audit profile even for a fixture with no CSS files; `--no-css` validly omits it. Test this contract with the lockfile-installed CLI before adopting the adapter.

Do not reset a baseline to make the migration green. Re-run the complete local tests, types, build, lint/workflow validation, dependency audit, Fallow fixtures, staged audit, and full target-branch audit for each repository. Keep a repository on v3 until its own migration and comparison are complete.
