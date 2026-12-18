# steno-bot

A Telegram bot that runs in Docker, on a Raspberry Pi or a Linux laptop. Send it a voice
message, audio file or video note in English, Dutch or Polish. It transcribes the audio
locally (whisper.cpp), writes a summary with Claude (Claude Agent SDK, Sonnet), and replies with
the summary as a message and the full transcript as a `.txt` file. If you set an email
address, it also emails the summary, with the transcript attached.

Only Telegram users listed in `ALLOWED_USER_IDS` can use it. Others get a short refusal
that shows their user ID, so you can add them if you want to. (In group chats, messages
from people not on the list are ignored silently.)

## Using the bot

- Send audio: a voice message, an audio file, an audio file sent as a document, or a video note.
- `/email you@example.com`: also email the results to this address (per chat).
- `/email off`: stop emailing. `/email`: show the current address.
- `/help`: short help.

One recording is processed at a time; others wait in a queue and you see their status.
Telegram lets bots download files of at most 20 MB.

The transcript always comes as a UTF-8 text file named like
`transcript-2026-12-12-1430.txt` (date and time of processing), in Telegram and in the
email. If summarising fails, the message (and email) says so and the transcript is still
attached. If a recording has no speech, you get a short message and no file.

## What you need

- Docker Engine with the Compose plugin (`docker compose version` should work).
  On Raspberry Pi OS (64-bit) follow Docker's instructions for Debian at
  docs.docker.com/engine/install/debian/, then add yourself to the `docker` group
  (`sudo usermod -aG docker $USER`, log out and in).
- The project folder with a filled-in `.env` (copy `.env.example`). Values are read
  literally, so `$`, `!`, `@` and `*` in a password are fine; put such values in single
  quotes.
- A Claude subscription for the summaries (see "Claude login" below).

On a Pi, copy the project from your computer (this also copies `.env`, your secrets):

```sh
rsync -av --exclude node_modules --exclude vendor --exclude native/build --exclude data \
  ./ pi@raspberrypi.local:~/steno-bot/
ssh pi@raspberrypi.local 'chmod 600 ~/steno-bot/.env'
```

To skip the 550 MB model download on the Pi, also copy `data/models/`
(`rsync -av data/models pi@raspberrypi.local:~/steno-bot/data/`).

## First start

In the project folder:

```sh
mkdir -p data                    # create it yourself, so it is owned by you
docker compose build             # builds whisper.cpp; takes 10+ minutes on a Pi
docker compose run --rm steno-bot checkconfig
```

The container runs as uid/gid 1000 and needs to read `.env` and write `data/`.
If `id -u` / `id -g` are not 1000 on your machine, add these two lines to `.env`
(Compose reads them when building) and build again:

```
APP_UID=1001
APP_GID=1001
```

### Claude login

Recommended: a long-lived token in `.env`. Create it once (it opens a login link):

```sh
docker compose run --rm -it steno-bot claude setup-token
```

(`claude` in the container is the Claude Code bundled with the Agent SDK; or run `claude setup-token` on any computer where Claude Code is installed). Put the
printed token in `.env` as `CLAUDE_CODE_OAUTH_TOKEN=...`. It needs no stored login state,
survives rebuilds, and lasts about a year; then create a new one.

Alternative: log in interactively; the login is kept in the `claude-home` Docker volume:

```sh
docker compose run --rm -it steno-bot claude     # then type /login, follow it, then /exit
```

Check that summaries work: `docker compose run --rm steno-bot checkclaude`.

### Start

```sh
docker compose up -d
```

On the first start the bot downloads the Whisper model (`ggml-large-v3-turbo-q5_0.bin`,
about 550 MB, checksum-verified) into `data/models` if it is not there yet; then it
starts polling Telegram. Because of `restart: always`, it restarts after crashes and
starts again when Docker starts (after a reboot).

Only one copy of the bot may run per bot token: stop it on the other machine first.

## Everyday commands

```sh
docker compose up -d                 # start (or apply changes)
docker compose logs -f               # follow the logs (Ctrl-C to stop watching)
docker compose logs --tail 200       # last 200 lines
docker compose ps                    # is it running?
docker compose restart               # restart, e.g. after editing .env
docker compose down                  # stop and remove (it won't come back after a reboot)
```

Logs are rotated (3 files of 10 MB). They never contain transcripts, summaries or secrets.

Checks (each runs in a separate, temporary container; the bot can keep running):

```sh
docker compose run --rm steno-bot checkconfig                # settings, no secrets shown
docker compose run --rm steno-bot checkwhisper samples/jfk.wav   # transcribe a sample
docker compose run --rm steno-bot checkwhisper data/my-file.ogg  # your own file, put in data/
docker compose run --rm steno-bot checkclaude                # one small summary
docker compose run --rm steno-bot checkmail you@example.com  # sends one test email
docker compose run --rm steno-bot download-model             # (re)download and verify the model
```

Don't run `docker compose run --rm steno-bot` without a command: that would start a
second bot.

## Updating

Copy the new version into the folder (rsync as above), then:

```sh
docker compose up -d --build
```

Your data (`data/`) and the Claude login (volume `claude-home`) are kept. Claude Code is
the one bundled with `@anthropic-ai/claude-agent-sdk`, pinned to an exact version in
`package.json`, and does not update itself. After raising that version, check isolation
again: the SDK's init message must list no tools, MCP servers or plugins (see
`buildOptions` in `src/summarize.ts`, which also names the built-in plugins to disable).

## Settings

All settings live in `.env` (see `.env.example`). Useful ones:

- `WHISPER_MODEL`: default `large-v3-turbo-q5_0`. `small-q5_1` is much faster but less
  accurate. Run `docker compose run --rm steno-bot download-model` after changing it.
- `WHISPER_THREADS`: CPU threads for Whisper (default 4).
- `CLAUDE_TIMEOUT`: seconds before summarising gives up (default 600).
- `CLAUDE_BIN`: use another Claude Code executable instead of the bundled one.
- `SMTP_FROM`: sender address, if it differs from `SMTP_USER`.

Run `docker compose restart` after changing `.env`.

**CPU optimisation:** the image is built for the CPU of the machine that builds it
(`GGML_NATIVE=ON`), so build it on the machine that runs it (the Pi builds its own). To
build an image for other machines, use `GGML_NATIVE=OFF docker compose build` (portable,
slower).

## How long does it take?

Whisper detects the language (from the first 30 seconds) and transcribes in one run. If it
detects something other than English, Dutch or Polish, the recording is transcribed a
second time as English, which doubles the time. A Pi is several times slower than a
laptop, so expect a short voice message to take a few minutes. Longer recordings scale
roughly with their length. The container uses about 850 MB of memory while transcribing.

## Troubleshooting

- **The container keeps restarting.** `docker compose logs --tail 50` shows why. Common:
  - `/app/.env is missing or not readable`: `.env` must exist next to `compose.yaml` and
    be owned by uid 1000 (or your `APP_UID`). If Docker created a folder named `.env`
    (because the file was missing), remove it and create the file.
  - `/app/data is not writable`: run `sudo chown -R 1000:1000 data` (or your uid).
  - `Configuration problem: ...`: fix `.env`, then `docker compose restart`.
- **"Sorry, this is a private bot. Your Telegram user ID is ..."** Add that ID to
  `ALLOWED_USER_IDS` in `.env` and restart.
- **"Summary unavailable: ... Not logged in"**. Set `CLAUDE_CODE_OAUTH_TOKEN` (see
  "Claude login"), or log in again. Test with `checkclaude`.
- **"Summary unavailable: claude timed out"**. Raise `CLAUDE_TIMEOUT`.
- **"Transcription failed"**. Look at the logs; test with `checkwhisper samples/jfk.wav`.
  If the model file is damaged, run `download-model`.
- **Email failed.** The bot tells you why. Test with `checkmail`. A login error means
  `SMTP_USER` or `SMTP_PASSWORD` is wrong.
- **File too big.** Telegram's limit for bots is 20 MB. Send it as a voice message, or
  convert it first, for example `ffmpeg -i in.m4a -ac 1 -c:a libopus -b:a 24k out.ogg`.
- **Too slow.** Try `WHISPER_MODEL=small-q5_1`.
- **"No speech found" for a very quiet recording.** The bot skips recordings that are
  almost silent. Record closer to the microphone.
- **`Illegal instruction` after moving the image to another machine.** Build it on that
  machine, or build with `GGML_NATIVE=OFF`.
- **Start over with the Claude login:** `docker compose down`, then
  `docker volume rm steno-bot_claude-home`.

## Development (without Docker)

Needs Node.js 24.11 or newer (tested with 26), plus cmake, a C++ compiler and ffmpeg.
Node runs the TypeScript directly (type stripping); there is no build step.

```sh
npm install
npm run build-whisper      # whisper-cli into native/build
npm run download-model
npm run check              # tsc (strict) + tests
npm run checkwhisper -- vendor/whisper.cpp/samples/jfk.wav
```

The tests do not use the network, Telegram, email, Claude or the Whisper model.

Code layout (`src/`): `bot.ts` (Telegram via grammY, access control), `jobs.ts` (queue
with p-queue, and processing), `transcribe.ts` (whisper.cpp), `audio.ts` (ffmpeg
conversion, silence check), `summarize.ts` (Claude Agent SDK), `proc.ts` (subprocesses
with execa), `emailer.ts`, `formatting.ts`, `store.ts` (per-chat settings in
`data/chats.json`), `addresses.ts`, `config.ts` (validated with zod), `log.ts`,
`models.ts`, and `tools/` for the check and download commands.
Docker: `Dockerfile`, `compose.yaml`, `docker/entrypoint.sh`, `.dockerignore`.
