#!/bin/sh
# Container entry point. Default: download the model if missing, then run the bot.
# Other commands (docker compose run --rm steno-bot <command>):
#   checkconfig | checkclaude | checkmail ADDRESS | checkwhisper FILE | download-model
#   claude [ARGS...]   (e.g. "claude setup-token" or an interactive login)
#   sh
set -eu
cd /app
node_run() { exec node --disable-warning=ExperimentalWarning "$@"; }

need_env() {
    if [ ! -f /app/.env ] || [ ! -r /app/.env ]; then
        echo "ERROR: /app/.env is missing or not readable by uid $(id -u)." >&2
        echo "Create .env next to compose.yaml (see .env.example) and make sure it is owned by uid $(id -u)." >&2
        exit 1
    fi
}

need_data() {
    if ! touch /app/data/.write-test 2>/dev/null; then
        echo "ERROR: /app/data (./data on the host) is not writable by uid $(id -u):$(id -g)." >&2
        echo "Fix on the host: sudo chown -R $(id -u):$(id -g) data" >&2
        exit 1
    fi
    rm -f /app/data/.write-test
}

cmd="${1:-bot}"
[ "$#" -gt 0 ] && shift

case "$cmd" in
    bot)
        need_env
        need_data
        node --disable-warning=ExperimentalWarning src/tools/downloadModel.ts --if-missing
        node_run src/main.ts
        ;;
    checkconfig)    need_env; node_run src/tools/checkConfig.ts "$@" ;;
    checkclaude)    need_env; need_data; node_run src/tools/checkClaude.ts "$@" ;;
    checkmail)      need_env; node_run src/tools/checkMail.ts "$@" ;;
    checkwhisper)   need_env; need_data; node_run src/tools/checkWhisper.ts "$@" ;;
    download-model) need_env; need_data; node_run src/tools/downloadModel.ts "$@" ;;
    claude)         exec claude "$@" ;;
    sh)             exec sh "$@" ;;
    *)
        echo "Unknown command: $cmd" >&2
        echo "Commands: bot, checkconfig, checkclaude, checkmail ADDRESS, checkwhisper FILE, download-model, claude, sh" >&2
        exit 2
        ;;
esac
