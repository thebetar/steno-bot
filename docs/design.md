# steno-bot design

## Intent
A Telegram bot on a Raspberry Pi (8 GB). Send it audio (English, Dutch or Polish), get back
a summary and the full transcript, optionally also by email. Speed does not matter.

## Decisions
- Node.js + TypeScript (strict), long polling with grammY. Node runs the TypeScript
  directly (type stripping); minimum Node 24.11, the image uses Node 26.
- Runs in Docker (Compose, `restart: always`) on the Pi and on a Linux laptop; no systemd
  units. Multi-stage image (linux/amd64 and linux/arm64, base `node:26-trixie-slim`):
  whisper.cpp built at the pinned commit; runtime with Node, ffmpeg and Claude Code CLI
  pinned to 2.1.346 (the version whose flags were verified), auto-update off.
- whisper.cpp is compiled for the CPU of the building machine (`GGML_NATIVE=ON`); the
  image is meant to be built where it runs. `GGML_NATIVE=OFF` gives a portable, slower build.
- Container: non-root (uid/gid 1000 by default, build args), read-only root filesystem,
  tmpfs /tmp, `cap_drop: ALL`, `no-new-privileges`, init process, rotated json logs,
  no published ports.
- `.env` is bind-mounted read-only and parsed by the app (not `env_file`, which Compose
  would interpolate); it is never in the image (allowlist `.dockerignore`). Secrets are
  therefore not in the container environment at all.
- `./data` is bind-mounted (chats.json, models, temp files); the model is downloaded on
  first start if missing. Claude Code's HOME is a named volume (`claude-home`).
- Claude auth: recommended `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) in
  `.env`; alternatively an interactive login kept in the `claude-home` volume. Host
  credentials are never mounted.
- Local transcription: whisper.cpp, pinned release v1.9.6, built on the Pi, run as a
  subprocess (`whisper-cli`). Model `ggml-large-v3-turbo-q5_0` (~550 MB), configurable,
  checksum-verified on download.
- Input is converted with ffmpeg to 16 kHz mono WAV (local files only).
- Language: a small helper (`native/langdetect.cpp`, linked against the same whisper.cpp)
  prints Whisper's language probabilities; the bot picks the most likely of en/nl/pl and
  passes it to whisper-cli. (whisper-cli itself only reports the single top language.)
- No VAD: whisper.cpp's VAD needs a separate Silero model download. Instead, an energy
  check skips (almost) silent recordings, and language detection starts at the first sound.
- Summary: Claude Code headless (`claude -p`, Sonnet), all tools disabled, isolated from
  user settings/hooks/MCP/CLAUDE.md. Transcript is untrusted data passed on stdin.
  Summary is written in the recording's language.
- All subprocesses: argument arrays (no shell), own process group, killed as a group on
  timeout.
- One job at a time (queue), with status messages.
- Delivery: the summary as a Telegram message, the transcript always as a UTF-8 `.txt`
  file (`transcript-YYYY-MM-DD-HHMM.txt`), never inline. Email: summary in the body,
  the same file as an attachment. A failed summary is reported; the file still goes out.
- `/email addr` saves an address per chat, `/email off` removes it, `/email` shows it.
- Only Telegram user IDs in `ALLOWED_USER_IDS` can use the bot.
- Email from the configured mailbox via `smtp.strato.de:465` (SSL), using nodemailer.
- Config and secrets in `.env` (mode 600, git-ignored), parsed without variable expansion.

## Approaches considered
- whisper.cpp (chosen): lean, quantised models, good ARM64 performance; needs building
  and a subprocess bridge.
- faster-whisper (first version, Python): simple from Python, but tied the project to
  Python and to PyAV/faster-whisper version compatibility.

## Limits
- Telegram Bot API downloads at most 20 MB; larger files get a clear error.
  A local Bot API server is out of scope.
- Language detection costs one extra encoder pass per recording (about 30 s of audio).
