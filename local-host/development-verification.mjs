// Acceptance commands run with a private filesystem and environment. A missing or denied
// sandbox is a failed check, never permission to execute the command on the host.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const exec = promisify(execFile);

export function verificationSandbox({ command, workspace, nodePath = process.execPath }) {
  const nodeBin = dirname(nodePath), nodeRoot = dirname(nodeBin);
  const args = ['--unshare-all', '--die-with-parent', '--new-session', '--clearenv'];
  for (const path of ['/usr', '/bin', '/lib', '/lib64']) if (existsSync(path)) args.push('--ro-bind', path, path);
  // A user-installed Node distribution is a runtime, not access to its user's home.
  if (!nodeRoot.startsWith('/usr/') && nodeRoot !== '/usr') args.push('--ro-bind', nodeRoot, nodeRoot);
  for (const path of ['/etc/ld.so.cache', '/etc/alternatives']) if (existsSync(path)) args.push('--ro-bind', path, path);
  args.push('--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp', '--dir', '/tmp/verification-home',
    '--bind', resolve(workspace), resolve(workspace), '--chdir', resolve(workspace),
    '--setenv', 'PATH', `${nodeBin}:/usr/local/bin:/usr/bin:/bin`,
    '--setenv', 'HOME', '/tmp/verification-home', '--setenv', 'TMPDIR', '/tmp',
    '--setenv', 'LANG', 'C.UTF-8', '--setenv', 'CI', '1', '--', ...command);
  return { executable: '/usr/bin/bwrap', args };
}

export async function runVerificationCommand({ command, workspace, timeoutMs, signal }) {
  const sandbox = verificationSandbox({ command, workspace });
  try {
    const result = await exec(sandbox.executable, sandbox.args, {
      cwd: workspace, encoding: 'utf8', timeout: timeoutMs, signal, maxBuffer: 64000,
      env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    });
    return { ...result, sandbox: 'bubblewrap' };
  } catch (error) {
    // bwrap returns an ordinary failed exit for initialization errors. Keep those
    // distinct from a repository test that actually ran and failed.
    if (typeof error.code === 'string' || /(?:^|\n)bwrap:/.test(String(error.stderr ?? ''))) {
      error.name = 'VerificationSandboxError';
      error.message = 'Verification sandbox is unavailable; the acceptance command was not run without confinement. ' + String(error.stderr ?? error.code ?? '').trim().slice(0, 1000);
    }
    throw error;
  }
}
