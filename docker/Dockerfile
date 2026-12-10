FROM oven/bun:1-debian

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates curl git less procps \
  && rm -rf /var/lib/apt/lists/*

RUN useradd -m -s /bin/bash dev && mkdir -p /workspace

COPY fixture-app /workspace/app
RUN chown -R dev:dev /workspace

USER dev
WORKDIR /workspace/app

ENV TERM=xterm-256color

CMD ["bash", "-l"]
