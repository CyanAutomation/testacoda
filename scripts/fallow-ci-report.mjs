import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { randomUUID } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const count = value => Number.isSafeInteger(value) && value >= 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sha = /^[0-9a-f]{40}$/;
const supportedVersions = new Set(['3.59.1', '4.0.1']);
const v3ArchitectureRules = new Set([
  'circular_dependencies', 're_export_cycles', 'package_cycles', 'boundary_violations',
  'boundary_coverage_violations', 'boundary_call_violations', 'policy_violations',
]);

function matchesHead(value, head) {
  return typeof value === 'string' && /^[0-9a-f]{7,40}$/.test(value) && head.startsWith(value);
}

function hasExpectedSchema(report, version) {
  if (version === '3.59.1') return report.schema_version === 15 && report.protocol_version === undefined;
  if (version === '4.0.1') return report.protocol_version === 1 && report.schema_version === 1;
  return false;
}

function hasRequiredSections(report, version, stylingMode) {
  if (version === '3.59.1') return hasV3Sections(report);
  if (version === '4.0.1') return hasV4Sections(report, stylingMode);
  return false;
}

function hasV3Sections(report) {
  return record(report.dead_code) && Array.isArray(report.dead_code.workspace_diagnostics)
    && record(report.complexity) && Array.isArray(report.complexity.findings)
    && record(report.duplication) && Array.isArray(report.duplication.clone_groups);
}

function hasV4Sections(report, stylingMode) {
  return [
    hasV4DeadCode(report), hasV4Health(report, stylingMode),
    hasV4Duplication(report), hasV4Architecture(report), hasV4Execution(report),
  ].every(Boolean);
}

function hasV4DeadCode(report) {
  return record(report.dead_code) && Array.isArray(report.dead_code.findings);
}

function hasV4Health(report, stylingMode) {
  const health = report.health;
  return record(health) && Array.isArray(health.findings)
    && hasCoreHealthSections(health.sections) && hasStylingSection(health.sections, stylingMode);
}

function hasV4Duplication(report) {
  return record(report.duplication) && Array.isArray(report.duplication.findings);
}

function hasV4Architecture(report) {
  return record(report.architecture) && Array.isArray(report.architecture.findings);
}

function hasV4Execution(report) {
  return Array.isArray(report.workspace_diagnostics) && Number.isSafeInteger(report.exit_code);
}

function hasCoreHealthSections(sections) {
  return Array.isArray(sections) && sections.includes('complexity') && sections.includes('vital-signs');
}

function hasStylingSection(sections, stylingMode) {
  if (stylingMode === 'disabled') return true;
  return stylingMode === 'enabled' && Array.isArray(sections) && sections.includes('css');
}

function hasValidAuditEnvelope(report, base, head, expectedVersion, stylingMode) {
  if (!record(report) || !supportedVersions.has(expectedVersion) || report.version !== expectedVersion) return false;
  if (!['enabled', 'disabled'].includes(stylingMode)) return false;
  return [
    report.kind === 'audit',
    report.command === 'audit',
    hasExpectedSchema(report, expectedVersion),
    hasRequiredSections(report, expectedVersion, stylingMode),
    ['pass', 'warn', 'fail'].includes(report.verdict),
    Number.isSafeInteger(report.changed_files_count) && report.changed_files_count > 0,
    report.base_ref === base,
    matchesHead(report.head_sha, head),
    report.attribution?.gate === 'new-only',
  ].every(Boolean);
}

function hasValidAttribution(attribution) {
  if (!record(attribution)) return false;
  return ['dead_code', 'complexity', 'duplication'].every(key =>
    ['introduced', 'inherited'].every(suffix => count(attribution[key + '_' + suffix])));
}

function isGateOutcome(outcome) {
  return record(outcome) && ['pass', 'warn', 'fail', 'skipped'].includes(outcome.status)
    && typeof outcome.enforced === 'boolean';
}

function hasConsistentGates(report, status) {
  const gates = report.gate_outcomes;
  if (!record(gates) || !Object.values(gates).every(isGateOutcome)) return false;
  const verdictGate = gates['audit-verdict'];
  const additionalFailure = Object.entries(gates).some(([key, outcome]) =>
    key !== 'audit-verdict' && ['fail', 'skipped'].includes(outcome.status) && outcome.enforced);
  return [
    status === (report.verdict === 'fail' ? 1 : 0),
    report.protocol_version !== 1 || report.exit_code === status,
    verdictGate?.status === report.verdict,
    verdictGate?.enforced === true,
    !additionalFailure,
  ].every(Boolean);
}

function diagnosticsState(diagnostics) {
  if (!Array.isArray(diagnostics)) return 'invalid';
  for (const diagnostic of diagnostics) {
    if (!record(diagnostic)
      || (diagnostic.degrades_analysis !== undefined && typeof diagnostic.degrades_analysis !== 'boolean')) return 'invalid';
    if (diagnostic.degrades_analysis === true) return 'degraded';
  }
  return 'valid';
}

export function classifyAudit(report, status, base, head, expectedVersion, stylingMode = 'enabled') {
  const error = reason => ({ label: 'Audit execution error', reason, exit: 2 });
  if (status !== 0 && status !== 1) return error('Fallow exited with status ' + (Number.isSafeInteger(status) ? status : 'unknown') + '.');
  if (!sha.test(base) || !sha.test(head)) return error('Invalid comparison SHA.');
  if (!hasValidAuditEnvelope(report, base, head, expectedVersion, stylingMode)) return error('Invalid or incomplete changed-code audit JSON or unexpected Fallow version.');
  if (!hasValidAttribution(report.attribution)) return error('Missing or invalid finding attribution.');
  const diagnostics = diagnosticsState(expectedVersion === '3.59.1'
    ? report.dead_code.workspace_diagnostics : report.workspace_diagnostics);
  if (diagnostics === 'invalid') return error('Missing or invalid analysis diagnostics.');
  if (diagnostics === 'degraded') return error('Fallow reported degraded analysis; the audit is unverified.');
  if (!hasConsistentGates(report, status)) return error('Fallow exit status or analysis gates disagree with the audit verdict.');
  return {
    label: { pass: 'Clean', warn: 'Warnings', fail: 'Introduced findings' }[report.verdict],
    reason: { pass: 'No counted findings in the audited scope.', warn: 'Advisory warnings require review.', fail: 'Introduced findings require review (advisory, not a merge gate).' }[report.verdict],
    exit: 0,
    rawReport: report,
    report: normalizeAudit(report, expectedVersion, stylingMode),
  };
}

const list = value => Array.isArray(value) ? value : [];
const maxExamples = 10;
const maxArtifactFindings = 200;
const attributionCounts = [
  'dead_code_introduced', 'dead_code_inherited',
  'architecture_introduced', 'architecture_inherited',
  'complexity_introduced', 'complexity_inherited', 'complexity_worsened',
  'duplication_introduced', 'duplication_inherited', 'duplication_demoted',
  'styling_introduced', 'styling_inherited', 'diff_risk_introduced',
];

// Encode punctuation/control characters rather than letting PR-controlled
// identifiers inject Markdown or workflow commands.
function displayIdentifier(value) {
  if (typeof value !== 'string' || !value) return 'unknown';
  return value.slice(0, 160).replace(/[^A-Za-z0-9_./ -]/gu,
    character => '\\u{' + character.codePointAt(0).toString(16) + '}');
}

function location(file, line) {
  return { path: displayIdentifier(file), line: count(line) ? line : null };
}

function formatLocation({ path, line }) {
  return '`' + path + (line === null ? '' : ':' + line) + '`';
}

function* v3ComplexityIdentities(report) {
  for (const finding of list(report.complexity?.findings)) {
    if (finding?.introduced === true || finding?.attribution === 'worsened') {
      yield {
        kind: 'complexity',
        attribution: finding.attribution === 'worsened' ? 'worsened' : 'introduced',
        name: displayIdentifier(finding.name),
        ...location(finding.path, finding.line),
      };
    }
  }
}

function* v3DuplicationIdentities(report) {
  for (const group of list(report.duplication?.clone_groups)) {
    if (group?.introduced !== true) continue;
    const locations = list(group.instances).filter(instance => typeof instance?.file === 'string').slice(0, 2);
    if (locations.length) {
      yield { kind: 'duplication', attribution: 'introduced', locations: locations.map(instance =>
        location(instance.file, instance.start_line)) };
    }
  }
}

function* v3DeadCodeIdentities(report) {
  for (const [rule, issues] of Object.entries(record(report.dead_code) ? report.dead_code : {})) {
    for (const issue of list(issues)) {
      const identity = v3DeadCodeIdentity(rule, issue);
      if (identity) yield identity;
    }
  }
}

function v3DeadCodeIdentity(rule, issue) {
  const file = issue?.path ?? issue?.file;
  if (issue?.introduced !== true || typeof file !== 'string') return null;
  return {
    kind: v3ArchitectureRules.has(rule) ? 'architecture' : 'dead_code',
    attribution: 'introduced', rule: displayIdentifier(rule), ...location(file, issue.line),
  };
}

const v4ComplexityRules = new Set([
  'high-cyclomatic-complexity', 'high-cognitive-complexity', 'high-crap-score', 'long-file',
]);

function findingSeverity(finding, details) {
  if (typeof finding?.severity === 'string') return displayIdentifier(finding.severity);
  if (typeof details?.effective_severity === 'string') return displayIdentifier(details.effective_severity);
  return null;
}

function v4ComplexityIdentity(finding) {
  const details = record(finding?.details) ? finding.details : {};
  const worsened = details.attribution === 'worsened';
  if (!v4ComplexityRules.has(finding?.rule) || (details.introduced !== true && !worsened)) return null;
  return {
    kind: 'complexity', attribution: worsened ? 'worsened' : 'introduced',
    name: displayIdentifier(details.name ?? finding.rule),
    ...location(finding.location?.path ?? details.path, finding.location?.line ?? details.line),
    severity: findingSeverity(finding, details),
  };
}

function* v4ComplexityIdentities(report) {
  for (const finding of list(report.health?.findings)) {
    const identity = v4ComplexityIdentity(finding);
    if (identity) yield identity;
  }
}

function v4DuplicationIdentity(finding) {
  const details = finding?.details;
  if (finding?.rule !== 'code-duplication' || details?.introduced !== true) return null;
  const instances = list(details.instances).filter(instance => typeof instance?.file === 'string').slice(0, 2);
  if (!instances.length) return null;
  return {
    kind: 'duplication', attribution: 'introduced',
    locations: instances.map(instance => location(instance.file, instance.start_line)),
    severity: findingSeverity(finding, details),
  };
}

function* v4DuplicationIdentities(report) {
  for (const finding of list(report.duplication?.findings)) {
    const identity = v4DuplicationIdentity(finding);
    if (identity) yield identity;
  }
}

function v4CodeIdentity(finding, kind) {
  const details = record(finding?.details) ? finding.details : {};
  const introduced = kind === 'architecture'
    ? finding?.introduced === true || details.introduced === true
    : details.introduced === true;
  const file = finding?.location?.path ?? details.path;
  if (!introduced || typeof file !== 'string') return null;
  return {
    kind, attribution: 'introduced', rule: displayIdentifier(finding.rule),
    ...location(file, finding.location?.line ?? details.line),
    severity: findingSeverity(finding, details),
  };
}

function* v4DeadCodeIdentities(report) {
  for (const finding of list(report.dead_code?.findings)) {
    const identity = v4CodeIdentity(finding, 'dead_code');
    if (identity) yield identity;
  }
}

function* v4ArchitectureIdentities(report) {
  for (const finding of list(report.architecture?.findings)) {
    const identity = v4CodeIdentity(finding, 'architecture');
    if (identity) yield identity;
  }
}

function architectureCounts(report) {
  const findings = list(report.architecture?.findings);
  const introduced = findings.filter(finding => finding?.introduced === true || finding?.details?.introduced === true).length;
  const inherited = findings.filter(finding => finding?.introduced === false || finding?.details?.introduced === false).length;
  return { introduced, inherited };
}

function findingIdentities(report, version) {
  if (version === '3.59.1') return [
    ...v3ComplexityIdentities(report), ...v3DuplicationIdentities(report), ...v3DeadCodeIdentities(report),
  ];
  return [
    ...v4ComplexityIdentities(report), ...v4DuplicationIdentities(report), ...v4DeadCodeIdentities(report),
    ...v4ArchitectureIdentities(report),
  ];
}

function normalizeAudit(report, version, stylingMode) {
  const attribution = { ...report.attribution };
  if (version === '4.0.1') {
    const architecture = architectureCounts(report);
    attribution.architecture_introduced = architecture.introduced;
    attribution.architecture_inherited = architecture.inherited;
  }
  return {
    version,
    adapter: version === '3.59.1' ? 'fallow-3.59.1-schema-15' : 'fallow-4.0.1-protocol-1-schema-1',
    source_protocol_version: report.protocol_version ?? null,
    source_schema_version: report.schema_version,
    styling_mode: version === '4.0.1' ? stylingMode : null,
    verdict: report.verdict,
    changed_files_count: report.changed_files_count,
    base_ref: report.base_ref,
    head_sha: report.head_sha,
    attribution,
    findings: findingIdentities(report, version),
  };
}

function formatFinding(finding) {
  switch (finding.kind) {
    case 'complexity':
      return (finding.attribution === 'worsened' ? 'Worsened' : 'Introduced')
        + ' complexity: ' + formatLocation(finding) + ' — `' + finding.name + '`';
    case 'duplication':
      return 'Introduced duplication: ' + finding.locations.map(formatLocation).join(' and ');
    case 'dead_code':
      return 'Introduced dead code (`' + finding.rule + '`): ' + formatLocation(finding);
    case 'architecture':
      return 'Introduced architecture (`' + finding.rule + '`): ' + formatLocation(finding);
  }
}

// Retain a bounded structured projection rather than copying source fragments,
// arbitrary diagnostics or suggested commands into a downloadable artifact.
export function artifactReport(result, base, head) {
  const { report } = result;
  if (!report) throw new Error('Cannot retain an invalid audit.');
  const findings = report.findings.slice(0, maxArtifactFindings);
  return {
    kind: 'fallow-ci-audit-summary', schema_version: 2,
    adapter: report.adapter,
    source_protocol_version: report.source_protocol_version,
    source_schema_version: report.source_schema_version,
    styling_mode: report.styling_mode,
    fallow_version: report.version,
    verdict: report.verdict, base_ref: base, head_sha: head,
    changed_files_count: report.changed_files_count,
    attribution: Object.fromEntries(attributionCounts.filter(key => count(report.attribution[key]))
      .map(key => [key, report.attribution[key]])),
    findings, findings_truncated: report.findings.length > maxArtifactFindings,
  };
}

export function summarize(result) {
  const lines = ['## Fallow: ' + result.label, '', result.reason];
  if (result.report) {
    const { attribution, changed_files_count } = result.report;
    lines.push('', 'Changed files: ' + changed_files_count, '',
      '| Analysis | Introduced | Inherited |', '| --- | ---: | ---: |');
    for (const [key, label] of [['dead_code', 'Dead code'], ['architecture', 'Architecture'], ['complexity', 'Complexity'], ['duplication', 'Duplication'], ['styling', 'Styling']]) {
      const measured = suffix => count(attribution[key + '_' + suffix]) ? attribution[key + '_' + suffix] : 'Not reported';
      lines.push('| ' + label + ' | ' + measured('introduced') + ' | ' + measured('inherited') + ' |');
    }
    if (count(attribution.complexity_worsened)) lines.push('', 'Worsened complexity: ' + attribution.complexity_worsened);
    if (count(attribution.diff_risk_introduced)) lines.push('', 'Introduced diff risks: ' + attribution.diff_risk_introduced);
    const examples = [];
    for (const finding of result.report.findings) {
      if (examples.length === maxExamples) break;
      examples.push('- ' + formatFinding(finding));
    }
    if (examples.length) lines.push('', 'Examples of introduced or worsened findings (up to 10):', '', ...examples);
    lines.push('', 'See the audit log for all findings and the CI artifact for bounded structured finding identities; inherited debt is not a merge gate.');
  }
  return lines.join('\n') + '\n';
}

function hasUniqueHead(prefix, expected) {
  try {
    // Fallow 3.57–3.59 emits an abbreviated SHA. Require it to identify exactly
    // the checked-out commit, not merely share a textual prefix with the head.
    const matches = execFileSync('git', ['rev-parse', '--disambiguate=' + prefix],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return matches === expected;
  } catch {
    return false;
  }
}

function logSummary(summary) {
  console.log(summary);
  if (!process.env.GITHUB_STEP_SUMMARY) return;
  try {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  } catch {
    console.log('::warning::Could not write Fallow job summary; verdict preserved in the audit log.');
  }
}

function logProtected(value) {
  // Disable workflow commands for PR-controlled paths/messages in raw output.
  const token = randomUUID();
  console.log('::stop-commands::' + token);
  try {
    console.log(value);
  } finally {
    console.log('::' + token + '::');
  }
}

function validatedResult(file, status, base, head, expectedVersion, stylingMode) {
  let report;
  try { report = JSON.parse(readFileSync(file, 'utf8')); } catch { /* classify incomplete output */ }
  const result = classifyAudit(report, /^\d+$/.test(status ?? '') ? Number(status) : 2, base, head, expectedVersion, stylingMode);
  if (result.report && !hasUniqueHead(result.report.head_sha, head)) {
    return { label: 'Audit execution error', reason: 'Reported head SHA does not uniquely resolve to the expected commit.', exit: 2 };
  }
  return result;
}

function retainArtifact(result, artifact, base, head) {
  if (!result.report || !artifact) return result;
  try {
    // Only validated, exact-head reports are retained. An existing path is
    // not overwritten, since it might contain stale or untrusted content.
    writeFileSync(artifact, JSON.stringify(artifactReport(result, base, head), null, 2) + '\n', {
      mode: 0o600, flag: 'wx',
    });
    return result;
  } catch {
    return { label: 'Audit execution error', reason: 'Cannot retain validated audit report.', exit: 2 };
  }
}

function logDiagnostics(file) {
  if (!file) return true;
  try {
    const diagnostics = readFileSync(file, 'utf8');
    if (diagnostics) logProtected(diagnostics);
    return true;
  } catch {
    return false;
  }
}

function main() {
  const [file, status, base, head, artifact, diagnostics, expectedVersion, stylingMode = 'enabled'] = process.argv.slice(2);
  const result = logDiagnostics(diagnostics)
    ? retainArtifact(validatedResult(file, status, base, head, expectedVersion, stylingMode), artifact, base, head)
    : { label: 'Audit execution error', reason: 'Cannot read audit diagnostics.', exit: 2 };
  logSummary(summarize(result));
  if (result.rawReport) logProtected(JSON.stringify(result.rawReport, null, 2));
  if (result.exit) console.log('::error::' + result.reason);
  else if (result.label !== 'Clean') console.log('::warning::Fallow ' + result.label + '. Review the audit report.');
  process.exitCode = result.exit;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
