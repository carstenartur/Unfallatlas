'use strict';

const fs = require('node:fs');
const path = require('node:path');

jest.mock('node:child_process', () => ({
  spawnSync: jest.fn(),
}));

const childProcess = require('node:child_process');
const installer = require('../../scripts/install-playwright-browsers.cjs');

const ROOT = path.resolve(__dirname, '../..');

describe('Shared Playwright browser installation contract', () => {
  const managedEnvironmentKeys = [
    'SKIP_PLAYWRIGHT_INSTALL',
    'PLAYWRIGHT_INSTALL_SYSTEM_DEPS',
    'PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT',
  ];
  const originalEnvironment = Object.fromEntries(
    managedEnvironmentKeys.map((key) => [key, process.env[key]])
  );

  beforeEach(() => {
    childProcess.spawnSync.mockReset();
    childProcess.spawnSync.mockReturnValue({ status: 0, error: null });
    managedEnvironmentKeys.forEach((key) => delete process.env[key]);
  });

  afterAll(() => {
    for (const key of managedEnvironmentKeys) {
      const value = originalEnvironment[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  test('installs pinned Chromium without invoking APT by default', () => {
    const result = installer.installBrowsers(['chromium']);

    expect(result).toMatchObject({
      skipped: false,
      browsers: ['chromium'],
      withSystemDependencies: false,
    });
    expect(childProcess.spawnSync).toHaveBeenCalledTimes(1);
    const [command, args, options] = childProcess.spawnSync.mock.calls[0];
    expect(command).toBe(process.execPath);
    expect(args.slice(-2)).toEqual(['install', 'chromium']);
    expect(args).not.toContain('--with-deps');
    expect(options.timeout).toBe(installer.PLAYWRIGHT_INSTALL_TIMEOUT_MS);
    expect(options.killSignal).toBe('SIGTERM');
    expect(options.env.PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT)
      .toBe(installer.DEFAULT_DOWNLOAD_CONNECTION_TIMEOUT_MS);
  });

  test('installs the complete extended browser matrix through the same bounded path', () => {
    installer.installBrowsers(['chromium', 'firefox', 'webkit', 'chromium']);

    const args = childProcess.spawnSync.mock.calls[0][1];
    expect(args.slice(-4)).toEqual(['install', 'chromium', 'firefox', 'webkit']);
    expect(args).not.toContain('--with-deps');
  });

  test('allows system dependency installation only through an explicit opt-in', () => {
    process.env.PLAYWRIGHT_INSTALL_SYSTEM_DEPS = 'true';

    installer.installBrowsers(['chromium']);

    const args = childProcess.spawnSync.mock.calls[0][1];
    if (process.platform === 'linux') {
      expect(args.slice(-3)).toEqual(['install', '--with-deps', 'chromium']);
    } else {
      expect(args.slice(-2)).toEqual(['install', 'chromium']);
      expect(args).not.toContain('--with-deps');
    }
  });

  test.each([
    'E: Failed to fetch https://mirrors.edge.kernel.org/ubuntu/pool/main/libs/libsndfile1.deb 404 Not Found\n',
    'E: Failed to fetch mirror+file:/etc/apt/apt-mirrors.txt/pool/main/libs/libsndfile/libsndfile1_1.2.2-4ubuntu0.26.04.1_amd64v3.deb  404  Not Found [IP: 91.189.92.24 443]\n',
  ])('refreshes stale Ubuntu package indexes once for %s', (aptError) => {
    if (process.platform !== 'linux') return;
    process.env.PLAYWRIGHT_INSTALL_SYSTEM_DEPS = '1';
    const stale = {
      status: 1,
      stdout: 'Installing dependencies...\nHit: https://mirrors.edge.kernel.org/ubuntu resolute InRelease\n',
      stderr: aptError,
    };
    childProcess.spawnSync.mockReturnValueOnce(stale)
      .mockReturnValueOnce({ status: 0 })
      .mockReturnValueOnce({ status: 0 });

    expect(installer.installBrowsers(['chromium', 'firefox', 'webkit'])).toMatchObject({
      skipped: false, withSystemDependencies: true,
    });
    expect(childProcess.spawnSync).toHaveBeenCalledTimes(3);
    const [resetCommand, resetArgs, resetOptions] = childProcess.spawnSync.mock.calls[1];
    expect(['sh', 'sudo']).toContain(resetCommand);
    expect(resetArgs).toContain(path.join(ROOT, 'scripts/configure-ubuntu-mirrors.sh'));
    if (resetCommand === 'sudo') {
      expect(resetArgs).toEqual(['-n', 'env', 'UNFALLATLAS_APT_OFFICIAL_ONLY=1',
        'sh', path.join(ROOT, 'scripts/configure-ubuntu-mirrors.sh')]);
    } else expect(resetOptions.env.UNFALLATLAS_APT_OFFICIAL_ONLY).toBe('1');
    const [, firstArgs, firstOptions] = childProcess.spawnSync.mock.calls[0];
    const [, retryArgs, retryOptions] = childProcess.spawnSync.mock.calls[2];
    expect(retryArgs).toEqual(firstArgs);
    expect(firstOptions.encoding).toBe('utf8');
    expect(retryOptions.timeout).toBeGreaterThan(0);
    expect(retryOptions.timeout).toBeLessThanOrEqual(firstOptions.timeout);
  });

  test('fails after the single Ubuntu mirror recovery attempt', () => {
    if (process.platform !== 'linux') return;
    process.env.PLAYWRIGHT_INSTALL_SYSTEM_DEPS = '1';
    const stale = { status: 1,
      stderr: 'E: Failed to fetch https://archive.ubuntu.com/ubuntu/pool/pkg.deb 404 Not Found\n' };
    childProcess.spawnSync.mockReturnValueOnce(stale)
      .mockReturnValueOnce({ status: 0 })
      .mockReturnValueOnce(stale);

    expect(() => installer.installBrowsers(['chromium'])).toThrow(/Browser installation failed/);
    expect(childProcess.spawnSync).toHaveBeenCalledTimes(3);
  });

  test.each([
    { status: 1, stderr: 'E: Failed to fetch https://archive.ubuntu.com/ubuntu/pool/pkg.deb 403 Forbidden' },
    { status: 1, stderr: 'Download failed: server returned code 404 from https://cdn.playwright.dev/chromium.zip' },
    { status: 1, stderr: 'E: Could not get lock /var/lib/dpkg/lock-frontend' },
    { status: 1, stderr: 'E: Failed to fetch mirror+file:/tmp/unrelated-mirrors.txt/pool/pkg.deb 404 Not Found' },
    { status: null, error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }),
      stderr: 'E: Failed to fetch https://archive.ubuntu.com/ubuntu/pool/pkg.deb 404 Not Found' },
  ])('does not repeat non-recoverable installer failures', (failure) => {
    process.env.PLAYWRIGHT_INSTALL_SYSTEM_DEPS = '1';
    childProcess.spawnSync.mockReturnValue(failure);
    expect(() => installer.installBrowsers(['chromium'])).toThrow();
    expect(childProcess.spawnSync).toHaveBeenCalledTimes(1);
  });

  test('does not reset mirrors after the shared installation time budget is exhausted', () => {
    if (process.platform !== 'linux') return;
    process.env.PLAYWRIGHT_INSTALL_SYSTEM_DEPS = '1';
    childProcess.spawnSync.mockReturnValue({ status: 1,
      stderr: 'E: Failed to fetch https://archive.ubuntu.com/ubuntu/pool/pkg.deb 404 Not Found' });
    const clock = jest.spyOn(Date, 'now').mockReturnValueOnce(0)
      .mockReturnValue(installer.PLAYWRIGHT_INSTALL_TIMEOUT_MS + 1);
    try {
      expect(() => installer.installBrowsers(['chromium'])).toThrow(/installation exceeded/);
      expect(childProcess.spawnSync).toHaveBeenCalledTimes(1);
    } finally { clock.mockRestore(); }
  });

  test('does not retry the install if restoring official mirrors fails', () => {
    if (process.platform !== 'linux') return;
    process.env.PLAYWRIGHT_INSTALL_SYSTEM_DEPS = '1';
    childProcess.spawnSync.mockReturnValueOnce({ status: 1,
      stderr: 'E: Failed to fetch https://archive.ubuntu.com/ubuntu/pool/pkg.deb 404 Not Found' })
      .mockReturnValueOnce({ status: 1 });
    expect(() => installer.installBrowsers(['chromium'])).toThrow(/official Ubuntu mirrors/);
    expect(childProcess.spawnSync).toHaveBeenCalledTimes(2);
  });

  test('retains the explicit skip contract for pre-provisioned environments', () => {
    process.env.SKIP_PLAYWRIGHT_INSTALL = '1';

    const result = installer.installBrowsers(['chromium', 'firefox']);

    expect(result).toMatchObject({
      skipped: true,
      browsers: ['chromium', 'firefox'],
    });
    expect(childProcess.spawnSync).not.toHaveBeenCalled();
  });

  test('fails closed after the bounded browser-install timeout', () => {
    const timeoutError = Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' });
    childProcess.spawnSync.mockReturnValue({ status: null, error: timeoutError });

    expect(() => installer.installBrowsers(['chromium'])).toThrow(
      `Browser installation exceeded ${installer.PLAYWRIGHT_INSTALL_TIMEOUT_MS} ms`
    );
  });

  test('rejects unrecognised browser names before starting a process', () => {
    expect(() => installer.installBrowsers(['chromium', 'unknown-browser']))
      .toThrow(/Unsupported Playwright browser/);
    expect(childProcess.spawnSync).not.toHaveBeenCalled();
  });

  test('Pages and extended E2E use the shared installer without implicit system dependencies', () => {
    const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const pagesGate = fs.readFileSync(
      path.join(ROOT, 'scripts/run-pages-quality-gate.cjs'),
      'utf8'
    );

    expect(packageJson.scripts['qa:e2e:prepare'])
      .toContain('node scripts/install-playwright-browsers.cjs chromium firefox webkit');
    expect(packageJson.scripts['qa:e2e:prepare']).not.toContain('--with-deps');
    expect(pagesGate).toContain("installBrowsers(['chromium'])");
    expect(pagesGate).not.toContain("args.push('--with-deps')");
  });
});
