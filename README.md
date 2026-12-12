# steno-bot

A Telegram bot for a Raspberry Pi. Send it a voice message, audio file or video note in
English, Dutch or Polish. It transcribes the audio on the Pi (whisper.cpp), writes a
summary with Claude (Claude Code, Sonnet), and replies with the summary and the full
transcript. If you set an email address, it also emails both.

Only Telegram users listed in `ALLOWED_USER_IDS` can use it. Others get a short refusal
that shows their user ID, so you can add them if you want to. (In group chats, messages
from people not on the list are ignored silently.)

## Using the bot

- Send audio: a voice message, an audio file, an audio file sent as a document, or a video note.
- `/email you@example.com`: also email the results to this address (per chat).
- `/email off`: stop emailing. `/email`: show the current address.
- `/help`: short help.

One recording is processed at a time; others wait in a queue and you see their status.
Telegram lets bots download files of at most 20 MB. Long transcripts arrive as a
`transcript.txt` file. If summarising fails, you still get the transcript.

## Setting up the Pi

You need a Raspberry Pi with 64-bit Raspberry Pi OS (Bookworm or newer) and SSH access.
In the examples the Pi is `raspberrypi.local` and the user is `pi`; change these to yours.

### 1. Copy the project and .env to the Pi

From the project folder on your computer:

```sh
rsync -av --exclude node_modules --exclude vendor --exclude native/build --exclude data \
  ./ pi@raspberrypi.local:~/steno-bot/
```

This also copies `.env` (your secrets). Make sure it stays private on the Pi:

```sh
ssh pi@raspberrypi.local 'chmod 600 ~/steno-bot/.env'
```

No `.env` yet? Copy `.env.example` to `.env` and fill it in. Values are read literally,
so `$` and `!` in a password are fine; put such values in single quotes.

### 2. Install Claude Code on the Pi and log in

On the Pi (as the same user that will run the bot):

```sh
curl -fsSL https://claude.ai/install.sh | bash
claude
```

The first `claude` run asks you to log in. On a Pi without a screen it shows a link:
open it on your computer or phone, log in, and paste the code back. Then type `/exit`.

Alternative: run `claude setup-token`, and put the token it prints in `.env` as
`CLAUDE_CODE_OAUTH_TOKEN=...`.

### 3. Install the bot

```sh
cd ~/steno-bot
bash deploy/install.sh
```

Run it as your normal user; it asks for your sudo password when needed. It:

- installs build tools, cmake, git and ffmpeg with apt;
- uses your Node.js if it is version 24.11 or newer, otherwise installs Node.js 26 LTS
  from nodejs.org into `~/.local/opt/node` (checksum-verified; links in `~/.local/bin`);
- installs the npm packages;
- downloads whisper.cpp (a fixed release, v1.9.6) and builds it (this can take 10 minutes or more on a Pi);
- checks `.env`, and installs and enables the `steno-bot` systemd service.

### 4. Download the Whisper model (first time only)

```sh
npm run download-model
```

This downloads `ggml-large-v3-turbo-q5_0.bin` (about 550 MB) into `data/models` and
checks its checksum.

### 5. Check that everything works

```sh
npm run checkwhisper -- vendor/whisper.cpp/samples/jfk.wav   # transcribes a sample
npm run checkclaude                                          # makes one small summary
npm run checkmail -- you@example.com                         # sends one test email
npm run checkconfig                                          # shows settings (no secrets)
```

## Running

```sh
sudo systemctl restart steno-bot     # start or restart
sudo systemctl stop steno-bot        # stop
systemctl status steno-bot           # is it running?
```

The service starts automatically after a reboot and restarts if it crashes.

To run it by hand instead (stop the service first, only one copy may run): `npm start`.

## Logs

```sh
journalctl -u steno-bot -f           # follow live
journalctl -u steno-bot -n 200       # last 200 lines
```

The logs never contain transcripts, summaries or secrets.

## Updating

Copy the new version from your computer (same `rsync` command as above), then on the Pi:

```sh
cd ~/steno-bot
bash deploy/install.sh               # safe to run again; rebuilds only what changed
sudo systemctl restart steno-bot
```

Claude Code updates itself; to force it, run `claude update`.

## Settings

All settings live in `.env` (see `.env.example`). Useful ones:

- `WHISPER_MODEL`: default `large-v3-turbo-q5_0`. `small-q5_1` is much faster but less
  accurate. Run `npm run download-model` after changing it.
- `WHISPER_THREADS`: CPU threads for Whisper (default 4).
- `CLAUDE_BIN`: full path to `claude`, if the bot cannot find it.
- `CLAUDE_TIMEOUT`: seconds before summarising gives up (default 600).
- `SMTP_FROM`: sender address, if it differs from `SMTP_USER`.

Restart the service after changing `.env`.

## How long does it take?

On the development PC (4 threads) an 11-second clip took about 28 seconds: half of that
is language detection, which looks at the first 30 seconds of speech once per recording.
A Pi is several times slower, so expect a short voice message to take a few minutes.
Longer recordings scale roughly with their length. Whisper uses about 850 MB of memory.

## Troubleshooting

- **Bot does not answer.** Check `systemctl status steno-bot` and the logs. A
  configuration error (for example a missing `TELEGRAM_BOT_TOKEN`) is shown there. Make
  sure no other copy of the bot is running with the same token.
- **"Sorry, this is a private bot. Your Telegram user ID is ..."** Add that ID to
  `ALLOWED_USER_IDS` in `.env` and restart.
- **"Transcription failed"**. Look at the logs. `whisper-cli not found` means the build
  did not finish: run `npm run build-whisper`. `model not found`: run
  `npm run download-model`. Test with `npm run checkwhisper -- some-file.ogg`.
- **"Summary unavailable: claude not found"**. Set `CLAUDE_BIN` in `.env` to the output
  of `which claude` (usually `/home/pi/.local/bin/claude`).
- **"Summary unavailable: ... Not logged in"** (or another login error). Log in again as
  the bot's user (`claude`, then follow the login), or use `claude setup-token`. Test with
  `npm run checkclaude`.
- **"Summary unavailable: claude timed out"**. Raise `CLAUDE_TIMEOUT`.
- **Email failed.** The bot tells you why. Test with `npm run checkmail -- you@example.com`.
  A login error means `SMTP_USER` or `SMTP_PASSWORD` is wrong.
- **File too big.** Telegram's limit for bots is 20 MB. Send it as a voice message, or
  convert it to a smaller file, for example
  `ffmpeg -i in.m4a -ac 1 -c:a libopus -b:a 24k out.ogg`.
- **Too slow.** Try `WHISPER_MODEL=small-q5_1` (and `npm run download-model`).
- **"No speech found" for a very quiet recording.** The bot skips recordings that are
  almost silent. Record closer to the microphone.
- **`npm: command not found`.** Log out and in again, or run `~/.local/bin/npm`.

## Development

Needs Node.js 24.11 or newer (tested with 26), plus cmake, a C++ compiler and ffmpeg.
Node runs the TypeScript directly (type stripping); there is no build step.

```sh
npm install
npm run build-whisper      # whisper.cpp + steno-langdetect
npm run check              # tsc (strict) + tests
```

The tests do not use the network, Telegram, email, Claude or the Whisper model.

Code layout (`src/`): `bot.ts` (Telegram via grammY, access control), `jobs.ts` (queue
and processing), `transcribe.ts` (whisper.cpp), `audio.ts` (ffmpeg conversion, silence
check), `summarize.ts` (Claude), `proc.ts` (safe subprocesses), `emailer.ts`,
`formatting.ts`, `store.ts` (per-chat settings in `data/chats.json`), `addresses.ts`,
`config.ts`, `log.ts`, `models.ts`, and `tools/` for the check and download commands.
`native/langdetect.cpp` is a small helper linked against whisper.cpp that reports the
probability of each language, so the bot can pick the best of English, Dutch and Polish.
