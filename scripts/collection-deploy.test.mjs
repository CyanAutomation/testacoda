import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

function workflow(name) {
  return parse(readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8'));
}

test('production deployment runs for every main push, including static asset changes', () => {
  const config = workflow('deploy-collection.yml');
  assert.deepEqual(config.on.push.branches, ['main']);
  assert.equal(config.on.push.paths, undefined);
  assert.equal(config.on.push['paths-ignore'], undefined);
  assert.ok(config.on.workflow_dispatch !== undefined);
  assert.equal(config.on.pull_request, undefined);
  assert.equal(config.on.pull_request_target, undefined);
  assert.match(config.jobs.verify.if, /refs\/heads\/main/);
});

test('deployment requires verification and uses the portfolio deploy script', () => {
  const config = workflow('deploy-collection.yml');
  assert.equal(config.jobs.deploy.needs, 'verify');
  const verify = config.jobs.verify.steps.map(step => step.run || '').join('\n');
  assert.match(verify, /npm --prefix portfolio run check/);
  assert.match(verify, /git diff --exit-code -- portfolio\/public\/app\.js portfolio-backup\/index\.html/);
  const deploy = config.jobs.deploy.steps.find(step => step.run === 'npm --prefix portfolio run deploy');
  assert.ok(deploy);
  assert.equal(deploy.env.CLOUDFLARE_API_TOKEN, '${{ secrets.CLOUDFLARE_API_TOKEN }}');
  assert.equal(deploy.env.CLOUDFLARE_ACCOUNT_ID, '${{ vars.CLOUDFLARE_ACCOUNT_ID }}');
  assert.ok(config.jobs.deploy.steps.some(step => step.run === 'node scripts/verify-collection-live.mjs'));
});

test('pull request CI checks generated browser assets without deploying', () => {
  const config = workflow('ci.yml');
  const steps = config.jobs.portfolio.steps.map(step => step.run || '').join('\n');
  assert.match(steps, /npm run check/);
  assert.match(steps, /git diff --exit-code/);
  assert.doesNotMatch(steps, /run deploy/);
});

test('production deployment does not restore dependency caches', () => {
  const config = workflow('deploy-collection.yml');
  for (const job of [config.jobs.verify, config.jobs.deploy]) {
    const setup = job.steps.find(step => step.uses?.startsWith('actions/setup-node@'));
    assert.equal(setup.with.cache, undefined);
    assert.equal(setup.with['package-manager-cache'], false);
  }
});
