'use strict';

const { execFileSync } = require('node:child_process');

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function withoutRuntimeVersions(pom) {
  return pom.replace(/(<(node|npm)\.version>)[^<]*(<\/\2\.version>)/g, '$1$3');
}

function withoutNodeImageVersions(dockerfile) {
  // Retain the distribution suffix, digest, stage name and all instructions.
  // A concurrent behavior or base-image change must still acquire evidence.
  return dockerfile.replace(/^(FROM[ \t]+node:)\d+\.\d+\.\d+(?=[ \t\r\n@-]|$)/gm, '$1<version>');
}

function selectLiveQa({ base = process.env.BONN_BASE_SHA, head = process.env.BONN_HEAD_SHA } = {}) {
  for (const sha of [base, head]) {
    if (!/^[a-f0-9]{40}$/i.test(sha || '')) throw new Error('Bonn QA scope requires immutable base and head commit SHAs.');
    git('cat-file', '-e', `${sha}^{commit}`);
  }
  const changed = git('diff', '--name-only', '-z', base, head, '--').split('\0').filter(Boolean);
  let required = true;
  // Node/npm version changes are covered by the canonical local contracts.
  // Every OParl source/profile change retains the live acceptance. Keep this
  // exception narrow: unfamiliar files or unavailable revisions never skip it.
  if (changed.includes('pom.xml') && changed.every(file => ['pom.xml', 'Dockerfile'].includes(file))) {
    const previousPom = git('show', `${base}:pom.xml`);
    const candidatePom = git('show', `${head}:pom.xml`);
    const runtimeOnlyPom = withoutRuntimeVersions(previousPom) === withoutRuntimeVersions(candidatePom);
    const runtimeOnlyDocker = !changed.includes('Dockerfile')
      || withoutNodeImageVersions(git('show', `${base}:Dockerfile`))
        === withoutNodeImageVersions(git('show', `${head}:Dockerfile`));
    required = !runtimeOnlyPom || !runtimeOnlyDocker;
  }
  return { base, head, changed, required };
}

function main() {
  const { required } = selectLiveQa();
  process.stdout.write(`required=${required}\n`);
  process.stderr.write(required
    ? '[bonn-live-scope] Source or Maven contract change requires public OParl evidence.\n'
    : '[bonn-live-scope] Runtime-only update; existing local contracts cover this change.\n');
}

if (require.main === module) {
  try { main(); }
  catch (error) {
    process.stderr.write(`[bonn-live-scope] ${error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { selectLiveQa, withoutRuntimeVersions };
