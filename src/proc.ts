// Run ffmpeg/whisper-cli with execa: argument arrays only (never a shell), and on
// timeout the whole process tree is killed, so no helper processes can linger.

import { execa } from "execa";

export class ProcessTimeout extends Error {
  override name = "ProcessTimeout";
}

export interface RunOptions {
  timeoutMs: number;
}

export interface RunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

export async function runProcess(cmd: string, args: readonly string[], opts: RunOptions): Promise<RunResult> {
  const subprocess = execa(cmd, args, {
    stdin: "ignore",
    reject: false,
    timeout: opts.timeoutMs,
    killSignal: "SIGKILL",
    killDescendants: true,
    maxBuffer: 10 * 1024 * 1024,
  });
  const res = await subprocess;
  // Make sure nothing from the process group survives the main process.
  subprocess.kill("SIGKILL");
  if (res.timedOut) throw new ProcessTimeout(`timed out after ${Math.round(opts.timeoutMs / 1000)} s`);
  // No exit code and no signal: it never ran (for example, not found).
  if (res.failed && res.exitCode === undefined && res.signal === undefined) {
    throw new Error(`could not run ${cmd}: ${res.originalMessage ?? res.shortMessage}`);
  }
  return { code: res.exitCode ?? null, signal: res.signal ?? null, stdout: res.stdout, stderr: res.stderr };
}
