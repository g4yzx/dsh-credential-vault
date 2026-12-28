/**
 * Windows DPAPI bridge. Node has no DPAPI binding, so a one-shot PowerShell
 * child process protects/unprotects the 32-byte local vault key with the
 * current Windows user's credentials. The plaintext key only ever exists in
 * this process' memory and in PowerShell's stdin/stdout.
 */
import { spawn } from 'node:child_process';

const PROTECT =
  'Add-Type -AssemblyName System.Security; ' +
  '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); ' +
  "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser'))";

const UNPROTECT =
  'Add-Type -AssemblyName System.Security; ' +
  '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); ' +
  "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser'))";

/**
 * 不靠 PATH 找 PowerShell：有的终端（比如某些精简 shell）PATH 里没有
 * System32，spawn 会直接 ENOENT。先用 SystemRoot 拼绝对路径，找不到再退回名字。
 */
function powershellPath() {
  const root = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  return `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
}

function runPowerShell(script, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      powershellPath(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.stderr.on('data', (chunk) => {
      err += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      const trimmed = out.trim();
      if (code === 0) resolve(trimmed);
      else reject(new Error(err.trim() || `powershell exited with ${code}`));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

export async function protectKey(key) {
  const b64 = await runPowerShell(PROTECT, key.toString('base64'));
  return Buffer.from(b64, 'base64');
}

export async function unprotectKey(blob) {
  const b64 = await runPowerShell(UNPROTECT, Buffer.from(blob).toString('base64'));
  const key = Buffer.from(b64, 'base64');
  if (key.length !== 32) throw new Error('dpapi: unexpected key length');
  return key;
}

/** Clipboard write through PowerShell so the plaintext never reaches the UI. */
export async function writeClipboard(text) {
  const script =
    '$b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); ' +
    'Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString($b))';
  await runPowerShell(script, Buffer.from(text, 'utf8').toString('base64'));
}
