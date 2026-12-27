import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { artifactReport, classifyAudit, summarize } from './fallow-ci-report.mjs';

const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const sample = verdict => ({
  kind: 'audit', command: 'audit', version: '3.59.1', schema_version: 15, verdict,
  changed_files_count: 2, base_ref: base, head_sha: head.slice(0, 7),
  attribution: {
    gate: 'new-only',
    dead_code_introduced: 0, dead_code_inherited: 12,
    complexity_introduced: 0, complexity_inherited: 3,
    duplication_introduced: 0, duplication_inherited: 5,
    complexity_worsened: 1, diff_risk_introduced: 0,
  },
  gate_outcomes: { 'audit-verdict': { status: verdict, enforced: true } },
  dead_code: { workspace_diagnostics: [] },
  complexity: { findings: [] },
  duplication: { clone_groups: [] },
});

const classifyV3 = (report, status, actualBase = base, actualHead = head) =>
  classifyAudit(report, status, actualBase, actualHead, '3.59.1');

const sampleV4 = verdict => ({
  kind: 'audit', command: 'audit', protocol_version: 1, schema_version: 1,
  version: '4.0.1', verdict, exit_code: verdict === 'fail' ? 1 : 0,
  changed_files_count: 2, base_ref: base, head_sha: head.slice(0, 7),
  attribution: {
    gate: 'new-only',
    dead_code_introduced: 0, dead_code_inherited: 12,
    complexity_introduced: 0, complexity_inherited: 3,
    complexity_worsened: 1,
    duplication_introduced: 0, duplication_inherited: 5,
    styling_introduced: 0, styling_inherited: 0,
  },
  gate_outcomes: { 'audit-verdict': { status: verdict, enforced: true } },
  dead_code: { findings: [] }, health: { sections: ['complexity', 'vital-signs', 'css'], findings: [] },
  duplication: { findings: [] }, architecture: { findings: [] },
  workspace_diagnostics: [],
});

test('v4 schema requires its exact protocol, report version, findings sections and exit status', () => {
  for (const [verdict, status, label] of [['pass', 0, 'Clean'], ['warn', 0, 'Warnings'], ['fail', 1, 'Introduced findings']]) {
    const result = classifyAudit(sampleV4(verdict), status, base, head, '4.0.1');
    assert.equal(result.label, label);
    assert.equal(result.exit, 0);
  }
  for (const report of [
    { ...sampleV4('pass'), version: '4.0.2' },
    { ...sampleV4('pass'), schema_version: 15 },
    { ...sampleV4('pass'), protocol_version: 2 },
    { ...sampleV4('pass'), health: undefined },
    { ...sampleV4('pass'), architecture: undefined },
    { ...sampleV4('pass'), health: { sections: ['complexity'], findings: [] } },
    { ...sampleV4('pass'), workspace_diagnostics: undefined },
    { ...sampleV4('pass'), changed_files_count: 0 },
    { ...sampleV4('pass'), exit_code: 1 },
    { ...sampleV4('pass'), workspace_diagnostics: [{ kind: 'missing-node-modules', degrades_analysis: true }] },
    { ...sampleV4('pass'), base_ref: 'c'.repeat(40) },
    { ...sampleV4('pass'), head_sha: 'c'.repeat(7) },
  ]) {
    const result = classifyAudit(report, 0, base, head, '4.0.1');
    assert.equal(result.exit, 2);
    assert.equal(result.label, 'Audit execution error');
  }
});

test('v4 CSS section follows the explicit styling profile while core health evidence remains required', () => {
  const noCss = sampleV4('pass');
  noCss.health.sections = ['complexity', 'vital-signs'];
  const disabled = classifyAudit(noCss, 0, base, head, '4.0.1', 'disabled');
  assert.equal(disabled.label, 'Clean');
  assert.equal(disabled.report.styling_mode, 'disabled');
  assert.equal(classifyAudit(noCss, 0, base, head, '4.0.1').exit, 2);

  for (const sections of [['vital-signs'], ['complexity'], []]) {
    const missingRequiredEvidence = sampleV4('pass');
    missingRequiredEvidence.health.sections = sections;
    assert.equal(classifyAudit(missingRequiredEvidence, 0, base, head, '4.0.1', 'disabled').exit, 2);
  }
});

test('v4 findings normalize dead code, worsened health and duplication without retaining source fragments', () => {
  const report = sampleV4('fail');
  report.dead_code.findings = [{ rule: 'unused-file', location: { path: 'src/unused.js' }, details: { introduced: true } }];
  report.health.findings = [{
    rule: 'high-cognitive-complexity', location: { path: 'src/choose.js', line: 7 },
    details: { name: 'choose', path: 'src/choose.js', line: 7, introduced: false, attribution: 'worsened' },
  }];
  report.duplication.findings = [{
    rule: 'code-duplication', details: {
      introduced: true,
      instances: [{ file: 'src/a.js', start_line: 4 }, { file: 'src/b.js', start_line: 8 }],
      fragment: 'SECRET_FRAGMENT',
    },
  }];
  report.architecture.findings = [{
    rule: 'circular-dependency', location: { path: 'src/a.js', line: 2 },
    details: { path: 'src/a.js', introduced: true, effective_severity: 'error' },
  }];
  const result = classifyAudit(report, 1, base, head, '4.0.1');
  const artifact = artifactReport(result, base, head);
  assert.equal(artifact.adapter, 'fallow-4.0.1-protocol-1-schema-1');
  assert.equal(artifact.source_protocol_version, 1);
  assert.equal(artifact.source_schema_version, 1);
  assert.ok(artifact.findings.some(finding => finding.kind === 'dead_code' && finding.path === 'src/unused.js'));
  assert.ok(artifact.findings.some(finding => finding.kind === 'complexity' && finding.attribution === 'worsened' && finding.name === 'choose'));
  assert.ok(artifact.findings.some(finding => finding.kind === 'duplication' && finding.locations[0].path === 'src/a.js'));
  assert.ok(artifact.findings.some(finding => finding.kind === 'architecture' && finding.rule === 'circular-dependency'));
  assert.match(summarize(result), /Architecture \| 1 \| 0/);
  assert.doesNotMatch(JSON.stringify(artifact), /SECRET_FRAGMENT/);
});

test('clean, warnings and introduced findings are distinct advisory outcomes', () => {
  for (const [verdict, status, label] of [['pass', 0, 'Clean'], ['warn', 0, 'Warnings'], ['fail', 1, 'Introduced findings']]) {
    const result = classifyV3(sample(verdict), status);
    assert.equal(result.label, label);
    assert.equal(result.exit, 0);
    assert.match(summarize(result), /Dead code \| 0 \| 12/);
  }
});

test('runner errors, malformed/missing reports and mismatched verdicts fail visibly', () => {
  for (const [report, status, actualBase, actualHead] of [
    [sample('pass'), 2, base, head],
    [sample('pass'), 127, base, head],
    [undefined, 0, base, head],
    [{ verdict: 'pass' }, 0, base, head],
    [{ ...sample('pass'), schema_version: 16 }, 0, base, head],
    [sample('pass'), 1, base, head],
    [sample('fail'), 0, base, head],
    [sample('pass'), 0, 'c'.repeat(40), head],
    [sample('pass'), 0, base, 'c'.repeat(40)],
    [{ ...sample('pass'), attribution: { gate: 'all' } }, 0, base, head],
    [{ ...sample('pass'), attribution: { gate: 'new-only' } }, 0, base, head],
    [{ ...sample('pass'), attribution: undefined }, 0, base, head],
    [{ ...sample('pass'), attribution: null }, 0, base, head],
    [{ ...sample('pass'), attribution: [] }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: [] }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: null }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, extra: null } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, extra: {} } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, extra: { status: 'mystery', enforced: true } } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, extra: { status: 'pass', enforced: 'false' } } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, parse: { status: 'fail', enforced: true } } }, 0, base, head],
    [{ ...sample('pass'), gate_outcomes: { 'audit-verdict': { status: 'pass', enforced: true }, parse: { status: 'skipped', enforced: true } } }, 0, base, head],
  ]) {
    const result = classifyV3(report, status, actualBase, actualHead);
    assert.equal(result.exit, 2);
    assert.equal(result.label, 'Audit execution error');
  }
});

test('optional styling is shown as not reported, independently of a measured zero', () => {
  const report = sample('pass');
  assert.match(summarize(classifyV3(report, 0)), /Styling \| Not reported \| Not reported/);
  report.attribution.styling_introduced = 0;
  assert.match(summarize(classifyV3(report, 0)), /Styling \| 0 \| Not reported/);
});

test('known optional gate statuses permit explicitly unenforced or skipped outcomes', () => {
  const report = sample('pass');
  report.gate_outcomes.extra = { status: 'fail', enforced: false };
  report.gate_outcomes.skipped = { status: 'skipped', enforced: false };
  assert.equal(classifyV3(report, 0).label, 'Clean');
});

test('degrading analysis diagnostics fail closed without blocking informational diagnostics', () => {
  const report = sample('pass');
  report.dead_code = { workspace_diagnostics: [{ kind: 'boundaries-not-configured' }] };
  assert.equal(classifyV3(report, 0).exit, 0);
  report.dead_code.workspace_diagnostics.push({ kind: 'source-parse-degraded', degrades_analysis: true });
  assert.equal(classifyV3(report, 0).exit, 2);
});

test('CLI keeps verdict on summary write failure and isolates raw JSON from workflow commands', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-ci-report-'));
  const script = fileURLToPath(new URL('./fallow-ci-report.mjs', import.meta.url));
  try {
    // Real checkout, so the abbreviated SHA must uniquely resolve.
    const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const path = join(dir, 'audit.json');
    const report = { ...sample('pass'), base_ref: currentHead, head_sha: currentHead.slice(0, 7),
      details: '##[error]untrusted diagnostic\n::error::untrusted diagnostic' };
    writeFileSync(path, JSON.stringify(report));
    // A directory cannot be appended to as a file, reliably including as root.
    const run = spawnSync(process.execPath, [script, path, '0', currentHead, currentHead, '', '', '3.59.1'], {
      encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: dir },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /## Fallow: Clean/);
    assert.match(run.stdout, /::warning::Could not write Fallow job summary/);
    const stop = run.stdout.match(/::stop-commands::([0-9a-f-]+)\n/);
    assert.ok(stop);
    const jsonStart = stop.index + stop[0].length;
    const resume = run.stdout.indexOf('\n::' + stop[1] + '::', jsonStart);
    assert.ok(resume > jsonStart);
    assert.match(run.stdout.slice(jsonStart, resume), /untrusted diagnostic/);

    const error = spawnSync(process.execPath, [script, path, '2', currentHead, currentHead, '', '', '3.59.1'], {
      encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: dir },
    });
    assert.equal(error.status, 2, error.stderr);
    assert.match(error.stdout, /## Fallow: Audit execution error/);
    assert.match(error.stdout, /::error::Fallow exited with status 2/);

    // A matching prefix for a fictitious commit must not be considered valid.
    report.base_ref = base;
    report.head_sha = head.slice(0, 7);
    writeFileSync(path, JSON.stringify(report));
    const unresolved = spawnSync(process.execPath, [script, path, '0', base, head, '', '', '3.59.1'], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: dir } });
    assert.equal(unresolved.status, 2);
    assert.match(unresolved.stdout, /does not uniquely resolve/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test('CLI logs captured tool diagnostics with workflow commands disabled', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-ci-diag-'));
  const script = fileURLToPath(new URL('./fallow-ci-report.mjs', import.meta.url));
  const currentHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const input = join(dir, 'audit.json');
  const output = join(dir, 'artifact.json');
  const diagnostics = join(dir, 'stderr.txt');
  const env = { ...process.env, GITHUB_STEP_SUMMARY: join(dir, 'test-summary.md') };
  try {
    writeFileSync(input, JSON.stringify({ ...sample('pass'), base_ref: currentHead, head_sha: currentHead.slice(0, 7) }));
    writeFileSync(diagnostics, 'some message\n::error::untrusted diagnostic\n');
    const run = spawnSync(process.execPath, [script, input, '0', currentHead, currentHead, output, diagnostics, '3.59.1'], { encoding: 'utf8', env });
    assert.equal(run.status, 0);
    const stop = run.stdout.match(/::stop-commands::([0-9a-f-]+)\n/);
    assert.ok(stop);
    const diagStart = stop.index + stop[0].length;
    const resume = run.stdout.indexOf('\n::' + stop[1] + '::', diagStart);
    assert.ok(resume > diagStart);
    assert.match(run.stdout.slice(diagStart, resume), /::error::untrusted diagnostic/);
    assert.doesNotMatch(run.stdout.slice(0, stop.index), /::error::untrusted diagnostic/);
    assert.doesNotMatch(run.stdout.slice(resume), /::error::untrusted diagnostic/);
    const missing = spawnSync(process.execPath, [script, input, '0', currentHead, currentHead, join(dir, 'missing-output.json'), join(dir, 'missing-stderr'), '3.59.1'], { encoding: 'utf8', env });
    assert.equal(missing.status, 2);
    assert.equal(existsSync(join(dir, 'missing-output.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('structured artifact and examples are bounded, attributed, and command-safe', () => {
  const report = sample('warn');
  report.version = '3.59.1';
  report.complexity = { findings: [
    { introduced: false, attribution: 'inherited', path: 'src/inherited.js', name: 'inherited' },
    { introduced: false, attribution: 'worsened', path: 'src/a.js', line: 4, name: 'f\n::error::bad`', raw: 'SECRET_FRAGMENT' },
    ...Array.from({ length: 210 }, (_, i) => ({ introduced: true, path: 'src/b.js', line: i + 1, name: 'newFn' + i })),
  ] };
  report.duplication = { clone_groups: [{ introduced: true, instances: [{ file: 'src/c.js', start_line: 3, fragment: 'SECRET_FRAGMENT' }] }] };
  report.dead_code = { workspace_diagnostics: [], unused_files: [{ introduced: true, path: 'src/unused.js', actions: ['SECRET_FRAGMENT'] }] };
  const result = classifyV3(report, 0);
  const artifact = artifactReport(result, base, head);
  assert.equal(artifact.head_sha, head);
  assert.equal(artifact.fallow_version, '3.59.1');
  assert.equal(artifact.verdict, 'warn');
  assert.equal(artifact.findings.length, 200);
  assert.equal(artifact.findings_truncated, true);
  assert.equal(artifact.findings[0].attribution, 'worsened');
  assert.equal(artifact.findings[0].path, 'src/a.js');
  assert.doesNotMatch(JSON.stringify(artifact), /SECRET_FRAGMENT|::error::|src\/inherited/);
  const summary = summarize(result);
  assert.equal(summary.match(/^- (?:Worsened|Introduced) complexity:/gm)?.length ?? 0, 10);
  assert.doesNotMatch(summary, /SECRET_FRAGMENT|::error::|src\/inherited/);
});

function realAuditSources() {
  return {
    existing: [
      'function choose(x) {',
      ...Array.from({ length: 4 }, (_, i) => '  if (x === ' + i + ') return ' + i + ';'),
      '  return -1;',
      '}',
      'console.log(choose(Number(process.argv[2])));',
      '',
    ].join('\n'),
    duplicate: [
      'export function duplicate(x) {',
      ...Array.from({ length: 10 }, (_, i) => '  if (x === ' + i + ') return ' + i + ';'),
      '  return -1;',
      '}',
      '',
    ].join('\n'),
  };
}

function realAuditContext(dir, fallow, script, expectedVersion) {
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const file = name => join(dir, name);
  const env = { ...process.env, GITHUB_STEP_SUMMARY: file('summary.md') };
  const commit = (name, source) => {
    writeFileSync(file('src/index.js'), source);
    git('add', 'src');
    git('commit', '-m', name);
    return git('rev-parse', 'HEAD');
  };
  const audit = (ref, args = []) => spawnSync(process.execPath,
    [fallow, 'audit', '--base', ref, '--gate', 'new-only', '--format', 'json', ...args], { cwd: dir, encoding: 'utf8', env });
  const runReporter = (input, status, baseRef, headRef, artifact, stylingMode = 'enabled') =>
    spawnSync(process.execPath, [script, input, String(status), baseRef, headRef, artifact, '', expectedVersion, stylingMode], { cwd: dir, encoding: 'utf8', env });
  return { dir, git, file, commit, audit, runReporter };
}

function prepareRealAuditFixture(context, fallow, existing) {
  const { git, file, commit } = context;
  git('init', '-q');
  git('config', 'user.email', 'test@example.test');
  git('config', 'user.name', 'Fallow fixture');
  mkdirSync(file('src'));
  mkdirSync(file('node_modules'));
  writeFileSync(file('package.json'), JSON.stringify({ name: 'audit-fixture', private: true, type: 'module', main: 'src/index.js' }));
  writeFileSync(file('.fallowrc.json'), JSON.stringify({ entry: ['src/index.js'], health: { maxCognitive: 3, maxCyclomatic: 3 } }));
  git('add', 'package.json', '.fallowrc.json');
  commit('base', existing);
  const migration = spawnSync(fallow, ['migrate', 'v4', '--preserve-v3-defaults', '--write'], { cwd: context.dir, encoding: 'utf8' });
  assert.equal(migration.status, 0, migration.stderr + migration.stdout);
  const config = JSON.parse(readFileSync(file('.fallowrc.json'), 'utf8'));
  config.audit = { ...config.audit, gateTestFiles: true };
  writeFileSync(file('.fallowrc.json'), JSON.stringify(config, null, 2) + '\n');
  git('add', '.fallowrc.json');
  git('commit', '-m', 'migrate Fallow config to v4 and keep test gates');
  return git('rev-parse', 'HEAD');
}

function writeCaseFiles(context, fixture, duplicateSource) {
  if (fixture.orphan) writeFileSync(context.file('src/unused.js'), 'export const unused = 1;\n');
  if (fixture.testSource) writeFileSync(context.file('src/choose.test.js'), fixture.testSource);
  if (!fixture.duplicate) return;
  writeFileSync(context.file('src/duplicate.js'), duplicateSource);
  writeFileSync(context.file('src/copy.test.js'), duplicateSource);
}

function assertCaseScope(report, fixture) {
  if (fixture.label === 'clean') assert.ok(report.health.sections.includes('css'));
  if (fixture.label === 'css-disabled') assert.deepEqual(report.health.sections, ['complexity', 'vital-signs']);
  if (fixture.label === 'test-scope') {
    assert.ok(report.health.findings.some(finding => finding.location?.path === 'src/choose.test.js' && finding.details?.gate_exemption === undefined));
  }
  if (fixture.label === 'duplication-test-scope') {
    const groups = report.duplication.findings.filter(finding => finding.rule === 'code-duplication');
    assert.ok(groups.length > 0);
    assert.ok(groups.every(group => !group.details.instances.some(instance => instance.file === 'src/copy.test.js')));
  }
}

function verifyRealAuditCase(context, baseRef, fixture, duplicateSource, expectedVersion) {
  const { git, file, commit, audit, runReporter } = context;
  git('checkout', '--force', '--detach', baseRef);
  git('clean', '-fd');
  mkdirSync(file('node_modules'));
  writeCaseFiles(context, fixture, duplicateSource);
  const headRef = commit(fixture.label, fixture.source);
  const run = audit(baseRef, fixture.auditArgs);
  assert.equal(run.status, fixture.status, run.stderr);
  const report = JSON.parse(run.stdout);
  assert.equal(report.verdict, fixture.expected);
  assert.equal(report.version, expectedVersion);
  assertCaseScope(report, fixture);
  const input = file(fixture.label + '.json');
  const output = file(fixture.label + '-artifact.json');
  writeFileSync(input, run.stdout);
  const stylingMode = fixture.stylingMode ?? 'enabled';
  const classified = runReporter(input, run.status, baseRef, headRef, output, stylingMode);
  assert.equal(classified.status, 0, fixture.label + ': ' + classified.stdout + classified.stderr);
  const retained = JSON.parse(readFileSync(output, 'utf8'));
  assert.equal(retained.verdict, fixture.expected);
  assert.equal(retained.base_ref, baseRef);
  assert.equal(retained.head_sha, headRef);
  assert.equal(retained.styling_mode, stylingMode);
  if (fixture.expected === 'warn') assert.ok(retained.findings.some(finding => finding.attribution === 'worsened' && finding.name === 'choose'));
  if (fixture.orphan) assert.ok(retained.findings.some(finding => finding.kind === 'dead_code' && finding.path === 'src/unused.js'));
  assert.equal(runReporter(input, run.status, baseRef, headRef, output, stylingMode).status, 2);
}

function verifyRealAuditErrors(context, baseRef) {
  const { file, git, audit, runReporter } = context;
  const invalid = audit('not-a-valid-ref');
  assert.equal(invalid.status, 2);
  const malformed = file('malformed.json');
  const invalidArtifact = file('invalid-artifact.json');
  writeFileSync(malformed, '{broken');
  const headRef = git('rev-parse', 'HEAD');
  assert.equal(runReporter(malformed, 0, baseRef, headRef, invalidArtifact).status, 2);
  assert.equal(runReporter(malformed, invalid.status, baseRef, headRef, invalidArtifact).status, 2);
  assert.equal(existsSync(invalidArtifact), false);
}

test('real locked Fallow audits verify clean, warnings, findings, styling profiles and execution errors in a disposable Git fixture', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-ci-real-'));
  const script = fileURLToPath(new URL('./fallow-ci-report.mjs', import.meta.url));
  const fallow = fileURLToPath(new URL('../node_modules/fallow/bin/fallow', import.meta.url));
  const expectedVersion = JSON.parse(readFileSync(new URL('../node_modules/fallow/package.json', import.meta.url), 'utf8')).version;
  assert.equal(expectedVersion, '4.0.1');
  const versionRun = spawnSync(fallow, ['--version'], { encoding: 'utf8' });
  assert.equal(versionRun.status, 0, versionRun.stderr);
  assert.match(versionRun.stdout, /^fallow 4\.0\.1$/m);
  const { existing, duplicate } = realAuditSources();
  const context = realAuditContext(dir, fallow, script, expectedVersion);
  try {
    const baseRef = prepareRealAuditFixture(context, fallow, existing);
    const cases = [
      { label: 'clean', expected: 'pass', status: 0, source: existing.replace('console.log', 'console.info') },
      { label: 'css-disabled', expected: 'pass', status: 0, source: existing.replace('console.log', 'console.info'), auditArgs: ['--no-css'], stylingMode: 'disabled' },
      { label: 'warn', expected: 'warn', status: 0, source: existing.replace('  return -1;', '  if (x === 4) return 4;\n  return -1;') },
      { label: 'fail', expected: 'fail', status: 1, source: existing, orphan: true },
      { label: 'test-scope', expected: 'fail', status: 1, source: existing, testSource: existing },
      { label: 'duplication-test-scope', expected: 'fail', status: 1, source: duplicate, duplicate: true },
    ];
    for (const fixture of cases) verifyRealAuditCase(context, baseRef, fixture, duplicate, expectedVersion);
    verifyRealAuditErrors(context, baseRef);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('PR merge-base resolver rejects ambiguous criss-cross histories instead of choosing one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fallow-merge-base-'));
  const resolver = fileURLToPath(new URL('./resolve-fallow-merge-base.sh', import.meta.url));
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (file, value, message) => {
    writeFileSync(join(dir, file), value);
    git('add', file);
    git('commit', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  try {
    git('init', '-q');
    git('config', 'user.email', 'test@example.test');
    git('config', 'user.name', 'Fallow merge-base fixture');
    const base = commit('base.txt', 'base\n', 'base');
    git('checkout', '-b', 'left');
    const left = commit('left.txt', 'left\n', 'left');
    git('checkout', '-b', 'right', base);
    const right = commit('right.txt', 'right\n', 'right');
    git('checkout', 'left');
    git('merge', '--no-ff', 'right', '-m', 'left merge');
    const leftMerge = git('rev-parse', 'HEAD');
    git('checkout', 'right');
    git('merge', '--no-ff', left, '-m', 'right merge');
    const rightMerge = git('rev-parse', 'HEAD');
    git('checkout', '--detach', leftMerge);

    const ambiguous = git('merge-base', '--all', 'HEAD', rightMerge).split('\n');
    assert.equal(ambiguous.length, 2);
    assert.ok(ambiguous.includes(left));
    assert.ok(ambiguous.includes(right));
    const run = spawnSync('bash', [resolver, rightMerge], { cwd: dir, encoding: 'utf8' });
    assert.equal(run.status, 2, run.stderr);
    assert.equal(run.stdout, '');
    assert.match(run.stderr, /exactly one unique merge base; found 2 best merge bases/);

    const unique = spawnSync('bash', [resolver, base], { cwd: dir, encoding: 'utf8' });
    assert.equal(unique.status, 0, unique.stderr);
    assert.equal(unique.stdout.trim(), base);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
