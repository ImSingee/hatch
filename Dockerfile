# syntax=docker/dockerfile:1

# --- Deno binary (runs App backends; builds Deno-toolchain sources) -------
FROM denoland/deno:bin-2.9.8 AS deno

# Private in-panel Tailscale node (userspace, no TUN or privileged container).
FROM golang:1.27.5 AS tailscale
WORKDIR /build
COPY packages/tailscale/go.mod packages/tailscale/go.sum ./
RUN go mod download
COPY packages/tailscale/*.go ./
RUN CGO_ENABLED=0 go build -trimpath -o /hatch-tailscale .

# --- Native Shell (NSH): builds and checks `native` App frontends ------------
# Pinned by version and SHA-256 (src/server/apps/native/nsh-toolchain.ts keeps
# the same values). The CLI finds its runtimes at bin/../runtime; the web
# runtime component is installed beside it so deploys never download it.
FROM debian:trixie-slim AS nsh
ARG TARGETARCH
ARG NSH_VERSION=0.12.0
ARG NSH_COMMIT=7b4d3a7
ARG NSH_LINUX_X86_64_SHA256=51bfac1ad4a0cda659142aa786fb90de2f141ef26c8c93571348c13a9a693cb0
ARG NSH_LINUX_ARM64_SHA256=f944b07238214d1e625d49dde7a15652d838f759e44524fbe62a3a9ba0d3cbf3
ARG NSH_WEB_SHA256=40ea13cb20c3de7aa9c103f639432f640dee311004269d7ddad4e6844d29136a
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
  case "$TARGETARCH" in \
    amd64) archive=nsh-linux-x86_64.tar.gz; sum="$NSH_LINUX_X86_64_SHA256" ;; \
    arm64) archive=nsh-linux-arm64.tar.gz; sum="$NSH_LINUX_ARM64_SHA256" ;; \
    *) echo "unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
  esac; \
  base="https://github.com/longbridge/nsh/releases/download/v${NSH_VERSION}"; \
  curl -fsSL -o /tmp/nsh.tar.gz "$base/$archive"; \
  echo "$sum  /tmp/nsh.tar.gz" | sha256sum -c -; \
  curl -fsSL -o /tmp/nsh-web.tar.gz "$base/nsh-web.tar.gz"; \
  echo "$NSH_WEB_SHA256  /tmp/nsh-web.tar.gz" | sha256sum -c -; \
  mkdir -p /opt; \
  tar -xzf /tmp/nsh.tar.gz -C /opt; \
  tar -xzf /tmp/nsh-web.tar.gz -C /opt; \
  mkdir -p /opt/nsh/components; \
  printf '{"version":"%s","commit":"%s"}' "$NSH_VERSION" "$NSH_COMMIT" \
    > /opt/nsh/components/web.json; \
  /opt/nsh/bin/nsh --version | grep -q "^nsh ${NSH_VERSION} "; \
  rm -f /tmp/nsh.tar.gz /tmp/nsh-web.tar.gz

# --- agent-browser: the Agent looks at and operates test Apps with it ---------
# One static binary, pinned by version and SHA-256. It drives the Debian
# Chromium of the runtime image, so it downloads no browser of its own.
FROM debian:trixie-slim AS agent-browser
ARG TARGETARCH
ARG AGENT_BROWSER_VERSION=0.45.1
ARG AGENT_BROWSER_LINUX_X64_SHA256=02a8212b11c45807eea77cee4dd3cd394f5b7574106d3b7f9d289fc23b934603
ARG AGENT_BROWSER_LINUX_ARM64_SHA256=dfb777dc8730ed24ddbb9f832265307d3027c302660a04bd6c83f60fc7dc78c3
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
  case "$TARGETARCH" in \
    amd64) arch=x64; sum="$AGENT_BROWSER_LINUX_X64_SHA256" ;; \
    arm64) arch=arm64; sum="$AGENT_BROWSER_LINUX_ARM64_SHA256" ;; \
    *) echo "unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
  esac; \
  repo=vercel-labs/agent-browser; \
  mkdir -p /opt/agent-browser; \
  curl -fsSL -o /opt/agent-browser/agent-browser \
    "https://github.com/$repo/releases/download/v${AGENT_BROWSER_VERSION}/agent-browser-linux-$arch"; \
  echo "$sum  /opt/agent-browser/agent-browser" | sha256sum -c -; \
  curl -fsSL -o /opt/agent-browser/LICENSE \
    "https://raw.githubusercontent.com/$repo/v${AGENT_BROWSER_VERSION}/LICENSE"; \
  chmod 755 /opt/agent-browser/agent-browser

# --- Package signing tool (hatch-nshpkg) --------------------------------------
# Built from the repository's source with its committed Cargo.lock, which pins
# `nsh-package` =0.12.0 (the NSH release above) and every dependency by
# checksum. It repacks native App packages with an activation's build number.
FROM rust:1.97.1-slim-trixie AS nshpkg
WORKDIR /build
COPY packages/hatch-nshpkg/Cargo.toml packages/hatch-nshpkg/Cargo.lock ./
COPY packages/hatch-nshpkg/src ./src
RUN cargo build --locked --release \
  && ./target/release/hatch-nshpkg version | grep -q '"nshPackage":"0.12.0"'

# --- Base image with pnpm ----------------------------------------------------
# pnpm installs the platform itself and, at deploy time, the dependencies of
# pnpm-lockfile Apps. The version matches `packageManager`.
FROM node:26-slim AS base
WORKDIR /app
RUN npm install --global pnpm@12.22.0

# --- Dependencies ------------------------------------------------------------
# Install ALL deps (including dev) and DO run install scripts: the platform
# needs `buf` + `protoc-gen-es` (codegen) and `esbuild` (bundling) at runtime
# when it builds apps, and those packages fetch native binaries on install.
FROM base AS deps
# pnpm-workspace.yaml carries `allowBuilds` (incl. esbuild) — required
# so pnpm runs esbuild's install script and fetches its native binary.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
RUN pnpm install --frozen-lockfile

# --- Build the platform (Nitro node server) + the Agent Runner bundle --------
# The build also makes the platform UI package the instance serves to the
# native apps (scripts/build-platform-ui.ts), with the pinned nsh and
# hatch-nshpkg from the stages above.
FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY --from=nsh /opt/nsh /opt/nsh
COPY --from=nshpkg /build/target/release/hatch-nshpkg /opt/hatch-nshpkg/hatch-nshpkg
ENV HATCH_NSH_BIN=/opt/nsh/bin/nsh
ENV HATCH_NSHPKG_BIN=/opt/hatch-nshpkg/hatch-nshpkg
COPY . .
ARG HATCH_BUILD_COMMIT
ARG HATCH_BUILD_COMMIT_TIME
# Migrations run at server startup (nitro plugin), not during the build.
RUN HATCH_BUILD_COMMIT="$HATCH_BUILD_COMMIT" \
    HATCH_BUILD_COMMIT_TIME="$HATCH_BUILD_COMMIT_TIME" pnpm build

# --- Runtime image -----------------------------------------------------------
# Shared by the standard (default) and full images defined at the end.
FROM base AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3700
ENV AGENT_INTERNAL_HOST=0.0.0.0
ENV AGENT_INTERNAL_PORT=3701
# Deno caches npm: dependencies here (mount /cache to persist across restarts).
ENV DENO_DIR=/cache/deno
# Deploy builds of pnpm-lockfile sources share one package store on the same
# volume. Files are copied out of it, so builds never share inodes with it.
ENV HATCH_PNPM_STORE_DIR=/cache/pnpm-store

# Runtime tools used by the platform and Agent Runner. git backs canonical
# App repos and local worktrees; the remaining tools are available to
# model-controlled commands and deployment scripts. The fonts draw an App's
# monogram for its home-screen icon (src/server/images/monogram.ts); without
# them every letter, Latin ones too, comes out as a box. The Agent looks at
# test Apps with the headless Chromium, emoji included.
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    chromium-headless-shell \
    curl \
    fontconfig-config \
    fonts-noto-color-emoji \
    fonts-wqy-microhei \
    git \
    jq \
    python-is-python3 \
    python3 \
    python3-pip \
    ripgrep \
    rsync \
    unzip \
    util-linux \
    vim \
    wget \
  && rm -rf /var/lib/apt/lists/*

# Compatibility user used only to probe/fallback-test setpriv. Actual Agent
# shells and worktree git run under a stable numeric UID/GID unique to their
# session. This keeps AGENT_RUNNER_TOKEN — present only in the root Runner's
# environment — unreadable from /proc and isolates sessions from one another.
# The Runner itself stays root so it can allocate identities and setpriv/chown.
RUN useradd --system --user-group --no-create-home hatch-sandbox

# Deno runs the app backends the platform spawns.
COPY --from=deno /deno /usr/local/bin/deno
# NSH builds native App frontends (HATCH_NSH_BIN points the platform at it).
COPY --from=nsh /opt/nsh /opt/nsh
ENV HATCH_NSH_BIN=/opt/nsh/bin/nsh
COPY --from=agent-browser /opt/agent-browser /opt/agent-browser
RUN ln -s /opt/agent-browser/agent-browser /usr/local/bin/agent-browser
ENV AGENT_BROWSER_EXECUTABLE_PATH=/usr/bin/chromium-headless-shell
# Both must start here: a picture of a page proves the browser, its
# libraries and the tool that drives it.
RUN set -eu; \
  export HOME="$(mktemp -d)" AGENT_BROWSER_NO_VERSION_CHECK=1; \
  agent-browser open 'data:text/html,<h1>Hatch</h1>'; \
  agent-browser screenshot "$HOME/page.png"; \
  test -s "$HOME/page.png"; \
  agent-browser close; \
  rm -rf "$HOME"
# `hatch app deploy --build local` (the Agent's Runner without a Builder)
# builds with the image's own esbuild, TypeScript and buf instead of
# downloading them.
ENV HATCH_BUILD_TOOLCHAIN_DIR=/app
COPY --from=tailscale /hatch-tailscale /app/bin/hatch-tailscale
# Signs native App packages (src/server/apps/native/nshpkg.ts finds it here).
COPY --from=nshpkg /build/target/release/hatch-nshpkg /app/bin/hatch-nshpkg
# It must run on this image's libc, not only where it was built.
RUN /app/bin/hatch-nshpkg version | grep -q '"nshPackage":"0.12.0"'

# Runtime needs: the built server, the full dependency tree (esbuild bundling,
# tsc type checks and buf/protoc-gen-es codegen happen on every deploy, and
# @types/deno is copied into each source's .hatch/), the scaffold template, the
# agent skills, the built-in Hatch SDK, and SQL migrations applied on startup.
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Standalone CLI, available to both the Platform and Runner image entrypoints.
# It needs only Node and never receives the Runner fleet token automatically.
# Local builds run the build driver that sits next to the CLI's real path,
# so both files live in one directory and `hatch` links to the CLI there.
COPY --from=build --chmod=755 /app/packages/hatch-cli/dist/main.mjs /usr/local/lib/hatch-cli/main.mjs
COPY --from=build /app/packages/hatch-cli/dist/build-driver.mjs /usr/local/lib/hatch-cli/build-driver.mjs
RUN ln -s /usr/local/lib/hatch-cli/main.mjs /usr/local/bin/hatch
COPY --from=build /app/packages/hatch-cli/dist/licenses /usr/local/share/hatch-cli/licenses
# The Agent Runner and the optional Builder: same image, alternate
# entrypoints (`node dist/runner/main.mjs`, `node dist/builder/main.mjs`),
# no DB credentials.
COPY package.json ./
COPY migrations ./migrations
COPY templates ./templates
COPY skills ./skills
COPY --from=build /app/sdk-internal/app/package.json ./sdk-internal/app/package.json
COPY --from=build /app/sdk-internal/app/dist ./sdk-internal/app/dist
COPY --from=build /app/sdk-internal/data/package.json ./sdk-internal/data/package.json
COPY --from=build /app/sdk-internal/data/dist ./sdk-internal/data/dist
COPY --from=build /app/sdk-internal/ui/package.json ./sdk-internal/ui/package.json
COPY --from=build /app/sdk-internal/ui/dist ./sdk-internal/ui/dist

# Runtime data lives in /app/workspace; dependency/tool caches live in /cache.
RUN mkdir -p /app/workspace /cache/deno /cache/pnpm-store

EXPOSE 3700
# Platform (default). The Agent Runner runs the same image with
# `command: ["node", "dist/runner/main.mjs"]` (see docker-compose.yml).
CMD ["node", "dist/platform/server/index.mjs"]

# --- Full image --------------------------------------------------------------
# The runtime image plus optional heavyweight tools, published with a `-full`
# tag suffix. Add tools here rather than to `runtime` when only some
# deployments need them.
FROM runtime AS full
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ffmpeg \
  && rm -rf /var/lib/apt/lists/*

# --- Standard image ----------------------------------------------------------
# Kept last so a plain `docker build .` produces the standard image.
FROM runtime AS standard
