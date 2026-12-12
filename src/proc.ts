// Run an external program safely: argument arrays only (never a shell), its own
// process group, captured and size-capped output, and on timeout the whole group
// is killed (so children such as ffmpeg helpers cannot linger).

import { spawn } from "node:child_process";

export class ProcessTimeout extends Error {
  override name = "ProcessTimeout";
}

export class ProgramNotFound extends Error {
  override name = "ProgramNotFound";
}

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  input?: string;
  timeoutMs: number;
  /** Max bytes kept per stream (the rest is dropped). */
  maxOutput?: number;
}

export interface RunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // group already gone
  }
}

// Kill running children if the bot itself exits.
const running = new Set<number>();
process.once("exit", () => {
  for (const pid of running) killGroup(pid);
});

export function runProcess(cmd: string, args: readonly string[], opts: RunOptions): Promise<RunResult> {
  const maxOutput = opts.maxOutput ?? 10 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, [...args], {
      cwd: opts.cwd,
      env: opts.env as NodeJS.ProcessEnv | undefined,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      detached: true, // new process group, so we can kill it as a whole
    });
    if (child.pid !== undefined) running.add(child.pid);

    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outLen = 0;
    let errLen = 0;
    let timedOut = false;
    let settled = false;

    child.stdout.on("data", (d: Buffer) => {
      if (outLen < maxOutput) out.push(d.subarray(0, maxOutput - outLen));
      outLen += d.length;
    });
    child.stderr.on("data", (d: Buffer) => {
      if (errLen < maxOutput) err.push(d.subarray(0, maxOutput - errLen));
      errLen += d.length;
    });

    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid);
    }, opts.timeoutMs);

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (child.pid !== undefined) running.delete(child.pid);
      fn();
    };

    child.on("error", (e: NodeJS.ErrnoException) => {
      finish(() => reject(e.code === "ENOENT" ? new ProgramNotFound(`program not found: ${cmd}`) : e));
    });
    child.on("close", (code, signal) => {
      // Make sure nothing from the group survives the main process.
      killGroup(child.pid);
      finish(() => {
        if (timedOut) {
          reject(new ProcessTimeout(`timed out after ${Math.round(opts.timeoutMs / 1000)} s`));
          return;
        }
        resolve({
          code,
          signal,
          stdout: Buffer.concat(out).toString("utf8"),
          stderr: Buffer.concat(err).toString("utf8"),
        });
      });
    });

    child.stdin.on("error", () => {
      // The program may exit without reading stdin (EPIPE); the exit code tells the story.
    });
    child.stdin.end(opts.input ?? "");
  });
}
