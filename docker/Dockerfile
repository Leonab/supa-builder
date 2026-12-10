FROM oven/bun:1-debian

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates curl git less procps \
  && rm -rf /var/lib/apt/lists/*

RUN useradd -m -s /bin/bash dev && mkdir -p /workspace /opt/suparex

COPY fixture-app /workspace/app
COPY terminal-server.ts /opt/suparex/terminal-server.ts
RUN chown -R dev:dev /workspace

USER dev
WORKDIR /workspace/app

ENV TERM=xterm-256color TERM_PORT=3100

# Local `docker run -it` mode still starts a plain shell; Vercel Sandbox mode
# launches terminal-server.ts via runCommand instead.
CMD ["bash", "-l"]
