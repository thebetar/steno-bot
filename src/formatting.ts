// Turn a summary and transcript into Telegram messages and an email body.

/** Telegram allows 4096 characters (UTF-16 units) per message; keep a margin. */
export const MESSAGE_LIMIT = 4000;

export interface Attachment {
  filename: string;
  data: Buffer;
}

export interface Reply {
  /** The summary (or a note that summarising failed), split to fit Telegram. */
  messages: string[];
  /** The full transcript, always sent as a .txt file. */
  attachment: Attachment;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** transcript-YYYY-MM-DD-HHMM.txt (local time). */
export function transcriptFilename(when: Date): string {
  return `transcript-${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}-${pad(when.getHours())}${pad(when.getMinutes())}.txt`;
}

/** The transcript as a UTF-8 text file. */
export function transcriptAttachment(transcript: string, when: Date): Attachment {
  return { filename: transcriptFilename(when), data: Buffer.from(transcript.trim() + "\n", "utf8") };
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

export function summaryUnavailableNote(summaryError?: string): string {
  return (summaryError ? `Summary unavailable: ${summaryError}` : "Summary unavailable: summarising failed.").slice(0, 500);
}

export function buildReply(
  summary: string | undefined,
  transcript: string,
  languageName: string,
  when: Date,
  summaryError?: string,
  limit = MESSAGE_LIMIT,
): Reply {
  const messages = summary
    ? splitText(`Summary (${languageName}):\n\n${summary}`, limit)
    : [`${summaryUnavailableNote(summaryError)}\nThe full transcript is attached.`];
  return { messages, attachment: transcriptAttachment(transcript, when) };
}

/** Email body: the summary only; the transcript goes along as a .txt attachment. */
export function buildEmailBody(
  summary: string | undefined,
  languageName: string,
  durationSec: number,
  attachmentName: string,
  summaryError?: string,
): string {
  return [
    `Recording: ${formatDuration(durationSec)}, language: ${languageName}`,
    "",
    "SUMMARY", "=======", "",
    summary ?? summaryUnavailableNote(summaryError),
    "",
    `The full transcript is attached as ${attachmentName}.`,
    "",
  ].join("\n");
}
