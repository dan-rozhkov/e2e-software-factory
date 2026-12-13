# The factory's sandbox image: one container per agent. `pnpm factory template` builds it.
# Its Playwright version matches @e2e-dev/web, so the e2e suite runs Chromium inside the container.
FROM mcr.microsoft.com/playwright:v1.65.1-noble

ENV DEBIAN_FRONTEND=noninteractive
# e2e sends anonymous usage telemetry by default; the factory sends nothing it was not asked to.
ENV E2E_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ripgrep ffmpeg jq curl unzip xz-utils ca-certificates \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g --allow-scripts=pnpm pnpm@12.28.0

# The ACP agents from `harnesses` in factory.config.ts, installed as root so an agent cannot replace them.
ARG HARNESS_INSTALL=""
RUN if [ -n "$HARNESS_INSTALL" ]; then sh -c "$HARNESS_INSTALL"; fi

# The factory's own sandbox tools. They come from the factory's checkout, never from the repository
# under work, and pwuser cannot change them.
COPY factory/src/acp/result-mcp.ts factory/src/acp/schema-check.ts /opt/factory/

USER pwuser
WORKDIR /home/pwuser
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN git config --global user.name "e2e factory" \
  && git config --global user.email "factory@e2e.dev" \
  && git config --global init.defaultBranch main \
  && mkdir -p ~/.cache && ln -sfn /ms-playwright ~/.cache/ms-playwright

# Warm pnpm's store with this repository's dependencies, so `pnpm install` in each sandbox is quick.
# pnpm-workspace.yaml holds `allowBuilds`: without it pnpm refuses to build the git-hosted @sideform/browser-agent.
COPY --chown=pwuser package.json pnpm-lock.yaml pnpm-workspace.yaml /tmp/prefetch/
RUN cd /tmp/prefetch && pnpm fetch && rm -rf /tmp/prefetch
