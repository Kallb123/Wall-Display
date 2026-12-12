# The Pi agent and the Pi's vision service as container images. Built for linux/arm64 (the Pi) and linux/amd64 (CI, and
# trying the agent with --fake-hardware on a laptop). They hold no config, secret or model: the Compose project in pi/
# supplies those.
#
# One file, two images, chosen with --target:
#
#   agent   the agent: sensors, screen power and MQTT. Small, and what everyone runs.
#   vision  the agent plus OpenCV and ONNX Runtime, for the webcam. Several times the size, so it is a separate image
#           that only the camera profile pulls.
#
# Both are built FROM the same base stage (apt packages, users, entrypoint), so those are written once. Always pass
# --target: the last stage of the file is the agent, so a plain `docker build` gives the agent too, but CI and the
# publish workflow name the target so that is never relied on.
#
# The layers are in the order they change, because the Pi downloads again every layer that changes, and everything
# after it is rebuilt as a new layer: the base image, the apt packages and users (rarely), the dependencies (when
# pyproject.toml's lists change), then the agent's own code (most commits), then the version (every commit, and only
# in labels). So an update that only changes the agent's code downloads the agent's own wheel, a few hundred kB, and
# not its dependencies again, nor the camera's 90 MB of OpenCV and ONNX Runtime.

# The dependency lists, read from pyproject.toml. A stage of their own so the stages below are keyed on the lists alone:
# a change elsewhere in pyproject.toml (a dev tool's version, say) writes the same files, and nothing below is rebuilt.
# lgpio is not a dependency of the package (gpiozero only uses it if it is there), so it is asked for by name. Its PyPI
# wheel carries its own C library.
FROM python:3.11-slim-bookworm AS requirements
COPY pyproject.toml /src/
RUN list='import sys, tomllib; p = tomllib.load(open("/src/pyproject.toml", "rb"))["project"]; print(*p["dependencies"], *(d for e in sys.argv[1:] for d in p["optional-dependencies"][e]), "lgpio", sep="\n")' \
    && python -c "$list" > /agent.txt \
    && python -c "$list" vision > /vision.txt

# The wheel of every dependency, so the final image needs no compiler and no network for pip.
FROM python:3.11-slim-bookworm AS deps
COPY --from=requirements /agent.txt /wheels/requirements.txt
RUN pip wheel --no-cache-dir --wheel-dir /wheels -r /wheels/requirements.txt

# The same with the camera's extras (OpenCV, NumPy and ONNX Runtime), for the vision image only. A stage of its own so
# the agent image never builds, or even fetches, them.
FROM python:3.11-slim-bookworm AS vision-deps
COPY --from=requirements /vision.txt /wheels/requirements.txt
RUN pip wheel --no-cache-dir --wheel-dir /wheels -r /wheels/requirements.txt

# The agent's own wheel, without its dependencies. This is the stage that changes with the agent's code.
FROM python:3.11-slim-bookworm AS build
WORKDIR /src
COPY pyproject.toml README.md ./
COPY src ./src
RUN pip wheel --no-cache-dir --no-deps --wheel-dir /wheels .

# What the two images share: the system packages, the users and the entrypoint.
FROM python:3.11-slim-bookworm AS base

# cec-utils is for the cec screen back end and wlopm for the output one. wlopm is not in every Debian release and
# the agent works without it, so fall back to wlr-randr (which the output back end can use) as install.sh does.
RUN apt-get update \
    && apt-get install -y --no-install-recommends cec-utils \
    && { apt-get install -y --no-install-recommends wlopm || apt-get install -y --no-install-recommends wlr-randr; } \
    && rm -rf /var/lib/apt/lists/*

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

# The vision service: the agent's code with the camera's packages and a user of its own.
#
# It runs as 10002, not as the agent, so a flaw in the video code (the part that parses what a camera sends) gets
# neither the agent's state nor its device groups. Its only way out is the socket the agent opens, and the agent
# checks everything it receives. The entrypoint gives it the camera's group by looking at /dev/video* (WALLCAL_DEVICES,
# as it has no config file to ask) and the socket group, and drops it to no capabilities like the agent.
#
# 44 is the video group's number on Debian and on Raspberry Pi OS. If a host differs, Compose's WALLCAL_VIDEO_GID
# replaces it, and `wallcal-vision doctor` says so.
FROM base AS vision

# The wheels are mounted for these steps, so they never become a layer. If `import cv2` ever needs a system library on
# slim, the install belongs here and not in base: the agent image must stay small.
RUN --mount=type=bind,from=vision-deps,source=/wheels,target=/wheels \
    pip install --no-cache-dir --no-index --find-links /wheels -r /wheels/requirements.txt

RUN groupadd --gid 10002 wallcal-camera \
    && useradd --uid 10002 --gid 10002 --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin wallcal-camera

ENV WALLCAL_RUN_UID=10002 \
    WALLCAL_RUN_GID=10002 \
    WALLCAL_DEVICES="/dev/video*" \
    WALLCAL_EXTRA_GROUPS=10003,44

CMD ["wallcal-vision"]

# The agent writes a heartbeat that the agent's health check reads from the shared volume. Here it would report the
# agent's health under the vision service's name and hide a stuck camera. There is nothing better to ask the service,
# which only has a socket to the agent, so it has none: Compose restarts it if it exits.
HEALTHCHECK NONE

# The agent's code last, as it changes the most. pip check makes sure the dependencies above are all it needs.
RUN --mount=type=bind,from=build,source=/wheels,target=/wheels \
    pip install --no-cache-dir --no-index --no-deps /wheels/*.whl \
    && pip check

# The version is different for every commit, and a build ARG is part of the cache key of every RUN after it, so
# nothing but labels may follow it.
ARG VERSION=dev
LABEL org.opencontainers.image.title="Wall Display Pi vision service" \
      org.opencontainers.image.description="The Wall Display camera service for the Raspberry Pi: motion and person detection." \
      org.opencontainers.image.source="https://github.com/kallb123/wall-display" \
      org.opencontainers.image.version="${VERSION}"

# The agent. Last in the file, so it is the default target: a plain `docker build pi-agent` gives the agent image.
FROM base AS agent

RUN --mount=type=bind,from=deps,source=/wheels,target=/wheels \
    pip install --no-cache-dir --no-index --find-links /wheels -r /wheels/requirements.txt

CMD ["wallcal-agent"]

# The agent writes a heartbeat every 10 seconds. A bad config keeps it up but unhealthy.
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
    CMD ["wallcal-agent", "health"]

# The agent's code last, as it changes the most. pip check makes sure the dependencies above are all it needs.
RUN --mount=type=bind,from=build,source=/wheels,target=/wheels \
    pip install --no-cache-dir --no-index --no-deps /wheels/*.whl \
    && pip check

# See the vision stage: nothing but labels after the version.
ARG VERSION=dev
LABEL org.opencontainers.image.title="Wall Display Pi agent" \
      org.opencontainers.image.description="The Wall Display agent for the Raspberry Pi: sensors, screen power and MQTT." \
      org.opencontainers.image.source="https://github.com/kallb123/wall-display" \
      org.opencontainers.image.version="${VERSION}"
