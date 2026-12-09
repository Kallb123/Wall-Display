# The Pi agent and the Pi's vision service as container images. Built for linux/arm64 (the Pi) and linux/amd64 (CI, and
# trying the agent with --fake-hardware on a laptop). They hold no config, secret or model: the Compose project in pi/
# supplies those.
#
# One file, two images, chosen with --target:
#
#   agent   the agent: sensors, screen power and MQTT. Small, and what everyone runs.
#   vision  the agent's image plus OpenCV and ONNX Runtime, for the webcam. Several times the size, so it is a
#           separate image that only the camera profile pulls.
#
# The vision image is built FROM the agent one, so the two share every layer up to the vision packages, and the
# entrypoint, users and labels are written once. Always pass --target: the last stage of the file is the agent, so a
# plain `docker build` gives the agent too, but CI and the publish workflow name the target so that is never relied on.

# The first stage builds the agent's wheel and fetches the wheel of every dependency, so the final image needs no
# compiler and no network for pip. lgpio is not a dependency of the package (gpiozero only uses it if it is there),
# so it is asked for by name. Its PyPI wheel carries its own C library.
FROM python:3.11-slim-bookworm AS build
WORKDIR /src
COPY pyproject.toml README.md ./
COPY src ./src
RUN pip wheel --no-cache-dir --wheel-dir /wheels . lgpio

# The same again with the camera's extras (OpenCV, NumPy and ONNX Runtime), for the vision image only. It is a stage
# of its own so the agent image never builds, or even fetches, them.
FROM python:3.11-slim-bookworm AS vision-build
WORKDIR /src
COPY pyproject.toml README.md ./
COPY src ./src
RUN pip wheel --no-cache-dir --wheel-dir /wheels ".[vision]" lgpio

FROM python:3.11-slim-bookworm AS agent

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

# The group of the vision service's socket. It has the same name as the group the systemd install uses, because the
# agent looks the group up by that name when it makes the socket (camera_input.py), and that has to work in both. The
# agent has to be in the group to give the socket to it. What puts it there is WALLCAL_EXTRA_GROUPS below, as the
# entrypoint sets the groups itself, and the usermod only makes `id wallcal` tell the truth. /models is an empty mount
# point: Compose puts pi/models there, read-only, and the agent only reads it to check the file for doctor.
RUN groupadd --gid 10003 wallcal-vision \
    && usermod --append --groups wallcal-vision wallcal \
    && install -d -o root -g root -m 0755 /models

COPY docker/entrypoint.sh /usr/local/bin/wallcal-entrypoint

# lgpio makes its notification pipes in its working directory. The root filesystem is read-only under Compose and
# /tmp is a tmpfs there.
ENV LG_WD=/tmp \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    WALLCAL_CONFIG=/config/agent.yaml \
    WALLCAL_CONFIG_WAIT=1 \
    WALLCAL_MODELS_DIR=/models \
    WALLCAL_EXTRA_GROUPS=10003

# No USER line: the entrypoint needs root to give the agent its device groups, and drops it before the agent starts.
ENTRYPOINT ["wallcal-entrypoint"]
CMD ["wallcal-agent"]

# The agent writes a heartbeat every 10 seconds. A bad config keeps it up but unhealthy.
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
    CMD ["wallcal-agent", "health"]

# The vision service: the agent's image with the camera's packages and a user of its own.
#
# It runs as 10002, not as the agent, so a flaw in the video code (the part that parses what a camera sends) gets
# neither the agent's state nor its device groups. Its only way out is the socket the agent opens, and the agent
# checks everything it receives. The entrypoint gives it the camera's group by looking at /dev/video* (WALLCAL_DEVICES,
# as it has no config file to ask) and the socket group, and drops it to no capabilities like the agent.
#
# 44 is the video group's number on Debian and on Raspberry Pi OS. If a host differs, Compose's WALLCAL_VIDEO_GID
# replaces it, and `wallcal-vision doctor` says so.
FROM agent AS vision

# The wheels are mounted for this one step, as above. If `import cv2` ever needs a system library on slim, the
# install belongs here and nowhere else: the agent image must stay small.
RUN --mount=type=bind,from=vision-build,source=/wheels,target=/wheels \
    pip install --no-cache-dir --no-index --find-links /wheels "wallcal-pi-agent[vision]" lgpio

RUN groupadd --gid 10002 wallcal-camera \
    && useradd --uid 10002 --gid 10002 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin wallcal-camera

LABEL org.opencontainers.image.title="Wall Display Pi vision service" \
      org.opencontainers.image.description="The Wall Display camera service for the Raspberry Pi: motion and person detection."

ENV WALLCAL_RUN_UID=10002 \
    WALLCAL_RUN_GID=10002 \
    WALLCAL_DEVICES="/dev/video*" \
    WALLCAL_EXTRA_GROUPS=10003,44

CMD ["wallcal-vision"]

# The agent's health check reads the agent's heartbeat from the shared volume, so inherited here it would report the
# agent's health under the vision service's name and hide a stuck camera. There is nothing better to ask the service,
# which only has a socket to the agent, so it has none: Compose restarts it if it exits.
HEALTHCHECK NONE

# The last stage is the default target, so a plain `docker build pi-agent` still gives the agent image.
FROM agent
