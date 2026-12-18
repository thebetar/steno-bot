# syntax=docker/dockerfile:1
# steno-bot image: whisper.cpp (pinned) + Node + ffmpeg + Claude Code CLI (pinned).
# Builds on linux/amd64 and linux/arm64 (Raspberry Pi OS 64-bit).
ARG NODE_IMAGE=node:26-trixie-slim

# ---------------------------------------------------------------- whisper.cpp
FROM ${NODE_IMAGE} AS whisper
ARG WHISPER_TAG=v1.9.6
ARG WHISPER_COMMIT=96ec4d9823e9d0211944172da35f9f29134af990
# ON (default): optimise for the CPU of the machine that builds the image (-march/-mcpu=native).
# Build the image on the machine that runs it (the Pi builds its own). For an image that must
# run on other CPUs, build with --build-arg GGML_NATIVE=OFF (portable, but slower).
ARG GGML_NATIVE=ON
RUN apt-get update \
 && apt-get install -y --no-install-recommends build-essential cmake git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
RUN git clone --quiet --depth 1 --branch "${WHISPER_TAG}" https://github.com/ggml-org/whisper.cpp vendor/whisper.cpp \
 && actual="$(git -C vendor/whisper.cpp rev-parse HEAD)" \
 && if [ "$actual" != "${WHISPER_COMMIT}" ]; then echo "whisper.cpp ${WHISPER_TAG} is $actual, expected ${WHISPER_COMMIT}" >&2; exit 1; fi
COPY native/CMakeLists.txt native/langdetect.cpp native/
RUN cmake -S native -B native/build -DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=${GGML_NATIVE} >/dev/null \
 && cmake --build native/build -j"$(nproc)" --target whisper-cli steno-langdetect \
 && strip native/build/bin/whisper-cli native/build/bin/steno-langdetect

# ---------------------------------------------------------------- npm packages
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# ---------------------------------------------------------------- runtime
FROM ${NODE_IMAGE}
# Claude Code version whose isolation flags were verified (see src/summarize.ts).
ARG CLAUDE_CODE_VERSION=2.1.346
ARG APP_UID=1000
ARG APP_GID=1000

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg libgomp1 ca-certificates \
 && rm -rf /var/lib/apt/lists/*
RUN npm install -g --no-audit --no-fund "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
 && npm cache clean --force \
 && claude --version

# Run as an unprivileged user whose uid/gid match the owner of ./data and ./.env on the host.
# (The base image's "node" user also has uid 1000, so it is replaced.)
RUN userdel --remove node 2>/dev/null || true; groupdel node 2>/dev/null || true; \
    groupadd --gid "${APP_GID}" steno \
 && useradd --uid "${APP_UID}" --gid "${APP_GID}" --create-home --home-dir /home/steno --shell /bin/sh steno

WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=whisper /src/native/build/bin/whisper-cli /src/native/build/bin/steno-langdetect native/build/bin/
COPY --from=whisper /src/vendor/whisper.cpp/samples/jfk.wav samples/jfk.wav
COPY package.json ./
COPY src/ src/
COPY docker/entrypoint.sh docker/entrypoint.sh
RUN mkdir -p data && chown steno:steno data

ENV HOME=/home/steno \
    NODE_ENV=production \
    # Claude Code is pinned in the image; never let it update itself.
    DISABLE_AUTOUPDATER=1

USER steno
ENTRYPOINT ["/app/docker/entrypoint.sh"]
CMD ["bot"]
