// Test the summariser with a tiny sample: npm run checkclaude

import path from "node:path";
import { ConfigError, loadSettings, secretsOf } from "../config.ts";
import { redact, setSecrets } from "../log.ts";
import { Summarizer, SummaryError } from "../summarize.ts";

const SAMPLE =
  "Hello everyone. Quick update on the garden project. The new fence arrives on Monday " +
  "and Anna will paint it on Wednesday. The budget is still 800 euros.";

async function main(): Promise<number> {
  let settings;
  try {
    settings = loadSettings();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`Configuration problem: ${err.message}`);
      return 1;
    }
    throw err;
  }
  setSecrets(secretsOf(settings));
  console.log(`Running ${settings.claudeBin ?? "the bundled Claude Code"} with model ${settings.claudeModel} ...`);
  const summarizer = new Summarizer({
    claudeBin: settings.claudeBin,
    model: settings.claudeModel,
    timeoutMs: settings.claudeTimeoutSec * 1000,
    workDir: path.join(settings.dataDir, "claude-work"),
    oauthToken: settings.claudeOauthToken,
  });
  const start = performance.now();
  try {
    const summary = await summarizer.summarize(SAMPLE, "English");
    console.log(`OK in ${((performance.now() - start) / 1000).toFixed(1)} s. Summary of a sample text:\n\n${summary}`);
    return 0;
  } catch (err) {
    if (err instanceof SummaryError) {
      console.error(redact(`Failed: ${err.message}`));
      return 1;
    }
    throw err;
  }
}

process.exitCode = await main();
