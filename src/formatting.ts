// Turn a summary and transcript into Telegram messages and an email body.

/** Telegram allows 4096 characters (UTF-16 units) per message; keep a margin. */
export const MESSAGE_LIMIT = 4000;
export const TRANSCRIPT_FILENAME = "transcript.txt";

export interface Reply {
  messages: string[];
  attachment?: { filename: string; data: Buffer };
}

/** Split text into chunks of at most `limit` characters at natural breaks. */
export function splitText(input: string, limit = MESSAGE_LIMIT): string[] {
  let text = input.trim();
  const chunks: string[] = [];
  while (text.length > limit) {
    const window = text.slice(0, limit + 1);
    let cut = -1;
    for (const sep of ["\n\n", "\n", ". ", "? ", "! ", " "]) {
      const pos = window.lastIndexOf(sep, limit - 1);
      if (pos > Math.floor(limit / 2)) {
        cut = pos + (sep.length === 2 && sep !== "\n\n" ? 1 : 0);
        break;
      }
    }
    if (cut <= 0) cut = limit;
    const chunk = text.slice(0, cut).trim();
    if (chunk) chunks.push(chunk);
    text = text.slice(cut).trim();
  }
  if (text) chunks.push(text);
  return chunks;
}

export function formatDuration(totalSeconds: number): string {
  const seconds = Math.round(totalSeconds);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function buildReply(
  summary: string | undefined,
  transcript: string,
  languageName: string,
  summaryError?: string,
  limit = MESSAGE_LIMIT,
): Reply {
  const reply: Reply = { messages: [] };
  if (summary) {
    reply.messages.push(...splitText(`Summary (${languageName}):\n\n${summary}`, limit));
  } else {
    const note = summaryError ? `Summary unavailable: ${summaryError}` : "Summary unavailable: summarising failed.";
    reply.messages.push(`${note.slice(0, 500)}\nThe full transcript follows.`);
  }
  const inline = `Transcript:\n\n${transcript}`;
  if (inline.length <= limit) reply.messages.push(inline);
  else reply.attachment = { filename: TRANSCRIPT_FILENAME, data: Buffer.from(transcript + "\n", "utf8") };
  return reply;
}

export function buildEmailBody(
  summary: string | undefined, transcript: string, languageName: string, durationSec: number,
): string {
  return [
    `Recording: ${formatDuration(durationSec)}, language: ${languageName}`,
    "",
    "SUMMARY", "=======", "", summary ?? "(Summary unavailable: summarising failed.)", "",
    "TRANSCRIPT", "==========", "", transcript, "",
  ].join("\n");
}
