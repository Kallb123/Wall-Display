# The Pi agent as a container image. Built for linux/arm64 (the Pi) and linux/amd64 (CI, and trying the agent with
# --fake-hardware on a laptop). It holds no config, secret or model: the Compose project in pi/ supplies those.
#
# The first stage builds the agent's wheel and fetches the wheel of every dependency, so the final image needs no
# compiler and no network for pip. lgpio is not a dependency of the package (gpiozero only uses it if it is there),
# so it is asked for by name. Its PyPI wheel carries its own C library.
FROM python:3.11-slim-bookworm AS build
WORKDIR /src
COPY pyproject.toml README.md ./
COPY src ./src
RUN pip wheel --no-cache-dir --wheel-dir /wheels . lgpio

FROM python:3.11-slim-bookworm

ARG VERSION=dev
LABEL org.opencontainers.image.title="Wall Display Pi agent" \
      org.opencontainers.image.description="The Wall Display agent for the Raspberry Pi: sensors, screen power and MQTT." \
      org.opencontainers.image.source="https://github.com/kallb123/wall-display" \
      org.opencontainers.image.version="${VERSION}"

# cec-utils is for the cec screen back end and wlopm for the output one. wlopm is not in every Debian release and
# the agent works without it, so fall back to wlr-randr (which the output back end can use) as install.sh does.
RUN apt-get update \
    && apt-get install -y --no-install-recommends cec-utils \
    && { apt-get install -y --no-install-recommends wlopm || apt-get install -y --no-install-recommends wlr-randr; } \
    && rm -rf /var/lib/apt/lists/*

# The wheels are mounted for this one step, so they never become a layer.
RUN --mount=type=bind,from=build,source=/wheels,target=/wheels \
    pip install --no-cache-dir --no-index --find-links /wheels wallcal-pi-agent lgpio

# A fixed uid and gid, so a volume or a file on the host can be given to the agent by number. It has no home and no
# shell: nobody logs in as it. The entrypoint starts as root and drops to it (see docker/entrypoint.sh).
RUN groupadd --gid 10001 wallcal \
    && useradd --uid 10001 --gid 10001 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin wallcal \
    && install -d -o 10001 -g 10001 -m 0755 /run/wallcal-agent \
    && install -d -o 10001 -g 10001 -m 0750 /var/lib/wallcal-agent \
    && install -d -o root -g root -m 0755 /config

COPY docker/entrypoint.sh /usr/local/bin/wallcal-entrypoint

# lgpio makes its notification pipes in its working directory. The root filesystem is read-only under Compose and
# /tmp is a tmpfs there.
ENV LG_WD=/tmp \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    WALLCAL_CONFIG=/config/agent.yaml \
    WALLCAL_CONFIG_WAIT=1

# No USER line: the entrypoint needs root to give the agent its device groups, and drops it before the agent starts.
ENTRYPOINT ["wallcal-entrypoint"]
CMD ["wallcal-agent"]

# The agent writes a heartbeat every 10 seconds. A bad config keeps it up but unhealthy.
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
    CMD ["wallcal-agent", "health"]
