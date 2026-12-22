# Agent instructions

## Changed-code audit

- Install locked development dependencies with `npm ci` and `npm --prefix portfolio ci` from the repository root (the single audit covers both Workers and the portfolio browser application).
- After staging intended JavaScript or TypeScript changes, run `npm run fallow:changed -- --staged` with the lockfile-installed Fallow before committing. Review introduced findings; fix or explain them and report the verdict in the PR. Report tooling errors as unverified, not as a pass.
- Keep existing tests, typechecking, and security checks. Do not suppress new findings or use a global Fallow installation merely to make the audit pass. The PR workflow is advisory while the audit is calibrated.
