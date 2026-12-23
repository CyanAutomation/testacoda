# Agent instructions

## Changed-code audit

- Install locked development dependencies with `npm ci` and `npm --prefix portfolio ci` from the repository root (the single audit covers both Workers and the portfolio browser application).
- After staging intended JavaScript or TypeScript changes, run `npm run fallow:changed -- --staged` with the lockfile-installed Fallow before committing. Review introduced findings; fix or explain them and report the verdict in the PR. Report tooling errors as unverified, not as a pass.
- Before declaring a PR ready, set `TARGET_BRANCH` from the actual PR target, not an assumed default. Run `git fetch --no-tags origin "refs/heads/$TARGET_BRANCH"`; only if the fetch succeeds, resolve the full branch comparison with `base="$(git merge-base HEAD FETCH_HEAD)"`, then run `npm run fallow:changed -- --base "$base" --format json`. If the target is missing, fetch fails, or the base is empty or cannot be resolved, stop and report the audit as unverified. The full-branch audit includes committed changes that a staged-only audit misses. Review and report the actual verdict (clean, warnings, introduced findings, or execution error); never infer a clean audit from a green advisory job.
- Keep existing tests, typechecking, and security checks. Do not suppress new findings or use a global Fallow installation merely to make the audit pass. The PR workflow is advisory while the audit is calibrated.
