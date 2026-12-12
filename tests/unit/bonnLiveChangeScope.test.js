/** @jest-environment node */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const SCRIPT = path.join(ROOT, 'scripts/select-bonn-live-qa.cjs');
let directory;
let base;
const pom = '<project><properties><node.version>v26.13.1</node.version>'
  + '<npm.version>11.21.3</npm.version></properties><profiles><profile>'
  + '<id>bonn-oparl-live</id><scope>snapshot</scope></profile></profiles></project>\n';
const dockerfile = 'FROM node:26.13.1-bookworm-slim AS node-toolchain\nWORKDIR /toolchain\n'
  + 'FROM ubuntu:26.04\nCOPY --from=node-toolchain /usr/local/bin/node /usr/local/bin/node\n'
  + 'CMD ["node", "server/start.js"]\n';
const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ua-bonn-change-scope-'));
  git('init', '--quiet');
  git('config', 'user.name', 'QA fixture');
  git('config', 'user.email', 'qa@example.invalid');
  fs.writeFileSync(path.join(directory, 'pom.xml'), pom);
  fs.writeFileSync(path.join(directory, 'Dockerfile'), dockerfile);
  git('add', '.');
  git('commit', '--quiet', '-m', 'Baseline');
  base = git('rev-parse', 'HEAD');
});

afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

function select(changes) {
  for (const [file, text] of Object.entries(changes)) {
    const target = path.join(directory, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
  git('add', '.');
  git('commit', '--quiet', '-m', 'Candidate');
  return spawnSync(process.execPath, [SCRIPT], { cwd: directory, encoding: 'utf8',
    env: { ...process.env, BONN_BASE_SHA: base, BONN_HEAD_SHA: git('rev-parse', 'HEAD') } });
}

test('a Node runtime update does not contact the municipal service', () => {
  const result = select({ 'pom.xml': pom.replace('v26.13.1', 'v26.15.0'),
    Dockerfile: dockerfile.replace('26.13.1', '26.15.0') });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('required=false\n');
});

test.each([
  ['OParl environment', current => current + 'ENV BONN_OPARL_MAX_PAGES=1\n'],
  ['server startup', current => current.replace('server/start.js', 'server/alternate.js')],
  ['Node base distribution', current => current.replace('bookworm-slim', 'alpine')],
  ['Node stage name', current => current.replace('AS node-toolchain', 'AS other-toolchain')],
  ['application base image', current => current.replace('ubuntu:26.04', 'ubuntu:26.10')],
])('a Node bump plus changed %s still requires live evidence', (_description, changeDockerfile) => {
  const result = select({ 'pom.xml': pom.replace('v26.13.1', 'v26.15.0'),
    Dockerfile: changeDockerfile(dockerfile.replace('26.13.1', '26.15.0')) });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('required=true\n');
});

test('an npm runtime update retains local contract tests without live acquisition', () => {
  const result = select({ 'pom.xml': pom.replace('11.21.3', '11.22.0') });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('required=false\n');
});

test('a changed OParl Maven profile still requires live evidence', () => {
  const result = select({ 'pom.xml': pom.replace('snapshot', 'archive') });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('required=true\n');
});

test('source changes alongside a runtime update still require live evidence', () => {
  const result = select({ 'pom.xml': pom.replace('v26.13.1', 'v26.15.0'),
    'server/political-context/providers/bonnOparlClient.js': 'module.exports = {};\n' });
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('required=true\n');
});

test('unknown or untrusted revisions cannot produce a skip result', () => {
  for (const head of ['--help', '0'.repeat(40)]) {
    const result = spawnSync(process.execPath, [SCRIPT], { cwd: directory, encoding: 'utf8',
      env: { ...process.env, BONN_BASE_SHA: base, BONN_HEAD_SHA: head } });
    expect(result.status).not.toBe(0);
    expect(result.stdout).not.toContain('required=false');
  }
});

test('workflow keeps eligibility and live acceptance in the single Maven invocation', () => {
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/bonn-oparl-live.yml'), 'utf8');
  expect(workflow).toContain('fetch-depth: 2');
  expect(workflow).toContain("BONN_OPARL_FILTER_RUNTIME: ${{ github.event_name == 'pull_request' && '1' || '0' }}");
  expect(workflow).toContain('BONN_BASE_SHA: ${{ github.event.pull_request.base.sha }}');
  expect(workflow).toContain('BONN_HEAD_SHA: ${{ github.event.pull_request.head.sha }}');
  expect(workflow).toContain('out/qa/bonn-live-change-scope.json');
  expect(workflow).toContain('run: mvn -B -ntp -N test -Pbonn-oparl-live');
  expect(workflow).toContain("cron: '17 4 * * 2'");
});
