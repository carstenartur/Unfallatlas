'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const PLAYWRIGHT_INSTALL_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_DOWNLOAD_CONNECTION_TIMEOUT_MS = '120000';
const SUPPORTED_BROWSERS = new Set(['chromium', 'firefox', 'webkit']);

function cleanBrowsers(values) {
  const browsers = [...new Set((Array.isArray(values) ? values : [])
    .map((value) => String(value || '').trim().toLowerCase())
    .filter(Boolean))];
  if (!browsers.length) return ['chromium'];

  const unsupported = browsers.filter((browser) => !SUPPORTED_BROWSERS.has(browser));
  if (unsupported.length) {
    throw new Error(`Unsupported Playwright browser(s): ${unsupported.join(', ')}`);
  }
  return browsers;
}

function playwrightCli() {
  const packageEntry = require.resolve('@playwright/test');
  return path.join(path.dirname(packageEntry), 'cli.js');
}

function display(command, args) {
  return [command, ...args]
    .map((value) => /\s/.test(value) ? JSON.stringify(value) : value)
    .join(' ');
}

function installBrowsers(requestedBrowsers = ['chromium']) {
  const browsers = cleanBrowsers(requestedBrowsers);
  if (/^(1|true)$/i.test(process.env.SKIP_PLAYWRIGHT_INSTALL || '')) {
    process.stdout.write(
      `[playwright-install] Skipped ${browsers.join(', ')} by SKIP_PLAYWRIGHT_INSTALL.\n`
    );
    return { skipped: true, browsers, withSystemDependencies: false };
  }

  const withSystemDependencies = process.platform === 'linux'
    && /^(1|true)$/i.test(process.env.PLAYWRIGHT_INSTALL_SYSTEM_DEPS || '');
  const args = [playwrightCli(), 'install'];
  if (withSystemDependencies) args.push('--with-deps');
  args.push(...browsers);

  if (process.platform === 'linux' && !withSystemDependencies) {
    process.stdout.write(
      '[playwright-install] Installing pinned browsers without mutating APT sources. '
        + 'Set PLAYWRIGHT_INSTALL_SYSTEM_DEPS=1 only on a deliberately provisioned Linux host.\n'
    );
  }
  process.stdout.write(`[playwright-install] $ ${display(process.execPath, args)}\n`);

  const deadline = Date.now() + PLAYWRIGHT_INSTALL_TIMEOUT_MS;
  const options = {
    cwd: ROOT,
    stdio: withSystemDependencies ? ['inherit', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    shell: false,
    timeout: PLAYWRIGHT_INSTALL_TIMEOUT_MS,
    killSignal: 'SIGTERM',
    env: {
      ...process.env,
      PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT:
        process.env.PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT
        || DEFAULT_DOWNLOAD_CONNECTION_TIMEOUT_MS,
    },
  };
  const runInstall = (timeout) => {
    const result = spawnSync(process.execPath, args, { ...options, timeout });
    // Capture only explicitly requested APT provisioning so an expired mirror
    // index can be recognised. Keep both streams in the job's diagnostics.
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    return result;
  };
  let result = runInstall(PLAYWRIGHT_INSTALL_TIMEOUT_MS);
  const aptNotFound = /(?:^|\n)E:\s+Failed to fetch\s+(?:https?:\/\/\S+\/ubuntu\/|mirror\+file:\/etc\/apt\/(?:apt-mirrors|ua-ubuntu-mirrors|apt-security-mirrors)\.txt\/)\S+[^\r\n]*\b404\b/i
    .test(`${result.stdout || ''}\n${result.stderr || ''}`);
  if (withSystemDependencies && !result.error && result.status !== 0 && aptNotFound) {
    // A mirror can serve a valid but stale index whose .deb files have already
    // disappeared. Re-running against that mirror repeats the same failure.
    // Restore official mirrors once; Playwright then refreshes their indexes.
    const remaining = () => Math.max(0, deadline - Date.now());
    if (remaining() === 0) {
      throw new Error(`[playwright-install] Browser installation exceeded ${PLAYWRIGHT_INSTALL_TIMEOUT_MS} ms.`);
    }
    process.stderr.write('[playwright-install] Ubuntu package returned 404; retrying once with refreshed official mirrors.\n');
    const configure = path.join(ROOT, 'scripts/configure-ubuntu-mirrors.sh');
    const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    const reset = spawnSync(isRoot ? 'sh' : 'sudo', isRoot ? [configure]
      : ['-n', 'env', 'UNFALLATLAS_APT_OFFICIAL_ONLY=1', 'sh', configure], {
      cwd: ROOT,
      stdio: 'inherit',
      shell: false,
      timeout: Math.max(1, Math.min(30_000, remaining())),
      killSignal: 'SIGTERM',
      env: { ...process.env, UNFALLATLAS_APT_OFFICIAL_ONLY: '1' },
    });
    if (reset.error || reset.status !== 0) {
      throw new Error('[playwright-install] Could not restore official Ubuntu mirrors.', { cause: reset.error });
    }
    if (remaining() === 0) {
      throw new Error(`[playwright-install] Browser installation exceeded ${PLAYWRIGHT_INSTALL_TIMEOUT_MS} ms.`);
    }
    result = runInstall(Math.max(1, remaining()));
  }

  if (result.error) {
    if (result.error.code === 'ETIMEDOUT') {
      throw new Error(
        `[playwright-install] Browser installation exceeded ${PLAYWRIGHT_INSTALL_TIMEOUT_MS} ms and was terminated.`,
        { cause: result.error }
      );
    }
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `[playwright-install] Browser installation failed with exit code ${result.status}: `
        + display(process.execPath, args)
    );
  }

  return { skipped: false, browsers, withSystemDependencies };
}

if (require.main === module) {
  try {
    installBrowsers(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error && error.stack ? error.stack : error}\n`);
    process.exitCode = 1;
  }
}

module.exports = {
  DEFAULT_DOWNLOAD_CONNECTION_TIMEOUT_MS,
  PLAYWRIGHT_INSTALL_TIMEOUT_MS,
  cleanBrowsers,
  installBrowsers,
  playwrightCli,
};
