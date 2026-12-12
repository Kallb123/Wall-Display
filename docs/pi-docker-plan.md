# The Pi in Docker

Setting up the Pi's software today takes several steps. The kiosk comes from `kiosk/setup.sh`. The agent comes from `pi-agent/install.sh`, which installs apt packages, makes a system user, puts it in four device groups, builds a venv and installs a systemd unit. The camera needs `install.sh --vision`, a second user and a second, sandboxed unit. An upgrade means pulling the repo and running the installer again.

This plan moves everything on the Pi that can run in a container into one Compose project, so getting going is:

```sh
git clone --depth 1 https://github.com/kallb123/wall-display.git
cd wall-display/pi
cp .env.example .env        # then set the display id and the broker
docker compose up -d
```

and an upgrade is `git pull && docker compose pull && docker compose up -d`.

This plan adds the **Pi in Docker track** (PRs D.1 to D.5) to the [implementation plan](implementation-plan.md#pi-in-docker-track).

---

## 1. What goes in a container and what doesn't

| Part | In Docker? | Why |
|---|---|---|
| `pi-agent` (button, presence, light, screen power, fallback, MQTT, discovery) | **Yes**, service `agent` | A long-running service that needs a few device nodes and the broker. |
| `wallcal-vision` (the camera's motion and person detection) | **Yes**, service `vision`, profile `camera` | The same, plus the camera. A container with no network is a natural fit for its sandbox. |
| `wallcal-agent calibrate`, `replay` and `--record-presence` | **Yes**, run through the `agent` service (`docker compose run`) | They are parts of the agent. |
| The calendar app and Mosquitto, for a Pi that is its own server | **Yes**, profile `server` | The same images as on a home server (the app is already published for arm64). |
| AirPlay receivers: UxPlay (the screen) and Shairport Sync (an AirPlay 2 speaker) | **Yes**, services `airplay` and `airplay-speaker`, profiles of the same names | On the host network, with the kiosk's Wayland and PipeWire sockets. Optional. The design is in [casting-plan.md](casting-plan.md) (PRs C.2 to C.6). |
| The kiosk (labwc and Chromium) | **No** | It needs the console's auto-login, the GPU, DRM and a real Wayland session on the Pi's own screen. Running it in a container would be fragile and gain nothing. `kiosk/setup.sh` stays as it is, apart from one small change (§4.3). |
| `hw-probe` | **No** | One-off, interactive checks of bare hardware and of Chromium's own rendering, made before anything else is installed. They stay a plain Python tool. |

The systemd install (`install.sh`) stays supported as the way to run without Docker. The docs lead with Docker once D.5 lands (§8).

---

## 2. The `pi/` folder

```text
pi/
├── docker-compose.yml     # agent, vision (profile camera), calendar-app and mosquitto (profile server)
├── .env.example           # the few settings most people need; copied to .env (gitignored)
├── config/                # optional: agent.yaml for anything the .env doesn't cover (gitignored but for a README)
├── models/                # optional: person.onnx for the camera's person detection (gitignored but for a README)
└── recordings/            # presence recordings for replay (gitignored but for a README)
```

`.env.example`:

```sh
# Which display this Pi is (an id from the server's displays:) and where the broker is.
WALLCAL_DISPLAY_ID=hallway
# An IP address: a name ending in .local (mDNS) doesn't resolve inside a container.
WALLCAL_MQTT_HOST=192.168.1.10
WALLCAL_MQTT_PORT=1883
WALLCAL_MQTT_USERNAME=
WALLCAL_MQTT_PASSWORD=
# Which sensors are wired up: any of button, presence, light, separated by commas.
WALLCAL_SENSORS=
# black (default) | cec | output. See "Screen power" in pi-agent/README.md.
WALLCAL_SCREEN_BACKEND=black

# What to run on this Pi. Add camera for the webcam, server to run the app and Mosquitto here too (leave
# WALLCAL_MQTT_HOST empty then),
# airplay to mirror to the wall from an iPhone and airplay-speaker for an AirPlay 2 speaker (casting-plan.md).
COMPOSE_PROFILES=
# Image tag for every service: latest follows main; pin a release (1.2.3) to hold still.
WALLCAL_TAG=latest
TZ=Europe/London

# Only if the Pi's device numbers differ from these (the kernel hands out the GPIO and CEC ones at boot).
# `wallcal-agent doctor` tells you if they need changing.
# WALLCAL_GPIO_MAJOR=254
# WALLCAL_CEC_MAJOR=239

# With the server profile: where the app keeps its data, such as a USB SSD (owned by uid 1000). Default ../data.
# WALLCAL_DATA_DIR=/mnt/ssd/wallcal-data
```

`COMPOSE_PROFILES` in `.env` is read by Compose itself, which is what lets a bare `docker compose up -d` start the camera or the server parts on the Pis that want them. The agent container is given the same value as `WALLCAL_COMPOSE_PROFILES` (a container isn't told which profiles are on), which is how it knows about `server` (section 6).

---

## 3. Images

Two new images are published by `.github/workflows/publish.yml`, alongside `calendar-app`, with the same tags (`:latest`, `:sha-<short sha>`, and `:1.2.3` and `:1.2` on release tags). Each is built for **linux/arm64** (the Pi, on the native arm runner as the app is) and **linux/amd64** (for CI and for trying the agent with `--fake-hardware` on a laptop).

Both are targets of the one `pi-agent/Dockerfile`: `agent` and `vision`, each built `FROM` a shared `base` stage so the apt packages, users and entrypoint are written once. Their layers are ordered by how often they change (dependencies before the agent's own code, the version label last), so an update that only changes the agent's code downloads only its small wheel. CI and the publish workflow always name the target.

| Image | Holds | Size (uncompressed, as `docker image inspect` gives it; CI's limit) |
|---|---|---|
| `ghcr.io/kallb123/wall-display/pi-agent` | The agent on `python:3.11-slim-bookworm` (the Python the Pi and CI use), installed from a wheel built in a first stage. `cec-utils`, `wlopm` (or `wlr-randr` where the base has no `wlopm`) and `lgpio` from PyPI, with the C library its wheel needs. | about 225 MB, of which the Python base is about 195 MB (CI fails over 260 MB) |
| `ghcr.io/kallb123/wall-display/pi-agent-vision` | The same, plus the `[vision]` extra (`opencv-python-headless`, `numpy`, `onnxruntime`). Its default command is `wallcal-vision`. | about 685 MB (CI fails over 760 MB) |

Both run as a fixed non-root user, `wallcal` (uid and gid **10001**), after a small entrypoint has set up its device groups (§4.1). Neither image holds a config, a secret or a model.

---

## 4. Hardware access

### 4.1 Devices and groups

The agent needs a few device nodes, and which ones depends on what is wired up and which Pi it is:

| What | Node | Notes |
|---|---|---|
| Button, presence OUT pin | `/dev/gpiochip*` | `lgpio`. Pi 5 kernels have moved the header's chip between `gpiochip0` and `gpiochip4`. |
| Presence over UART | `/dev/serial0` → `/dev/ttyAMA0` (or `ttyS0`), `/dev/ttyUSB*`, `/dev/ttyACM*` | `serial0` is a symlink, so the entrypoint resolves it. |
| Light sensor | `/dev/i2c-1` (or the configured bus) | |
| Screen `cec` | `/dev/cec0` | |
| Camera (vision only) | `/dev/video*` | |

Compose's `devices:` list fails to start a container when a listed node is missing, so it can't be used for "whatever this Pi has", and it misses a camera or a USB serial adapter that is plugged in later. So:

- `/dev` is bind-mounted **read-only** into the container. A read-only mount still lets a process open a device node for reading and writing. It only stops new nodes being made.
- **`device_cgroup_rules`** allow only the classes of device the service needs: I²C (major 89), the Pi's UART and USB serial (204, 188 and 166, and only minors 64 and 65 of major 4, which are `ttyS0` and `ttyS1`, because the rest of major 4 is the virtual consoles), and for `vision` only video4linux (81). The GPIO chip and CEC majors are assigned at boot on some kernels. D.2 measures them on a Pi 4 and a Pi 5, on Bookworm and Trixie, and puts the stable ones in the Compose file. Any that move go in `.env` (`WALLCAL_GPIO_MAJOR`, `WALLCAL_CEC_MAJOR`) with the measured defaults, and `wallcal-agent doctor` prints the right line (§4.4).
- **Groups.** The device nodes belong to host groups (`gpio`, `i2c`, `dialout`, `video`) whose numbers differ from one install to the next, so they can't be baked into the image. The entrypoint starts as root with only `CAP_SETUID` and `CAP_SETGID`. It looks at the nodes the config uses, collects their group ids, and runs the agent with `setpriv` as uid 10001 with exactly those groups as supplementary groups, every capability cleared (`--inh-caps=-all --bounding-set=-all`), and `no-new-privileges`. A node that isn't there is skipped, and the agent reports it in its usual way ("will keep trying"), so a sensor plugged in later still works.

Everything else is locked down: `read_only: true` for the root filesystem, a `tmpfs` for `/tmp`, `cap_drop: [ALL]` apart from the two above, `security_opt: [no-new-privileges:true]`, and `init: true` so signals reach the agent and `docker compose stop` is a clean stop (the agent publishes `offline` itself, as it does under systemd).

### 4.2 The vision container

The systemd sandbox (`wallcal-vision.service`) maps onto Compose:

| systemd | Compose |
|---|---|
| `PrivateNetwork=yes`, `IPAddressDeny=any`, `RestrictAddressFamilies=AF_UNIX` | `network_mode: none` |
| `DevicePolicy=closed`, `DeviceAllow=char-video4linux rw` | `device_cgroup_rules: ['c 81:* rw']` and `/dev` read-only |
| Its own user, `SupplementaryGroups=video` | uid and gid 10002, user `wallcal-camera`, given the camera's group by the same entrypoint (`WALLCAL_DEVICES=/dev/video*`, as the service has no config to ask) and always the video group, 44 as on Debian and Raspberry Pi OS, overridable with `WALLCAL_VIDEO_GID` in `.env` |
| `CPUQuota=60%`, `MemoryMax=450M` | `cpus: 0.6`, `mem_limit: 450m` |
| `Nice=10` | `cpu_shares: 256` (a quarter of the default weight) |
| `ProtectSystem=strict`, `CapabilityBoundingSet=`, `NoNewPrivileges=yes` | `read_only: true`, `cap_drop: [ALL]` after the entrypoint, `no-new-privileges` |

The agent and `vision` share a named volume mounted at `/run/wallcal-agent` in both (read-only in `vision`; connecting to a socket works on it), which holds the Unix socket. The socket's group is a shared gid (10003) named `wallcal-vision`, the same name as the systemd install's group so the agent's lookup works unchanged in both, and `WALLCAL_EXTRA_GROUPS` gives it to both users (the agent needs it to hand the socket over), so only those two can connect, as with the `wallcal-vision` group today. The model folder is `./models`, mounted read-only at `/models` in `vision` and, so that `wallcal-agent doctor` can check the file the config names, in the agent too. `vision` has `HEALTHCHECK NONE`: the agent's check would read the agent's heartbeat from the shared volume and report it under the wrong name. The default `person.model` path becomes `/models/person.onnx` when the agent runs in the image (`WALLCAL_MODELS_DIR` set by the image, and a path in the config still wins). Docker has no `Nice=`, so `cpus` is the hard cap that protects Chromium, as `CPUQuota` is today.

### 4.3 Screen power: the `output` back end

`output` runs `wlopm` against the kiosk's Wayland compositor, whose socket is in the kiosk user's `/run/user/<uid>`. The container gets the host's `/run/user` bind-mounted read-only with `rslave` propagation, so the kiosk user's `/run/user/1000` (a tmpfs made at login, maybe after the container starts) shows up, and the default `screen.output.wayland_display` of `/run/user/1000/wayland-0` works unchanged. Today the kiosk launcher (`kiosk/bin/wallcal-kiosk`) gives the `wallcal-agent` user access to the folder and the socket with `setfacl`. The container's user doesn't exist on the host, so the launcher also grants the same access to **uid 10001** (`WALLCAL_KIOSK_AGENT_UID`, default 10001; `setfacl` takes a number). This is the one kiosk change, and `kiosk/test` covers it. The casting track (PR C.2, [casting-plan.md](casting-plan.md) §5.4) later turns the single uid into a list, `WALLCAL_KIOSK_SHARE_UIDS`, so the AirPlay receivers can reach the kiosk's Wayland and PipeWire sockets too, each only the ones it needs.

### 4.4 `wallcal-agent doctor`

A new command, run as `docker compose run --rm agent wallcal-agent doctor` (it works under systemd too). For each part the config turns on it says what it needs, whether the node is there, whether the agent can open it, and if not, why and what to change: I²C off in `raspi-config`, the serial console still on, a device major not allowed by the cgroup rules (with the `.env` line to add), the kiosk's Wayland socket not shared. It reads only. It is the first thing the README's troubleshooting section points to.

---

## 5. Config

- The `.env` covers the common case: the display id, the broker and its login, which sensors are on, and the screen back end. The agent reads `WALLCAL_*` variables **on top of** its config file. A variable that is set wins over the file, and the start-up log lists which keys came from the environment (never the password's value).
- Anything else (pins, presence inputs and fusion, the LD2420's zones, the light sensor's chip, the camera) goes in `pi/config/agent.yaml`, mounted read-only, in exactly the format of today's `/etc/wallcal-agent/config.yaml`. The file is optional: with only the `.env` the agent runs with the defaults.
- `.env` is gitignored (the root `.gitignore` already ignores `.env`), and the README tells you to make it `0600` because it holds the MQTT password.
- **A config error doesn't crash-loop.** Under Docker's `restart: unless-stopped`, an agent that exits on a bad config would restart every few seconds and bury the error in the log. So in the image (`WALLCAL_CONFIG_WAIT=1`) the agent logs the problem once, stays up and unhealthy, and reads the config again every 30 seconds, so fixing the file is enough.
- **Health.** `wallcal-agent health` exits 0 while the main loop has written a heartbeat file in `/run/wallcal-agent` within the last 30 seconds and the config is good. It is the image's `HEALTHCHECK`, so `docker compose ps` shows `healthy` or `unhealthy`.
- **State** (`state.json`, the saved camera switch) lives in a named volume at `/var/lib/wallcal-agent`, so it survives an upgrade or a re-created container.

---

## 6. The `server` profile: a Pi that is its own server

With `COMPOSE_PROFILES=server`, the same `docker compose up -d` also runs `calendar-app` and `mosquitto` on the Pi, from the same images as on a home server. They use the repo's root `config/`, `data/` and `mosquitto/` folders, so the README's server set-up applies unchanged. The app's data is `../data` unless `WALLCAL_DATA_DIR` in `.env` points elsewhere, such as a USB SSD (owned by uid 1000). Mosquitto's port 1883 is published, for Home Assistant and other displays.

The agent reaches the broker as `mosquitto` without being told. Compose passes it `WALLCAL_COMPOSE_PROFILES: ${COMPOSE_PROFILES:-}`, and when that list has `server` in it (words trimmed, any case) and neither `WALLCAL_MQTT_HOST` nor `mqtt.host` in the config file is set, the agent's broker host is `mosquitto`. An explicit host, from the environment or the file, still wins, so with the server profile `WALLCAL_MQTT_HOST` stays empty in `.env`. The start-up log and `wallcal-agent doctor` say the broker came from the server profile. This works only with `COMPOSE_PROFILES=server` in `.env`: Compose gives the container no sign of `docker compose --profile server` on the command line, and the agent would then need `WALLCAL_MQTT_HOST=mosquitto`. The kiosk's URL is `http://localhost:8080/display?id=<id>`. This is for a household without a home server. The README recommends a Pi 5 with 4 GB or more and the `data/` folder on a USB SSD rather than the SD card, and H.1's render numbers say what Chromium has left.

---

## 7. Logs, updates and tools

- **Logs:** `docker compose logs -f agent`. Every service uses the `json-file` driver with `max-size: 10m` and `max-file: 3`, so logs can't wear out or fill an SD card.
- **Updates:** `git pull && docker compose pull && docker compose up -d`. `WALLCAL_TAG` pins every service at once.
- **Start at boot:** `restart: unless-stopped`, with Docker's own service enabled (the default when it's installed with the official script).
- **Calibrating the LD2420:** `docker compose stop agent` (it holds the serial port), then `docker compose run --rm agent wallcal-agent calibrate ld2420`, then `docker compose start agent`.
- **Recording and replay:** `WALLCAL_RECORD_PRESENCE=/recordings/evening.jsonl` in `.env` (into `./recordings`), and `docker compose run --rm agent wallcal-agent replay /recordings/evening.jsonl --config /config/other.yaml`.
- **Installing Docker:** the README gives the official one-liner (`curl -fsSL https://get.docker.com | sh`) and `sudo usermod -aG docker $USER`. Nothing in the repo installs Docker itself.

---

## 8. Moving from the systemd install

`install.sh` gains `--uninstall`, which stops, disables and removes `wallcal-agent.service` and `wallcal-vision.service` and the venv, and keeps `/etc/wallcal-agent/` and `/var/lib/wallcal-agent/` (and says where they are). Moving to Docker is then:

1. `sudo ./pi-agent/install.sh --uninstall`
2. `sudo cp /etc/wallcal-agent/config.yaml pi/config/agent.yaml`, then fill in `.env` (or leave its broker lines empty so the file's values are used).
3. `sudo cp /var/lib/wallcal-agent/models/* pi/models/` for a camera with a model.
4. `docker compose up -d`, then `docker compose cp /var/lib/wallcal-agent/state.json agent:/var/lib/wallcal-agent/` if the camera switch should carry over.

The systemd install stays tested in CI (`test_install.py`, `kiosk/test`) and documented, second, as the way to run without Docker. Whether to retire it later is an open question (§11).

---

## 9. CI

- `publish.yml` builds and pushes `pi-agent` and `pi-agent-vision` for both platforms, as it does the app, and a pull request that changes either Dockerfile builds them without pushing.
- A new `pi-images` job in `ci.yml` builds both images for amd64 and:
  - starts `agent` with `--fake-hardware` against a Mosquitto service container, and checks that it publishes `pi/availability` `online`, its discovery configs and a diagnostics reading, that `wallcal-agent health` turns healthy, and that `docker stop` leads to `offline`;
  - starts it with a bad config and checks that it stays up, unhealthy, with one error in the log;
  - runs the entrypoint against a fake `/dev` and checks the groups it gives and that the agent runs as 10001 with no capabilities;
  - starts `vision` with no camera, and checks that it retries quietly and has no network interface but `lo`;
  - runs `docker compose config` for every mix of profiles, so the Compose file can't drift out of date, and checks that the server profile's services use the repo root's folders;
  - runs `agent` and `mosquitto` from the server profile with no `WALLCAL_MQTT_HOST`, and checks that the agent reaches the Compose Mosquitto (`online`) and says the broker came from the profile.
- The device-major rules and the real hardware are checked by hand on a Pi 4 and a Pi 5 in D.2 and D.3. The findings go in `docs/hardware-findings.md`.

---

## 10. Pull requests

**Tracking:** [#137](https://github.com/Kallb123/Wall-Display/issues/137). Tick the PRs there as they merge.

| PR | Title | Size | Contents |
|---|---|---|---|
| D.1 | Agent image | M | `pi-agent/Dockerfile` (a wheel built in one stage, installed on `python:3.11-slim-bookworm` with `cec-utils`, `wlopm` and `lgpio`); the entrypoint that collects the device groups and drops to uid 10001 with `setpriv`; `WALLCAL_*` environment overrides on top of the config file, logged by key; `WALLCAL_CONFIG_WAIT` (wait and re-read rather than exit on a bad config); `wallcal-agent health` and the heartbeat file, as the image's `HEALTHCHECK`; publishing for arm64 and amd64; the `pi-images` CI job's agent checks. pytest for the overrides, the waiting and the health command, and a shell test for the entrypoint. |
| D.2 | The Pi Compose stack | M | The `pi/` folder: `docker-compose.yml` with the `agent` service (read-only `/dev`, the cgroup rules, the state and socket volumes, the kiosk's runtime folder, the log limits), `.env.example`, and the `config/` and `recordings/` folders with READMEs. The device majors measured on a Pi 4 and a Pi 5 (Bookworm and Trixie) and written into the file or `.env`. `wallcal-agent doctor`. The kiosk launcher's ACL for uid 10001 (`WALLCAL_KIOSK_AGENT_UID`), with its test. `install.sh --uninstall` and the move-over steps (§8). The `pi-agent/README.md` "Run with Docker" section. Checked on a Pi 4 and a Pi 5 with the button, an LD2410 on the OUT pin, an LD2420 on the UART, a VEML7700, and the `cec` and `output` back ends. |
| D.3 | Vision container | M | The `pi-agent-vision` image; the `vision` service in profile `camera` with the sandbox from §4.2; the shared socket volume and gid; `./models` read-only at `/models` and the image's default model path; `doctor` covering the camera and the model; the `pi-images` job's vision checks. Checked on a Pi 5 with a webcam and a model, and on a Pi 4 with motion only, against H.4's CPU numbers. |
| D.4 | A Pi that is its own server | S | The `server` profile: `calendar-app` and `mosquitto` from the same images and the root `config/`, `data/` and `mosquitto/` folders; the agent defaulting to the broker `mosquitto` when the profile is on; the kiosk URL on `localhost`; the README section with the Pi 5, memory and SSD advice. Checked on a Pi 5 running the kiosk, the app, Mosquitto and the agent together. |
| D.5 | Docker first in the docs | S | The root README, `pi-agent/README.md` and `kiosk/README.md` lead with the Compose set-up (install Docker, clone, `.env`, `up`), with the systemd install moved to a section of its own; calibrate, record and replay through `docker compose run`; troubleshooting starting with `doctor`; architecture §2 (the Pi's services as containers in the diagram and table), §8.1 and §9 updated. No code changes. |

**Order.** D.1, then D.2. D.3 and D.4 after D.2, in either order. D.5 last. The track is independent of the app milestones.

**Exit criteria.** On a freshly flashed Pi with the kiosk set up: installing Docker, cloning, filling in four lines of `.env` and `docker compose up -d` gives a working agent (the button, presence and light reach Home Assistant, and the screen goes off and on with `cec` or `output`). Adding `camera` to `COMPOSE_PROFILES` and a model to `pi/models` adds person detection, with the container unable to reach the network. Unplugging and re-plugging a USB sensor or the camera recovers without a restart. `docker compose pull && docker compose up -d` upgrades everything. A Pi moved over from the systemd install keeps its config and camera switch. And a Pi with `server` in its profiles runs the whole wall on its own.

---

## 11. Risks and open questions

| Risk | Mitigation |
|---|---|
| GPIO and CEC device majors move between kernels | Measured in D.2 on both Pis and both releases; `.env` overrides with the measured defaults; `doctor` prints the line to add. |
| `lgpio` from PyPI behaves differently from Raspberry Pi OS's `python3-lgpio` | D.2 runs the button and the OUT pin on a Pi 4 and a Pi 5. If the PyPI build falls short, the image adds the Raspberry Pi apt repository for `python3-lgpio` instead. |
| A container with `/dev` mounted sees more than it should | Read-only, the cgroup rules allow only the listed classes, and the agent runs non-root with only the groups of the nodes it uses. `/dev/mem` and the like are neither allowed by the rules nor readable by its groups. |
| Docker's own overhead on a Pi 4 | The agent is idle most of the time; Docker adds about 50 MB of memory for its daemon. D.2 compares the Pi's free memory and Chromium's frame times with H.1's numbers. |
| The camera container's limits are looser than systemd's | Most map one to one (§4.2). `Nice` has no exact match; `cpus` is the hard cap, as `CPUQuota` was. |
| SD card wear from logs and image layers | Log size limits; images pulled only on upgrade; `data/` on an SSD for the `server` profile. |

Open questions:

- Should the systemd install be retired once the Docker one has run on real Pis for a while, or kept as the light option?
- Should the kiosk's `setup.sh` offer to install Docker and bring the stack up (`--with-agent`), so a new Pi is one script?
- Is a single image with the vision extra as an optional layer worth the build complexity, against two images?

---

## 12. Docs to update as the PRs land

- [architecture.md](architecture.md): §2 (the diagram and the component table), §8.1 (how the agent runs), §9 (the Pi's Compose project beside the home server's), §10 (an agent with a bad config).
- [implementation-plan.md](implementation-plan.md): the Pi in Docker track.
- [pi-agent/README.md](../pi-agent/README.md): Run with Docker, `doctor`, the environment variables, move-over steps, and the systemd install second.
- [kiosk/README.md](../kiosk/README.md): the agent uid's ACL, and the `server` profile's `localhost` URL.
- The root [README.md](../README.md): "Pi agent" pointing to `pi/`.
- [tools/hw-probe/README.md](../tools/hw-probe/README.md): one line saying the probes stay native and why.
