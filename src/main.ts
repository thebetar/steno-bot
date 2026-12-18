// Entry point: node src/main.ts (the Docker entrypoint runs this).

import { mkdirSync, rmSync } from "node:fs";
import { ConfigError, emailEnabled, loadSettings, secretsOf } from "./config.ts";
import { createApp } from "./bot.ts";
import { logger, setSecrets } from "./log.ts";

const log = logger("main");

async function main(): Promise<void> {
  let settings;
  try {
    settings = loadSettings();
  } catch (err) {
    if (err instanceof ConfigError) {
      log.error(`Configuration problem: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
  setSecrets(secretsOf(settings));
  mkdirSync(settings.dataDir, { recursive: true, mode: 0o700 });

  const app = createApp(settings);
  // Remove leftovers from a previous run that was stopped mid-job.
  rmSync(app.runner.tempRoot, { recursive: true, force: true });
  mkdirSync(app.runner.tempRoot, { recursive: true, mode: 0o700 });
  for (const problem of app.transcriber.problems()) log.warn(problem);

  const worker = app.runner.runForever();

  const shutdown = (signal: string) => {
    log.info(`Received ${signal}, stopping`);
    app.runner.stop();
    void app.bot.stop();
  };
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));

  await app.bot.api.setMyCommands([
    { command: "help", description: "How to use this bot" },
    { command: "email", description: "Set, show or turn off email (/email addr | off)" },
  ]).catch((err: Error) => log.warn("Could not set the command menu:", err.message));

  await app.bot.start({
    drop_pending_updates: false,
    onStart: () => log.info(
      `Bot started: model=${settings.whisperModel}, claude=${settings.claudeBin}, ` +
      `email ${emailEnabled(settings) ? "on" : "off"}, ${settings.allowedUserIds.size} allowed user(s)`,
    ),
  });
  await worker;
}

process.on("unhandledRejection", (reason) => {
  log.error("Unhandled promise rejection:", reason);
  process.exit(1);
});

main().catch((err: unknown) => {
  log.error("Fatal:", err);
  process.exit(1);
});
