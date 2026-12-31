# Pi agent

A small Python service that runs on the Raspberry Pi next to the kiosk and talks to the same MQTT broker as the Wall Display app. It is the Pi's side of the contract in [`contracts/mqtt.json`](../contracts/mqtt.json).

What it does so far:

- Publishes `pi/availability`: `online` while it runs, and `offline` from the broker's last will if it dies, or from the agent itself on a clean stop.
- Publishes Home Assistant discovery configs for a "Wall Calendar Pi" device, with diagnostic entities (such as CPU temperature, CPU, memory and disk usage, uptime and panel power) and, when the button, the presence sensor and the light sensor are on, a Button event entity, a Presence binary sensor and an Illuminance sensor. The presence sensor also gets a Presence detail sensor, a Presence distance sensor (with an LD2420), a People in view sensor (with a camera that has person detection) and, with several inputs, one binary sensor for each input.
- Publishes the CPU temperature, uptime, CPU, memory and disk usage, disk read and write speeds and Wi-Fi signal every minute, and when it last connected to the broker and how many times it has reconnected. On a Pi with the Wi-Fi watchdog ([`pi/wifi-watchdog`](../pi/wifi-watchdog/README.md)) it also publishes how many recovery steps the watchdog has taken since boot, the last one, and the name of the Wi-Fi network the Pi is on. On a Pi 5 with the power meter ([`pi/power-meter`](../pi/power-meter/README.md)) it also publishes an estimate of the power the Pi is using.
- Turns the panel on and off when the app asks (`pi/screen/set`), and publishes what the panel is doing (`pi/screen/state`). See [Screen power](#screen-power).
- Reads a push button on a GPIO pin, tells single, double and long presses apart, and publishes each one to `pi/button`. See [Button](#button).
- Reads an LD2410 or LD2420 mmWave sensor, from a GPIO pin or its serial data, and can add other sensors (a door sensor on a pin, a Zigbee PIR through MQTT), or watches with a USB camera, for movement and, with a model you provide, for people. It publishes whether someone is there to `pi/presence` (retained). See [Presence](#presence).
- Reads a VEML7700 or BH1750 ambient light sensor over I²C and publishes the room's brightness in lux to `pi/illuminance`, when it changes meaningfully and at least every 30 seconds. See [Light sensor](#light-sensor). Without one, the camera can estimate it instead: see [Light from the camera](#light-from-the-camera).
- If the app goes away, turns the screen off when nobody is there and on again when someone comes, and off and on at the screen-off times of the display's schedule, until the app is back. See [Offline fallback](#offline-fallback).

The agent only talks to the broker. It holds no state of its own, and the app works the same without it. With the default `black` screen back end it does nothing to the panel at all.

## Run with Docker

Docker is the way to run the agent. It is published as a container image, and the [`pi/`](../pi) folder is a Docker Compose project that runs it with the right device access, so there is no installer, no user to make and no venv to keep up to date. [Install without Docker (systemd)](#install-without-docker-systemd) is the second way, and stays supported.

You need the kiosk Pi from [`kiosk/README.md`](../kiosk/README.md) (the kiosk stays a native install, not a container), and the Wall Display broker reachable from it. If you have no home server, the Pi can run the broker and the app itself: see [A Pi that is its own server](#a-pi-that-is-its-own-server). Install Docker with its own script, and add yourself to its group (log out and in again afterwards):

```sh
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER
```

Then, on the Pi:

```sh
git clone --depth 1 https://github.com/kallb123/wall-display.git
cd wall-display/pi
cp .env.example .env
chmod 600 .env        # it holds the MQTT password
nano .env             # the display id, the broker, which sensors, the screen back end
docker compose up -d
```

The `.env` is only what the agent needs to start: the display's id (as on the app's Displays tab), the broker and its login, which sensors are wired, and the screen back end. Once it is running, its tuning is changed from the app: see [Settings from the app](#settings-from-the-app).

Use the broker's IP address in `.env`. A name that ends in `.local` doesn't resolve inside a container. Docker starts the agent again after a reboot (`restart: unless-stopped`). If something doesn't work, start with [Troubleshooting](#troubleshooting).

- **Logs:** `docker compose logs -f agent`. They are kept in three files of 10 MB at most, so they can't fill or wear out the SD card.
- **Health:** `docker compose ps` shows `healthy` or `unhealthy`. A config that is wrong keeps the agent up and unhealthy, and says what is wrong once in the log. It reads the config again every 30 seconds, so fixing the file is enough.
- **Update:** `git pull && docker compose pull && docker compose up -d`. `latest` follows the main branch. Set `WALLCAL_TAG` in `.env` to a release such as `1.2.3` to hold still.
- **More settings:** the `.env` covers the display id, the broker and its login, the sensors and the screen back end. The tuning (timings, ranges, the camera's settings and mask, the fallback) is changed in the app's **Pi agent** panel ([Settings from the app](#settings-from-the-app)). For the wiring and hardware (pins, presence inputs, the LD2420's zones, the light sensor's chip) put an `agent.yaml` in `pi/config/`, in the format of [`config.example.yaml`](config.example.yaml). A variable in `.env` wins over the file. [`pi/config/README.md`](../pi/config/README.md) says how to give the container's user, uid 10001, access to it. Restart the agent after a change: `docker compose restart agent`.
- **Screen power with `output`:** the agent has to reach the kiosk's Wayland socket. The Compose file shows the host's `/run/user` to the container, read-only, and the kiosk launcher (`kiosk/bin/wallcal-kiosk`) gives uid 10001 access to the socket with `setfacl`, as it does the `wallcal-agent` user. `WALLCAL_KIOSK_AGENT_UID` in the kiosk's environment changes the uid, and empty turns it off. Restart the kiosk once after updating it, so the launcher runs again. See [Screen power](#screen-power).
- **Calibrate the LD2420:** the command needs the serial port, so stop the agent first.

  ```sh
  docker compose stop agent
  docker compose run --rm agent wallcal-agent calibrate ld2420
  docker compose start agent
  ```

- **Record and replay:** set `WALLCAL_RECORD_PRESENCE=/recordings/evening.jsonl` in `.env` and run `docker compose up -d`. The file is in `pi/recordings/`, which has to be writable by uid 10001. Replay it with `docker compose run --rm agent wallcal-agent replay /recordings/evening.jsonl --config /config/other.yaml`. See [Record and replay](#record-and-replay) and [`pi/recordings/README.md`](../pi/recordings/README.md).

**Device access.** The container sees the host's `/dev`, read-only, and Docker's device rules allow it to open only the kinds of node the agent uses: I²C, the Pi's UART (`ttyAMA*`, and `ttyS0` and `ttyS1`), USB serial, the GPIO chip and CEC. The entrypoint gives the agent the groups of the nodes its config uses, and it runs as uid 10001 with no capabilities. The GPIO chip and CEC numbers are given out by the kernel when it starts, so they can differ from one Pi and release to another. The Compose file assumes 254 for `/dev/gpiochip*` and 239 for `/dev/cec*`, which have not been measured on real hardware yet (see [`docs/hardware-findings.md`](../docs/hardware-findings.md)). If `ls -l /dev/gpiochip* /dev/cec*` shows other numbers (the major is the first of the two before the date), set `WALLCAL_GPIO_MAJOR` or `WALLCAL_CEC_MAJOR` in `.env`. `wallcal-agent doctor` tells you if that is needed, and what to put.

### The camera in Docker

The camera is a second image, `pi-agent-vision`, that Compose only starts when you ask for it. It is several times the size of the agent's, because it carries OpenCV and ONNX Runtime, so a Pi without a webcam never pulls it. In `pi/.env` set `COMPOSE_PROFILES=camera`, add a `camera` input to `pi/config/agent.yaml` as in [Camera](#camera), and run `docker compose up -d`.

- **The model:** put `person.onnx` in `pi/models/` (see [Getting a model](#getting-a-model)), and set no `person.model`, or one under `/models/`. Both containers see that folder, read-only, as `/models`. Without a model the camera does movement alone. See [`pi/models/README.md`](../pi/models/README.md).
- **The sandbox:** the vision container has no network at all, a read-only root filesystem, no capabilities, uid 10002, and device rules that let it open webcams and nothing else. It talks to the agent only through a Unix socket in a volume they share. This is the container version of the `wallcal-vision` systemd unit, line for line (see the comments in `pi/docker-compose.yml`). It is limited to 0.6 of a core and 450 MB.
- **Check it:** `docker compose run --rm vision wallcal-vision doctor` looks for the camera, the model, the agent's socket and the network, and says what to change. `wallcal-agent doctor` says whether the agent can see the socket group and the model file.
- **If the camera can't be opened:** the container is given the host's video group, which is 44 on Raspberry Pi OS. If `wallcal-vision doctor` says another group owns the camera, set `WALLCAL_VIDEO_GID` in `.env` (`getent group video` shows it) and run `docker compose up -d`.

### A Pi that is its own server

A household without a home server can run the whole wall on one Pi: the kiosk, the calendar app, Mosquitto and the agent. Add the `server` profile in `pi/.env`:

```sh
COMPOSE_PROFILES=server        # or camera,server
WALLCAL_MQTT_HOST=             # leave it empty, so the agent uses the Mosquitto container
```

With it, the same `docker compose up -d` also runs two more services next to the agent:

- `calendar-app`: the app, from the same image as on a home server, on port 8080.
- `mosquitto`: the broker (`eclipse-mosquitto:2`), on port 1883.

They use the repo root's `config/`, `data/` and `mosquitto/` folders, the same as the home server's `docker-compose.yml`, so the set-up in [Running with Docker](../docs/getting-started.md#running-with-docker) applies as it is. From the repo root (`wall-display/`):

```sh
mkdir config data
cp config.example.yaml config/config.yaml        # then edit it
cp secrets.example.yaml config/secrets.yaml      # then edit it
sudo chown 1000:1000 data                        # the app runs as uid 1000, not root
```

Then `docker compose up -d` in `pi/` as before. The example config's `mqtt.url: mqtt://mosquitto:1883` works as it is. The broker allows anonymous connections (see `mosquitto/config/mosquitto.conf`), so keep it on your home network.

- **The agent's broker.** When `server` is in `COMPOSE_PROFILES` and neither `WALLCAL_MQTT_HOST` nor the config file sets `mqtt.host`, the agent connects to `mosquitto`, and the start-up log says the broker came from the server profile. A host set in either place wins. This works only with the profile in `.env`, as above. `docker compose --profile server up -d` on the command line starts the services, but the agent doesn't see the profile, so it would have no broker.
- **The kiosk's URL** on this Pi is `http://localhost:8080/display?id=hallway`: give it to `kiosk/setup.sh` as `--url`. See [`kiosk/README.md`](../kiosk/README.md).
- **Phones and Home Assistant** reach the Pi at its address: the remote is `http://<pi>:8080/remote`, and Home Assistant's MQTT integration points at `<pi>:1883`.
- **Updates** are the same, `git pull && docker compose pull && docker compose up -d`, and cover the app too. Back up `data/` and `config/` as on a home server.

This is a lot for one Pi, because Chromium is already the heaviest thing on it. Use a Raspberry Pi 5 with 4 GB or more, and keep the app's data on a USB SSD and not the SD card, with `WALLCAL_DATA_DIR` in `.env` (it is commented out in `.env.example`; the folder has to be owned by uid 1000, like `data/`):

```sh
WALLCAL_DATA_DIR=/mnt/ssd/wallcal-data
```

The render numbers from the kiosk probes in [`docs/hardware-findings.md`](../docs/hardware-findings.md) (H.1) say how much Chromium has left for the rest.

### Doctor

`wallcal-agent doctor` checks that the Pi is ready for the config, and says what to change when it isn't. It looks at:

- the config (and which settings came from the environment);
- whether the broker's host and port accept a connection (TCP only: it doesn't log in);
- each device node the config uses: whether it is there, whether the agent can open it, and if not, why. That is I²C switched off in `raspi-config`, the serial port switched off or the serial console still on, a device rule missing (it prints the line to add to `.env`, such as `WALLCAL_GPIO_MAJOR=...`), or the node's group not given to the agent;
- the tools the screen back end needs: `cec-client` for `cec`, `wlopm` or `wlr-randr` for `output`;
- with `cec`, whether the app has said that Home Assistant switches the monitor's power too (see [Home Assistant and the monitor's power](#home-assistant-and-the-monitors-power)). That is the one check that speaks to the broker: it logs in as the config says, under its own client id, subscribes to `pi/screen/route` for up to three seconds and publishes nothing. It prints a `warning:` line with what to turn off, and still exits 0;
- for `output`, whether the kiosk's Wayland socket is shared with the agent;
- for a `camera` input, that the agent is in the vision socket's group and, with person detection on, that the model file is there. The camera itself is the vision service's to check: see [The camera in Docker](#the-camera-in-docker).

It only reads: it changes nothing and publishes nothing to the broker. It exits 0 when it found no problems, 1 when it found some, and 2 for a config that is wrong. In Docker, run it in a new container (so it sees what the agent sees), and under systemd as the service user:

```sh
docker compose run --rm agent wallcal-agent doctor
sudo -u wallcal-agent /opt/wallcal-agent/venv/bin/wallcal-agent doctor
```

### Moving from the systemd install

`sudo ./pi-agent/install.sh --uninstall` stops, disables and removes `wallcal-agent.service` and `wallcal-vision.service` and the venv in `/opt/wallcal-agent`. It keeps `/etc/wallcal-agent`, `/var/lib/wallcal-agent` and the users, and prints the steps below. Then, in `wall-display/pi`:

1. Make the `.env` as above. You can leave the broker lines empty, and the config file's values are used.
2. Copy the config, readable by uid 10001: `sudo install -o root -g 10001 -m 0640 /etc/wallcal-agent/config.yaml config/agent.yaml`.
3. For the camera, copy the person-detection model across if you have one (`cp /var/lib/wallcal-agent/models/person.onnx models/`), and set `COMPOSE_PROFILES=camera` in `.env`. If `person.model` in the config names a path, change it to one under `/models/`, or remove it.
4. `docker compose up -d`.
5. To keep the camera switch, copy the saved state in and restart: `docker compose cp /var/lib/wallcal-agent/state.json agent:/var/lib/wallcal-agent/`, then `docker compose restart agent`.

## Troubleshooting

Start with `doctor`. It checks the config, the broker, each device the config uses and the screen back end's tools, and says what to change:

```sh
docker compose run --rm agent wallcal-agent doctor      # under systemd: see Doctor above
docker compose run --rm vision wallcal-vision doctor    # the camera, with the camera profile
```

Then:

1. **`docker compose ps`** shows `healthy` or `unhealthy` for each service. An agent with a config that is wrong stays up and unhealthy, and reads the file again every 30 seconds. `docker compose exec agent wallcal-agent health` prints why in one line.
2. **`docker compose logs agent`** (add `-f` to follow, `--tail 100` for the end). A config error is logged once, naming the key. The agent logs the first failed connection to the broker and then retries quietly, so look at the start of the log.
3. **Nothing in Home Assistant.** Check that `WALLCAL_MQTT_HOST` is an IP address and not a name ending in `.local` (a container can't resolve those), and that `doctor` says the broker accepts a connection.
4. **A sensor does nothing.** `doctor` says whether the device is there and why the agent can't open it: I²C or the serial port off in `raspi-config`, the serial console still on, or a device number that differs on your Pi (it prints the `WALLCAL_GPIO_MAJOR` or `WALLCAL_CEC_MAJOR` line to add to `.env`).
5. **The screen doesn't switch with `output`.** `doctor` says whether the kiosk's Wayland socket is shared with the agent. Restart the kiosk once after updating it (see [`kiosk/README.md`](../kiosk/README.md)).
6. **Changed `.env`?** Run `docker compose up -d` again, which re-creates what changed. A change to `pi/config/agent.yaml` needs `docker compose restart agent`.

Under systemd the same checks are `sudo -u wallcal-agent /opt/wallcal-agent/venv/bin/wallcal-agent doctor`, `systemctl status wallcal-agent` and `journalctl -u wallcal-agent -f`.

## Install without Docker (systemd)

This is the second way to run the agent, and it stays supported. It installs the agent as a systemd service with its own user and venv. You need the kiosk Pi from [`kiosk/README.md`](../kiosk/README.md) (or any Raspberry Pi OS Bookworm or later), and the Wall Display broker reachable from it. Get this folder onto the Pi, the same way as for the kiosk, then:

```sh
sudo ./wall-display/pi-agent/install.sh
sudo nano /etc/wallcal-agent/config.yaml
sudo systemctl restart wallcal-agent
```

`install.sh`:

1. Installs `python3-venv`, `python3-lgpio` (what reads the button's GPIO), `cec-utils` (for the `cec` screen back end) and `wlopm` (for the `output` one). If `wlopm` isn't available on your release, it warns and carries on: the agent doesn't need it unless you choose `output` with the `wlopm` tool.
2. Creates a `wallcal-agent` system user and group with no login. It is added to the `gpio`, `i2c`, `dialout` and `video` groups where they exist: `gpio` is for the button and the presence sensor's OUT pin, `dialout` is for the presence sensor's serial port, `i2c` is for the light sensor's `/dev/i2c-1`, and `video` gives access to `/dev/cec*` for the `cec` back end.
3. Installs the agent into a venv at `/opt/wallcal-agent/venv`. The venv can see the system's Python packages, because `python3-lgpio` only comes from apt. An older venv made without that is switched over.
4. Copies `config.example.yaml` to `/etc/wallcal-agent/config.yaml`, only if there is no config yet. The file is `0640`, owned by `root:wallcal-agent`, because it holds the MQTT password.
5. Installs `wallcal-agent.service`, enables it, and restarts it.

For a camera as a presence input, run it with `--vision`: `sudo ./wall-display/pi-agent/install.sh --vision`. It then also adds the `[vision]` extra (numpy, OpenCV and onnxruntime, which are large) to the venv, creates a `wallcal-vision` system user (in `video`), adds `wallcal-agent` to the `wallcal-vision` group, makes the folder `/var/lib/wallcal-agent/models` for a person-detection model (none is included: see [Getting a model](#getting-a-model)), and installs, enables and restarts `wallcal-vision.service`. Without `--vision` none of that is touched. See [Camera](#camera).

To move to Docker, or to remove the install, run `sudo ./wall-display/pi-agent/install.sh --uninstall`. It keeps your config and state, and [Moving from the systemd install](#moving-from-the-systemd-install) has the rest.

The first run does not start the service, because the example config doesn't point at your broker. Edit the config, then restart it. Running `install.sh` again is safe: it upgrades the agent, keeps your config and restarts the service. To pick up a new version, pull the repo and run it again.

The service has `Restart=always`, so systemd brings it back (after 5 seconds) if it exits. Even when the broker is down it keeps running and reconnects in the background.

## Config

Most of what is below can be changed from the app instead: open the settings page's **Displays** tab, and the display's **Pi agent** panel edits the tuning settings (about 45 of them: the presence timings and fusion, each input's range, weight and roles, the camera's motion detection, mask, person detection, off hours and light, the button's timings, the light sensor's reporting, the offline fallback, and the screen's polling and the diagnostics' interval) and restarts the agent to use them. See [Settings from the app](#settings-from-the-app). The file is for what the agent needs to start and what is wired to it: the display id, the broker, which sensors there are, pins, devices, the presence inputs themselves, and the screen back end. A value changed in the app overrides the file's, and the panel shows where each value comes from.

Under Docker the file is `pi/config/agent.yaml`, mounted at `/config/agent.yaml` (see [Run with Docker](#run-with-docker)), and under systemd it is `/etc/wallcal-agent/config.yaml`. Both have the same format. [`config.example.yaml`](config.example.yaml) is the starting point. A key that isn't listed here is an error, so a typo doesn't go unnoticed.

| Key | Default | |
|---|---|---|
| `display_id` | none, required | Which display this Pi belongs to: the `id` from the app's config (`displays[].id`). Lower case letters, digits and `-`. |
| `mqtt.host` | none, required | The broker. |
| `mqtt.port` | `1883` | |
| `mqtt.username`, `mqtt.password` | none | A password needs a username. |
| `mqtt.tls` | `false` | `true` connects with TLS, using the system's CA store. |
| `mqtt.client_id` | `wallcal-pi-<display_id>` | 1 to 64 letters, digits, `-` and `_`. Two clients with the same id knock each other off the broker. |
| `mqtt.discovery` | `true` | Publish the Home Assistant discovery configs. |
| `mqtt.discovery_prefix` | `homeassistant` | Change it if Home Assistant's MQTT integration uses another prefix. |
| `diagnostics_interval_seconds` | `60` | How often the CPU temperature, uptime, CPU, memory and disk usage, disk speeds and Wi-Fi signal are published. The CPU usage and disk speeds are the average over this time. At least 5. |
| `sensors.button` | `false` | `true` if a push button is wired to this Pi. See [Button](#button). |
| `sensors.presence` | `false` | `true` if an LD2410 or LD2420 mmWave sensor is wired to this Pi. See [Presence](#presence). |
| `sensors.light` | `false` | `true` if a VEML7700 or BH1750 light sensor is wired to this Pi. See [Light sensor](#light-sensor). |
| `button.pin` | `17` | The button's BCM GPIO number (not the pin's place on the header), a whole number from 0 to 27. |
| `button.bounce_ms` | `30` | A change on the input only counts once it has stayed that way this long, so contact bounce isn't read as presses. 0 to 200. |
| `button.double_press_ms` | `400` | The longest gap from letting go of the first press to pressing again that still makes a double press. 100 to 2000. |
| `button.long_press_ms` | `1000` | Held down this long is a long press. 300 to 10000. |
| `presence.source` | `gpio` | How the sensor is read: `gpio` (its OUT pin as a plain input) or `uart` (its serial data frames). |
| `presence.pin` | `27` | The OUT pin's BCM GPIO number, 0 to 27, for the `gpio` source. GPIO27 is physical pin 13. It can't be the button's pin when both sensors are on. |
| `presence.hold_ms` | `500` | A change only counts once it has held this long, so a flicker isn't published. 0 to 10000. |
| `presence.uart.device` | `/dev/serial0` | The serial port, as an absolute path, for the `uart` source. |
| `presence.uart.baud` | `256000` | The sensor's speed, for the `uart` source: one of 9600, 19200, 38400, 57600, 115200, 230400, 256000 (the factory setting) or 460800. |
| `presence.inputs` | none | Several sensors instead of one, as a list of 1 to 8. Replaces `presence.source`, `pin` and `uart`, which can't be used with it. See [Several sensors](#several-sensors). |
| `presence.inputs[].id` | none | A name for the sensor (1 to 32 letters, digits, `-` and `_`), used in the log, in `pi/presence/<id>` and in the Home Assistant entity. Required, and different for each input. `detail`, `distance` and `people` are taken by other topics, so they can't be used. |
| `presence.inputs[].type` | none | `gpio` (the OUT pin), `ld2410_uart` (the LD2410's serial data frames), `ld2420_uart` (the LD2420's, see [LD2420](#ld2420)) or `mqtt` (another sensor's MQTT topic, see [MQTT input](#mqtt-input)). Required. |
| `presence.inputs[].hold_ms` | `presence.hold_ms` | This input's own hold, 0 to 10000. |
| `presence.inputs[].pin` | `27` | For a `gpio` input: the OUT pin's BCM GPIO number, 0 to 27. Two inputs can't share a pin, and it can't be the button's. |
| `presence.inputs[].device` | `/dev/serial0` | For an `ld2410_uart` or `ld2420_uart` input: the serial port, as an absolute path. Two inputs can't share a port, whatever their types. |
| `presence.inputs[].baud` | `256000` (`auto` for `ld2420_uart`) | For an `ld2410_uart` input: the sensor's speed, as for `presence.uart.baud`. For an `ld2420_uart` input: `auto` (try 115200, 256000, 57600, 230400, 460800 and 9600 until the sensor answers) or one of the speeds above. |
| `presence.inputs[].min_m`, `max_m` | `0`, `11.2` | For an `ld2420_uart` input: only someone between these two distances, in metres, counts. 0 to 11.2, and `min_m` must be less than `max_m`. |
| `presence.inputs[].thresholds.arrive`, `.stay` | the maker's factory values | For an `ld2420_uart` input: the energy at each of the 16 gates above which someone arrives, and above which they stay, each a list of 16 whole numbers from 0 to 65535. Give both or neither, and each `stay` can't be more than its `arrive`. |
| `presence.inputs[].roles` | by type | What the input does in `confirm` mode: a list of 1 to 4 different names from `trigger`, `confirm`, `hold` and `veto`. Left out, a `gpio`, `ld2410_uart`, `ld2420_uart` or `mqtt` input is `trigger` and `hold`. |
| `presence.inputs[].weight` | by type | For `score` mode: how much the input's yes counts. 0 to 10. `1.0` for the radars, `0.8` for `gpio`, `0.6` for `mqtt`. |
| `presence.inputs[].decay_s` | `5` | For `score` mode: how long the input's yes takes to fade out once it stops. Seconds, 0 to 600. `0` is no fade. |
| `presence.inputs[].topic` | none | For an `mqtt` input: the topic to read, such as `zigbee2mqtt/hall_motion`. Required. One topic, with no `+` or `#`, not starting with `$`, at most 256 characters, and not one of the agent's own (see [MQTT input](#mqtt-input)). |
| `presence.inputs[].json_path` | none | For an `mqtt` input: the one field to read from a JSON object payload, as keys joined by dots (`occupancy`, or `state.occupied`; at most 8 keys). Left out, the whole payload is the value. |
| `presence.inputs[].on`, `.off` | `[true, "ON"]`, `[false, "OFF"]` | For an `mqtt` input: the values that mean someone is there, and that nobody is. Each is a list of 1 to 16 text values (at most 64 characters), `true` or `false`, or numbers. No value can be in both lists. |
| `presence.inputs[].stale_after_s` | none | For an `mqtt` input: if no message that says yes or no arrives for this many seconds, the input counts as failed until one does. 1 to 86400. Left out, never. |
| `presence.inputs[].trust_within_m` | none | For an `ld2420_uart` input in `confirm` mode: someone nearer than this, in metres, needs no confirming. More than 0, at most 11.2. |
| `presence.distance_report_m` | `0.1` | With an `ld2420_uart` input: how far, in metres, the nearest distance has to move from the last one published before `pi/presence/distance` is sent again. More than 0. See [Distance and detail](#distance-and-detail). |
| `presence.fusion.mode` | `any` | How several inputs are combined: `any`, `confirm` or `score`. Only goes with `presence.inputs`, and as everything under `fusion` it is checked whatever the mode. With one input every mode just passes its answer on. |
| `presence.fusion.hold_ms` | `0` | One more hold on the combined answer, after each input's own. 0 to 10000. |
| `presence.fusion.confirm_window_s` | `5` | For `confirm`: how far apart, either way, a trigger and a confirmation may be. Seconds, 0 to 60. |
| `presence.fusion.unconfirmable` | `trust_trigger` | For `confirm`: what to do when nothing that can confirm is able to see. `trust_trigger` lets a trigger on its own count, `wait` keeps presence off until something can confirm. |
| `presence.fusion.veto_after_s` | off | For `confirm`: how long an input with the `veto` role must have seen nobody before it ends presence. Seconds, 1 to 3600, and more than `confirm_window_s`. Needs an input with the `veto` role, and an input with that role needs this. |
| `presence.fusion.on_score` | `1.0` | For `score`: presence goes on when the total reaches this. More than 0, at most 100. |
| `presence.fusion.off_score` | `0.4` | For `score`: presence goes off when the total falls below this. 0 or more, and less than `on_score`. |
| `light.chip` | `veml7700` | Which sensor: `veml7700` or `bh1750`. |
| `light.bus` | `1` | The I²C bus, so `/dev/i2c-<bus>`, a whole number from 0 to 31. Bus 1 is the one on the header's pins 3 and 5. |
| `light.address` | the chip's own | The chip's I²C address. The VEML7700 only has `0x10`. The BH1750 is `0x23`, or `0x5c` with its ADDR pin wired high. Written as in the datasheet, `0x23`. |
| `light.sample_ms` | `1000` | How often the sensor is read. Most readings are not published. 200 to 60000. |
| `light.change_percent` | `10` | A reading is published when it differs from the last one published by at least this share of it. 1 to 100. |
| `light.change_lux` | `0.5` | ...and by at least this many lux, so flicker in a dark room isn't a change. A number, 0 to 1000. |
| `light.report_seconds` | `30` | A reading is published at least this often even when nothing has changed. 5 to 3600. |
| `fallback.enabled` | `true` | Whether the agent looks after the screen on its own while the app is away. Without `sensors.presence` it follows the schedule's screen-off times alone. See [Offline fallback](#offline-fallback). |
| `fallback.timeout_minutes` | `5` | How long the app must be offline, or the broker unreachable, before the agent takes over. 1 to 1440. |
| `fallback.off_after_minutes` | `10` | With nobody there this long while the agent is in charge, it turns the screen off. 1 to 1440. |
| `screen.backend` | `black` | How the panel is turned on and off: `black`, `cec` or `output`. See [Screen power](#screen-power). |
| `screen.cec.device` | `0` | The `cec` back end: the CEC logical address to switch, 0 to 15. 0 is the TV. |
| `screen.cec.take_input` | `true` | The `cec` back end: after turning the monitor on, also make the Pi the active source with CEC Active Source, so a monitor that had switched to one of its own apps or a cast comes back to the wall. `false` to only switch the power. |
| `screen.output.tool` | `wlopm` | The `output` back end: `wlopm` or `wlr-randr`. |
| `screen.output.name` | `HDMI-A-1` | The `output` back end: the output's name, one word such as `HDMI-A-1` or `DP-1`. |
| `screen.output.wayland_display` | `/run/user/1000/wayland-0` | The `output` back end: the kiosk's Wayland socket, as an absolute path. |
| `screen.command_timeout_seconds` | `10` | How long `cec-client`, `wlopm` or `wlr-randr` may take before it is given up on. 1 to 60. |
| `screen.poll_seconds` | `60` | How often the real panel state is read, and published if it changed. `0` never checks; otherwise at least 5. |

The settings for a back end you haven't chosen are still checked, and so are the `button`, `presence`, `light` and `fallback` settings while their sensors or the fallback are off, so a mistake in them shows up now and not on the day you switch.

A config that is wrong makes the agent print what is wrong, naming the key (such as `mqtt.port: must be 1 to 65535`), and exit with status 2. systemd then restarts it every 5 seconds until the file is fixed. In the Docker image the agent instead stays up and unhealthy, logs the problem once and reads the file again every 30 seconds (`WALLCAL_CONFIG_WAIT`, below). The password is never logged.

### Environment variables

Some settings can come from the environment instead of the file, so a container can start with an id, a broker and its login and no file at all. They win over the file. A variable that is unset or empty is ignored, so `WALLCAL_MQTT_USERNAME=` in a `.env` file means "use the file's value".

| Variable | Sets | Notes |
| --- | --- | --- |
| `WALLCAL_DISPLAY_ID` | `display_id` | |
| `WALLCAL_MQTT_HOST` | `mqtt.host` | |
| `WALLCAL_MQTT_PORT` | `mqtt.port` | A whole number, 1 to 65535. |
| `WALLCAL_MQTT_USERNAME` | `mqtt.username` | |
| `WALLCAL_MQTT_PASSWORD` | `mqtt.password` | Always text, so `1234` needs no quotes. Needs a username. |
| `WALLCAL_MQTT_TLS` | `mqtt.tls` | `true` or `false` (also `1`/`0`, `yes`/`no`, `on`/`off`). |
| `WALLCAL_SENSORS` | `sensors` | Any of `button`, `presence` and `light`, separated by commas, or `none`. It replaces the file's whole `sensors` section. |
| `WALLCAL_SCREEN_BACKEND` | `screen.backend` | `black`, `cec` or `output`. |

The settings go through the same checks as the file, and an error names the variable (`mqtt.port: must be 1 to 65535 (set by WALLCAL_MQTT_PORT)`). When there is no file, the variables alone are enough. At start-up the agent logs which keys came from the environment, `Settings from the environment: display_id, mqtt.host`, and never their values. These variables change how the agent runs:

| Variable | What it does |
| --- | --- |
| `WALLCAL_CONFIG` | The config file, instead of `/etc/wallcal-agent/config.yaml`. `--config` wins. |
| `WALLCAL_CONFIG_WAIT` | `1`, `true` or `yes`: a config that is wrong is reported once, and read again every 30 seconds until it is good, instead of the agent exiting with status 2. For a container, where an exit would only mean a restart loop. A stop signal ends the wait. |
| `WALLCAL_RECORD_PRESENCE` | The file for `--record-presence`. The option wins. |
| `WALLCAL_HEARTBEAT_FILE` | Where the heartbeat is written, instead of `/run/wallcal-agent/heartbeat`. |
| `WALLCAL_WIRELESS_PATH` | The table of wireless interfaces the Wi-Fi signal is read from, instead of `/proc/net/wireless`. The Compose file points it at the host's. |
| `WALLCAL_WIFI_WATCHDOG_PATH` | The Wi-Fi watchdog's state file (its steps and the Wi-Fi network's name), instead of `/run/wallcal-wifi-watchdog/status`. The Compose file mounts the host's folder and points this at the file in it. |
| `WALLCAL_POWER_METER_PATH` | The power meter's result, instead of `/run/wallcal-power-meter/status`. The Compose file mounts the host's folder and points this at the file in it. |
| `WALLCAL_COMPOSE_PROFILES` | The Compose profiles, as a comma-separated list. Compose sets it from `COMPOSE_PROFILES` in `.env`. With `server` in it, and no `mqtt.host` from `WALLCAL_MQTT_HOST` or the file, the agent uses the broker `mosquitto`. See [A Pi that is its own server](#a-pi-that-is-its-own-server). |

### Health

The agent writes a small heartbeat file every 10 seconds. `wallcal-agent health` reads it, prints one line and exits 0 if the agent is well or 1 if not: a heartbeat more than 30 seconds old, no heartbeat at all, or a config that is waiting to be fixed (the line says what is wrong with it). It is made for a Docker healthcheck, but works anywhere (`--heartbeat PATH` and `--max-age SECONDS` change what it looks at). A broker that can't be reached does not make the agent unhealthy, since it keeps retrying and the fallback keeps the screen going; the line says `MQTT not connected`.

`wallcal-agent devices` prints the device nodes the config makes the agent open (`/dev/gpiochip*`, the serial ports, `/dev/i2c-<bus>`, `/dev/cec*`), one per line, and exits 2 if the config is wrong. A container's entrypoint uses it to give the agent only the groups it needs (see [Run with Docker](#run-with-docker)).

## Screen power

The app publishes the screen it wants (`on` or `off`) to `pi/screen/set`, retained, and the agent follows it. Which way it does that is `screen.backend`:

| Back end | What it does | What it needs |
|---|---|---|
| `black` (default) | Nothing to the panel. The display page already goes pure black when the screen is `off`, so the wall looks dark, but the panel stays lit. | Nothing. It always works. |
| `cec` | Runs `cec-client` to send the monitor `on` or `standby` over HDMI CEC, so the panel really switches off. | `cec-utils` (the installer adds it). The `wallcal-agent` user in the `video` group, for `/dev/cec*` (the installer does this). CEC (Anynet+, Bravia Sync, SimpLink and so on) switched on in the monitor's menu, and a monitor that supports it. |
| `output` | Runs `wlopm` (or `wlr-randr`) against the kiosk's compositor to switch its HDMI output off and on, so the panel loses its signal and goes to sleep by itself. | `wlopm` (the installer adds it where it can) or `wlr-randr`, and a kiosk that lets the service user reach the compositor's Wayland socket. |

Notes for each:

- **`cec`**: `cec.device` is the CEC address of the monitor, 0 for a TV. Some panels ignore `standby` or never wake from it, so try it by hand first (below). After each `on` the agent also sends CEC Active Source (`as`), which makes the Pi the monitor's active source, so a monitor that had switched to one of its own apps or a cast comes back to the wall. `cec.take_input: false` turns that off. The same thing is what the `WALL` request does (below).
- **`output`**: the service has no desktop session of its own, so each command is told where to connect with `WAYLAND_DISPLAY` and `XDG_RUNTIME_DIR`, taken from `output.wayland_display`. The kiosk's user keeps `/run/user/<uid>` private, so the kiosk launcher (`kiosk/bin/wallcal-kiosk`) gives the `wallcal-agent` user access to that folder and the socket when it starts the compositor. That is why the unit has `ProtectHome=read-only` and not `yes`, which would hide `/run/user`. The output's name is the one `wlopm` lists. The default `wayland_display` assumes the kiosk user is the first user (uid 1000).
- **`black`**: there is nothing to set up. Use it until you know the other two work on your monitor.

Whichever back end is chosen, the page still goes black when the screen is `off`, so a Pi whose agent is down, or a panel that ignores the command, still looks off.

How it behaves:

- Nothing touches the panel until a request arrives. A clean stop leaves the panel as it is. The request is retained on the broker, so the agent applies the last one when it starts and each time it reconnects.
- The commands run on a worker thread, so a slow `cec-client` never stops the agent talking to the broker. If requests arrive faster than the panel can follow, only the newest is applied.
- After each request the agent reads the panel back and publishes what it says to `pi/screen/state`. If the panel can't be read back but the command worked, it publishes what was asked for. If both fail it publishes nothing, and logs one warning (a repeat of the same failure goes to debug level, so it doesn't fill the journal).
- The agent also publishes the state when it connects, and every `screen.poll_seconds` it reads the panel again and publishes only a change, which catches someone using the monitor's own remote.
- A request that isn't exactly `on`, `off` or `WALL` is logged and ignored. An empty one (a cleared retained message) is ignored quietly.
- `WALL` is the app's Show the wall: it switches the monitor to the Pi's input and changes nothing about the power. Only the `cec` back end can do that (it sends Active Source). The other two log once that they can't, and do nothing. The app sends it without retain, and a retained `WALL` is ignored, because the broker would replay it on every reconnect. While the panel is meant to be off it is skipped, because Active Source wakes some monitors and the next `on` takes the input anyway. It is not a request to turn the screen on: it doesn't count as someone turning it on for the [offline fallback](#offline-fallback), and the hand-back never applies it. A failed Active Source is logged like any other screen failure and leaves the panel's state as it was.

Try a back end by hand on the Pi before choosing it. These commands are for the systemd install, where they run as the `wallcal-agent` user. Under Docker, `docker compose run --rm agent wallcal-agent doctor` checks that the tools and the kiosk's socket are there:

```sh
# cec: ask the monitor, then switch it
echo 'pow 0' | sudo -u wallcal-agent cec-client -s -d 1        # "power status: on" or "standby"
echo 'standby 0' | sudo -u wallcal-agent cec-client -s -d 1
echo 'on 0' | sudo -u wallcal-agent cec-client -s -d 1
echo 'as' | sudo -u wallcal-agent cec-client -s -d 1        # make the Pi the active source (what WALL sends)

# output: list the outputs, then switch one
sudo -u wallcal-agent env WAYLAND_DISPLAY=/run/user/1000/wayland-0 XDG_RUNTIME_DIR=/run/user/1000 wlopm
sudo -u wallcal-agent env WAYLAND_DISPLAY=/run/user/1000/wayland-0 XDG_RUNTIME_DIR=/run/user/1000 wlopm --off HDMI-A-1
sudo -u wallcal-agent env WAYLAND_DISPLAY=/run/user/1000/wayland-0 XDG_RUNTIME_DIR=/run/user/1000 wlopm --on HDMI-A-1
```

Then watch it work by publishing a request:

```sh
mosquitto_pub -h <broker> -t 'wallcal/<display id>/pi/screen/set' -r -q 1 -m off
```

### Home Assistant and the monitor's power

A display in the app can have a `monitor` block, and with `monitor.power: true` the app turns the monitor on and off through Home Assistant. If the agent's back end is `cec` it does the same over HDMI, and the two fight over the monitor. The agent and the app tell each other, so someone notices:

- The agent publishes its back end to `pi/screen/backend` (`black`, `cec` or `output`, retained) on every connect. The app's Displays settings warns when it is `cec` and `monitor.power` is on.
- The app publishes `pi/screen/route` (retained): `homeassistant` when `monitor.power` is on, `agent` otherwise. With the `cec` back end and `homeassistant`, the agent logs one warning each time it changes (a reconnect that replays the same message doesn't repeat it). A payload that is neither is logged and ignored, and clearing the retained message forgets it. The route changes nothing else: the agent keeps following `pi/screen/set`. `doctor` reads the same message and warns too.

Turn one off: set `screen.backend: black` here (the display page still goes black on `off`), or `monitor.power: false` in the app's config.

## Button

A push button on a GPIO pin gives the wall three gestures to play with. The agent publishes each one to `pi/button`, and the app and Home Assistant decide what it does.

Wire the button between the GPIO and a ground (GND) pin. By default that is GPIO17, which is physical pin 11, next to ground on pin 9. The agent switches on the Pi's own pull-up resistor, so the input sits high until the button pulls it low, and no resistor is needed. Then set `sensors.button: true` (and `button.pin` if you used another pin) in the config and restart the agent.

The gestures:

| Gesture | What you do | When it is published |
|---|---|---|
| `single` | Press and let go. | Once `button.double_press_ms` (400 ms) has passed with no second press, because until then it might be the start of a double. |
| `double` | Press, let go, and press again within `button.double_press_ms` of letting go. | As soon as the second press is made. Holding that second press, or letting go of it, adds nothing. |
| `long` | Hold the button for `button.long_press_ms` (1 s). | While it is still held, so the wall answers without waiting for you to let go. Letting go afterwards adds nothing. |

A press that is let go before `long_press_ms` is a short press, however slowly the contacts settled. `button.bounce_ms` (30 ms) is how long the input has to stay put before a change counts, so a button that chatters as it closes still gives one press. A button that is already held down when the agent starts does nothing until it has been let go and pressed again.

What each gesture does is not the agent's business. The app looks the gesture up in its own `button:` config (`next_view`, `toggle_photo`, `ha`, and so on) and acts on it, and Home Assistant always gets the Button `event` entity, so it sees every press whatever the app does with it. See [docs/home-assistant.md](../docs/home-assistant.md).

How it behaves:

- A press is dropped, not saved, if the broker can't be reached when it happens. A "long press" arriving minutes late would do something nobody asked for.
- Each gesture is logged at `info` level, such as `Button: double press`.
- If the GPIO can't be opened (the pin is in use, the service user has no access to the GPIO, or this isn't a Pi), the agent logs one warning, `Could not open the button on GPIO17: ...; carrying on without it`, and runs on without the button. It doesn't exit, which would only have systemd restart it every 5 seconds. The Home Assistant entity is still announced, because that follows the config.

Watch the presses with the Mosquitto tools while you try it:

```sh
mosquitto_sub -h <broker> -t 'wallcal/<display id>/pi/button' -v
```

## Presence

An LD2410 mmWave radar sensor tells the wall whether anyone is in front of it, even if they are sitting still. The agent publishes `ON` or `OFF` to `pi/presence`, retained, and the app's auto presence policy turns the screen on when someone arrives and off after a while with nobody there. Home Assistant gets a Presence entity too. Set `sensors.presence: true` in the config and restart the agent.

There are two ways to read the sensor, set by `presence.source`.

**`gpio` (the default)** reads the sensor's OUT pin as a plain input. The sensor drives it high while it sees someone, and the Pi's pull-down holds it low otherwise, so a loose wire reads "nobody". Wire:

| LD2410 | Pi |
|---|---|
| VCC | 5 V (pin 2 or 4) |
| GND | GND (pin 6) |
| OUT | GPIO27 (pin 13), or the pin in `presence.pin` |

**`uart`** reads the sensor's data frames, which come about ten times a second and say whether it sees someone moving or still, and how far away. Use it if you want to go beyond yes and no later; the pin is simpler. Wire:

| LD2410 | Pi |
|---|---|
| VCC | 5 V |
| GND | GND |
| TX | GPIO15 (RXD, pin 10) |
| RX | GPIO14 (TXD, pin 8) |

The Pi's serial port is off by default and the serial console is on, so run `sudo raspi-config`, then Interface Options, Serial Port: answer **No** to "login shell over serial" and **Yes** to "serial port hardware", and reboot. `presence.uart.device` is `/dev/serial0` (the Pi's own UART, whichever one that is on your model); a USB serial adapter is `/dev/ttyUSB0`. The sensor ships at 256000 baud, which is the default for `presence.uart.baud`. The service user is in the `dialout` group, which is what lets it open the port. The sensor's engineering reports are accepted but only the "someone is there" part is used, and the agent never sends the sensor commands, so its settings (distance gates, sensitivity) stay as they are. Change those with the maker's app. To see the energy at each gate while you walk about, which is what you tune those settings by, run `hw-probe mmwave --uart` (see [tools/hw-probe](../tools/hw-probe/README.md)).

How it behaves:

- A change only counts once it has held for `presence.hold_ms` (500 ms), counted from when it first happened. A flicker shorter than that is dropped. The first reading counts too, once it has held, so the agent publishes the state at start-up and not only a change.
- Presence is a state, not an event, so nothing is dropped while the broker is away: the agent remembers the latest state and publishes it, retained, when the connection comes back, and again on every connect. The retained message is how the app learns the current state when it starts.
- A clean stop leaves the retained value alone. If the Pi vanishes, the app and Home Assistant see the agent go `offline`, and the Presence entity goes unavailable with it.
- Each change is logged at `info` level, such as `Presence: someone is there` or `Presence: nobody`.
- If the GPIO or the serial port can't be opened (the pin is in use, the service user has no access, the port is missing or turned off), the agent logs one warning, such as `Could not open the presence sensor on GPIO27: ...; carrying on without it`, and runs on without it.
- With `uart`, a port that fails later (a cable pulled, a USB adapter reset) is a warning once, and the agent closes it and tries again every few seconds. If the port is open but no frame arrives for 10 seconds, it warns once (`No frames from the LD2410 ...`, which means the wiring or the baud rate is wrong) and logs when frames return. The last state stands meanwhile.

Watch it with the Mosquitto tools while you walk up to the wall:

```sh
mosquitto_sub -h <broker> -t 'wallcal/<display id>/pi/presence' -v
```

### LD2420

The LD2420 is a smaller, cheaper 24 GHz radar. Over its serial port the agent reads the energy at each of its 16 distance gates and decides for itself whether someone is there, so you can draw a zone (only count someone between 0.3 m and 3.5 m, say) and set the levels in the config instead of with the maker's app. It is an `ld2420_uart` input under `presence.inputs`; there is no old-style `source` for it.

```yaml
presence:
  inputs:
    - id: radar
      type: ld2420_uart
      device: /dev/serial0
      baud: auto
      min_m: 0.3
      max_m: 3.5
      thresholds:              # optional; leave it out for the maker's factory values
        arrive: [60000, 30000, 400, 250, 250, 250, 250, 250, 250, 250, 250, 250, 250, 250, 250, 250]
        stay:   [40000, 20000, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200]
```

Wire it. **The LD2420 is a 3.3 V part, unlike the LD2410. Powering it from 5 V can destroy it**, so check your module's datasheet first:

| LD2420 | Pi |
|---|---|
| 3V3 | 3.3 V (pin 1 or 17) |
| GND | GND (pin 6) |
| OT2 (UART TX) | GPIO15 (RXD, pin 10) |
| RX | GPIO14 (TXD, pin 8) |
| OT1 | not used (optionally a spare GPIO, as a `gpio` input, to compare the two) |

OT2 doubles as the serial TX pin. The RX wire is needed, because the agent has to send the sensor a few commands. Switch the serial port on as for the LD2410 above. The service user is already in `dialout`.

How it works:

- **Energy mode.** When the port is opened the agent sends four commands and nothing else: enable configuration, read the firmware version, set the output mode to energy mode, and end configuration. In energy mode the sensor streams whether it sees someone, how far away, and the energy at each gate. The agent never writes the sensor's own thresholds (that command is not in the code), and it does not put the output mode back when it stops. If the sensor doesn't acknowledge energy mode the agent logs one warning (`... did not accept energy mode ...`) and carries on with what it hears.
- **Speed.** `baud: auto` (the default) tries 115200, 256000, 57600, 230400, 460800 and 9600 in that order, and stays at the first that the sensor answers at. A number uses that speed only. The sensor is heard when it acknowledges a command or sends a frame or a known text line. The agent logs the result, such as `LD2420 on /dev/serial0 at 115200 baud, firmware v1.5.4` (or `firmware unknown`), and if none answers, a warning that names the speeds tried, and it tries again every few seconds. All of this happens on the sensor's own thread, so a slow or missing sensor never holds up the rest of the agent.
- **Zones.** The 16 gates are 0.7 m deep each, so gate 0 covers 0 to 0.7 m and gate 15 covers 10.5 to 11.2 m. A gate counts if any part of it overlaps `min_m` to `max_m`. Gates outside the zone are ignored, so a corridor behind a stud wall doesn't wake the screen. The sensor's own distance is only used when it is inside the zone.
- **Arrive and stay.** Someone arrives when any counted gate is above its `arrive` level, and stays while any counted gate is above its (lower) `stay` level. The gap is what keeps a person sitting still from flickering out. Without `thresholds` the agent uses the maker's factory values (the ones ESPHome lists): `arrive` is 60000, 30000, 400 and then 250 for the rest of the gates, `stay` is 40000, 20000 and then 200. Those are a starting point, not tuned to your room.
- **Calibrating.** The right levels depend on the room, so measure them with the room empty. Stop the agent (the command needs its serial port), then run the command in a new container, which has the agent's device access and reads `/config/agent.yaml`:

  ```sh
  docker compose stop agent
  docker compose run --rm agent wallcal-agent calibrate ld2420 --input radar
  ```

  Under systemd, run it as the service user, which is in `dialout`:

  ```sh
  sudo systemctl stop wallcal-agent
  sudo -u wallcal-agent /opt/wallcal-agent/venv/bin/wallcal-agent calibrate ld2420 --input radar
  ```

  It finds the sensor and puts it in energy mode as the agent does, waits for the first frame, then asks you to **leave the room** (it waits `--wait` seconds first) and records `--seconds` of the empty room, with a progress line every ten seconds. It then prints a table with one row per gate: its distance, whether it is inside your zone, the median, 95th percentile and peak energy it saw, the `arrive`/`stay` levels in use now (yours, or the factory ones) and the suggested ones. Under the table are notes: how often the sensor's own presence flag was on (someone may have been in view; run it again), zone gates whose empty-room peak is above the `stay` level in use today (an empty room can hold presence there), and gates that were as loud as the sensor can report (65535), which can never make anyone arrive, so narrow `min_m` and `max_m` to leave them out. Each `stay` is the gate's peak times the margin, rounded up to two significant figures, each `arrive` is 1.5 times that, and both are capped at 65535. It ends with a `thresholds:` block. Paste it under the input, in place of any `thresholds:` there, and start the agent again (`docker compose start agent`, or `sudo systemctl start wallcal-agent`). After editing `pi/config/agent.yaml`, `docker compose restart agent` does the same.

  | Option | Default | |
  |---|---|---|
  | `--input ID` | the only `ld2420_uart` input | Which input to calibrate. Needed when there are several. |
  | `--config PATH` | `/config/agent.yaml` in the image, else `/etc/wallcal-agent/config.yaml` | The config to read. It is never changed. |
  | `--seconds N` | `60` | How long to record the empty room. |
  | `--wait N` | `10` | Seconds to leave the room before recording starts. |
  | `--margin X` | `1.25` | How far above the empty-room peak `stay` goes, as a factor of at least 1. |
  | `--log-level LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING` or `ERROR`. |

  It exits with 0 when it suggested thresholds, 1 when the sensor couldn't be read (the port won't open, no frames, or a firmware that sends text instead of energy frames, which can't be calibrated), 2 for a bad option or config, and 130 after Ctrl-C. It never writes anything to the sensor. `hw-probe ld2420` (see [tools/hw-probe](../tools/hw-probe/README.md)) is the deeper probe, for the frame layouts and for walking and sitting-still steps, and uses the same threshold maths.
- **Text-mode fallback.** Some firmware refuses energy mode and sends plain `ON`, `OFF` and `Range 123` lines instead. The agent reads those too, with one warning per connection: there are no gate energies, so `thresholds` aren't used and the zone applies to the distance only. Presence still works.
- **Health.** If no frame or known line arrives for 10 seconds the agent warns once (`No frames from the LD2420 ...`, which means the wiring or the speed is wrong) and the input is left out of the answer, as for any broken input, until frames come back (logged). A port that fails later is closed and opened again every few seconds with the full set-up. A dead sensor never counts as "nobody".
- **One sensor per port.** Two inputs can't use the same `device`, whatever their types, and the config check refuses it. To run an LD2410 and an LD2420 on UART together, give the second a USB serial adapter (`/dev/ttyUSB0`), or on a Pi 4 or 5 another UART with a `dtoverlay` such as `uart2`.

The distance is carried along with the presence evidence inside the agent. `trust_within_m` uses it (see [Several sensors](#several-sensors)), and it is published as `pi/presence/distance` (see [Distance and detail](#distance-and-detail)).

### Several sensors

With two sensors you can cover more of the room, or mix a radar on the serial port with one on a pin. List them under `presence.inputs` instead of `presence.source`, `pin` and `uart`:

```yaml
presence:
  inputs:
    - id: radar
      type: ld2410_uart
      device: /dev/serial0
    - id: doorway
      type: gpio
      pin: 22
      hold_ms: 1000
  fusion:
    mode: any
```

By default (`mode: any`) someone is there if **any** input says so, and nobody is there only when every input that is working says nobody. Each input has its own hold (`hold_ms` on the input, or the top-level `presence.hold_ms` if it has none), so a slow sensor doesn't slow a fast one. An input that couldn't be opened, or that has no reading yet, takes no part, and if none of them knows anything the last answer stands, so a broken sensor never turns the screen off. You use one form or the other: the old `source`, `pin` and `uart` settings are just one input, and with a single input the answer is exactly that input's, whatever the mode. At start the agent logs `Watching presence input radar on /dev/serial0 (UART)` for each input that opened and, with more than one, `Presence: any of 2 inputs`, `Presence: confirm with 2 inputs` or `Presence: score of 2 inputs`. An input that can't be opened is a warning (`Could not open presence input doorway on GPIO22: ...; carrying on without it`) and the others carry on. With debug logging on, each input's own changes are logged too.

`presence.fusion.mode` picks how the inputs are combined. Whatever it is, the combined answer goes through one more hold, `presence.fusion.hold_ms` (0 by default, so none).

**`any`** is the one above. It is the most sensitive and the easiest to predict: good for two radars, or a radar and a door sensor.

**`confirm`**: arriving needs two inputs to agree, and staying needs only one. It is for a radar that sometimes sees things that aren't there (a fan, a curtain, the cat) once there is a second kind of sensor to ask. Each input has **roles**, set with `roles: [...]` on the input:

- `trigger`: its yes can start an arrival.
- `confirm`: its yes agrees with a trigger.
- `hold`: while it says someone is there, presence stays on.
- `veto`: it can end presence early (below). It is never a default.

A `gpio`, `ld2410_uart`, `ld2420_uart` or `mqtt` input is `trigger` and `hold` unless you say otherwise. A `camera` input is `trigger`, `confirm` and `hold`, but its movement alone can only trigger: a person it has seen is what confirms (see [Camera](#camera)). Give the input that should confirm `roles: [confirm, hold]`, or `[trigger, confirm, hold]` for one that can do all three. With several inputs, `confirm` needs one input with each of `trigger`, `confirm` and `hold` among them, and the config check says which is missing.

The rules:

1. **Arriving.** Presence goes on when a trigger says someone is there and a confirm input agrees within `confirm_window_s` (5 seconds) of it, whichever came first. One input with both roles confirms itself.
2. **Trusted alone.** An `ld2420_uart` input with `trust_within_m` set (say `1.2`) needs no confirming when it puts someone nearer than that. Someone standing at the wall is real.
3. **Nothing can confirm.** If every confirm input has failed, is blind (a dark camera) or has no reading, `fusion.unconfirmable` decides. `trust_trigger` (the default) lets a trigger count on its own, so a dark room still wakes the screen; `wait` keeps presence off until something can confirm.
4. **Staying.** While presence is on, it stays on as long as any working `hold` input says someone is there.
5. **Leaving.** Presence goes off once every working `hold` input that knows has said nobody, each for its own `hold_ms`.
6. **Veto (off unless you ask for it).** Set `fusion.veto_after_s` and give an input the `veto` role (normally the camera), and when that input is working and able to see, and has seen nobody for that long, presence goes off even though a radar still sees something. That is for a radar that picks up the next room. It is off by default because someone just out of the camera's view would be turned off. Someone trusted by `trust_within_m` still counts. The two settings go together: the config check refuses either without the other, and `veto_after_s` must be more than `confirm_window_s`.

A trigger that nothing confirms is counted as a possible ghost against its input, and a veto counts too.

**`score`**: each working input adds its `weight` times its confidence while it says someone is there. Its yes then fades out over `decay_s` seconds after it stops, instead of cutting off. Presence goes on when the total reaches `fusion.on_score` and off when it falls below `fusion.off_score`, which is lower so that it doesn't flap. It is for weighing sensors of different quality against each other. The default weights are 1.0 for the radars and 0.8 for `gpio`, 0.6 for `mqtt` and 1.0 for the camera, and a yes from motion alone counts half (a camera that has seen a person counts in full). The confidence is 1 for a pin, for an `mqtt` input and for an LD2410 on UART, and for an LD2420 it runs from 0.5 to 1 with how far its strongest gate is past its level. So with `on_score: 1.0` an LD2410 on UART is enough on its own, a `gpio` input at 0.8 is not until something else agrees, and neither is an LD2420 with a weak reading.

What gets logged. With several inputs, each change says why: `Presence: someone is there (radar at 2.1 m, confirmed by door)`, or `Presence: nobody (radar and door clear)`. With one input it is as before, `Presence: someone is there` and `Presence: nobody`. A possible ghost is logged at debug level, such as `Presence input radar: possible ghost (nothing confirmed it), 3 so far`. When every input has failed there is one warning, `Presence: every input has failed; keeping the last state`, and then `Presence: inputs are working again` when one returns. Nothing turns the screen off because the sensors broke.

Some set-ups that are possible today:

| Set-up | Mode | What to set |
|---|---|---|
| One LD2410 or LD2420 | (pass-through) | Nothing: a single input passes its answer on. |
| An LD2410 on a pin and an LD2420 on UART | `any` | Two radars covering different areas, or the same area while you compare them. |
| A radar and a door sensor on a pin | `any` | Someone is there if either says so. |
| Two radars that tend to ghost, one close to the wall | `confirm` | Give one `roles: [confirm, hold]` and the other the defaults, and `trust_within_m` on the LD2420 so that a person right at the wall wakes the screen at once. The first confirms the second, and a fan that only one sees doesn't. |
| A radar and a Zigbee PIR via `mqtt` | `any` | Someone is there if either says so. See [MQTT input](#mqtt-input). |
| Sensors of different quality | `score` | Set each `weight`, and keep `on_score` above any one weak input. |

A radar plus a camera with person detection is the best fit for `confirm`: the radar's yes is checked by a person the camera has actually seen. Without a model the camera only has movement, which can trigger but not confirm. See [Camera](#camera).

#### MQTT input

An `mqtt` input reads another sensor's topic on the broker the agent is already connected to: a Zigbee PIR through zigbee2mqtt, an ESPHome radar, a door contact. It needs no wiring on the Pi. Say which topic, and how to read a yes or a no from it:

```yaml
presence:
  inputs:
    - id: radar
      type: ld2420_uart
    - id: hall_pir
      type: mqtt
      topic: zigbee2mqtt/hall_motion
      json_path: occupancy     # optional: one field of a JSON object payload
      on: [true, "ON"]         # optional; these are the defaults
      off: [false, "OFF"]      # optional; these are the defaults
      stale_after_s: 600       # optional: nothing heard for this long means it has failed
  fusion:
    mode: any
```

(YAML reads a bare `on:` or `off:` as `true` or `false`. The config check puts them back for an `mqtt` input, so the example works as written.)

**How a payload is read.** The agent subscribes to the topic, QoS 1, on every connect. A retained message counts like any other: it is the sensor's last state. Each message is read as one value, and that value is compared with `on` and `off`:

- Without `json_path`, the payload is the value. Text that is a JSON string, `true`/`false` or a number is read as that (so `true` is a yes in `[true, "ON"]`, `1` is the number 1, and `"ON"` in quotes is the text ON). Anything else is read as its text, so a bare `ON` is the text ON.
- With `json_path`, the payload must be a JSON object, and the value is the field the path leads to (`a.b` is the field `b` inside `a`). It must be text, `true` or `false`, or a number. zigbee2mqtt's `{"occupancy": true, "battery": 97}` is read with `json_path: occupancy`.
- Matching is exact about kinds. `true` and `1` are different, `1` and `1.0` are the same, and text is case-sensitive, so `on` does not match `ON`. A value in neither list is not a guess: it is ignored. Surrounding whitespace is dropped, and a payload must be UTF-8 and at most 16384 bytes.

Only a message that says yes or no counts as hearing from the sensor. An empty payload (a retained topic that was cleared) is ignored, and so is one that can't be read: the first is a warning in the log, such as `Presence input hall_pir: ignoring a message on zigbee2mqtt/hall_motion: no field occupancy`, and the ones after it are at debug level until a good message arrives. A battery report is therefore not a sign that the sensor still sees you.

**When it goes quiet.** Many PIRs only publish when something changes, so by default an input is never stale: a quiet room is not a failed sensor. Set `stale_after_s` to treat silence as failure. When that long has passed with nothing that says yes or no, the input fails and is left out like any broken input (`any` and `score` go by the others, and if every input has failed the last answer stands). The log says `Presence input hall_pir: nothing heard on zigbee2mqtt/hall_motion for 600 s; leaving it out until it reports again`, once, and `Presence input hall_pir: heard from again` when it reports. Its first reading after that has to hold for the input's `hold_ms` like a first reading, so an old yes never comes back for a moment.

**When the broker is lost.** The agent can't hear the sensor then, so an `mqtt` input fails at once, whether or not it has a `stale_after_s`. Otherwise a sensor whose last message was `ON` would keep the screen on through the offline fallback. After the broker is back the input stays failed until a good message arrives, and a retained one arrives straight away.

**Topics that are refused.** To keep the agent from hearing itself, the config check refuses: wildcards (`+`, `#`), a topic starting with `$`, an empty or over-long topic, anything under this Pi's own `wallcal/<display_id>/pi` topics, the app's availability topic that the agent watches, Home Assistant's `<discovery_prefix>/status`, and this Pi's Home Assistant discovery topics. Other displays' topics are allowed. Two `mqtt` inputs can read the same topic only with different `json_path`s. The check applies even when `sensors.presence` is off, like every setting.

The input's own state is in `pi/presence/<id>` and in the detail, like any input's.

### Camera

A USB webcam can be a presence input of type `camera`. It always watches for **movement**, which costs little. With a person-detection model it can also tell a person from a curtain, count the people it sees, and keep presence on for someone who is sitting still. Movement alone is a trigger and a hold, never a confirmation. A person seen is a confirmation too, so with a radar in `confirm` mode the camera's person check is what checks the radar's yes. See [Person detection](#person-detection) below.

Install with `sudo ./install.sh --vision` (see [Install without Docker (systemd)](#install-without-docker-systemd); with Docker, use the `camera` profile: [The camera in Docker](#the-camera-in-docker)), then add the input and restart the agent. Only one camera input is allowed. Every key but `id` and `type` is optional, and these are the defaults:

```yaml
presence:
  inputs:
    - id: camera
      type: camera
      device: /dev/video0      # or a stable /dev/v4l/by-id/... path
      dark_luma: 25            # 0-255; below this mean brightness the camera is blind
      dark_lux: 3              # with sensors.light on: below this many lux it is blind too
      screen_settle_s: 15      # 0-60; seconds its movement is left out after the screen goes on or off
      pause_when_ignored: true # off while quiet hours or a screen-off window ignore it (see The camera and privacy)
      motion:
        fps: 5                 # frames looked at a second while something moves
        idle_fps: 2            # ...and after 10 seconds of stillness (at most fps)
        learn_rate: 0.05       # how fast the background learns the scene
        min_area: 0.005        # the share of the picture that must change...
        min_frames: 2          # ...for this many frames in a row
        light_jump: 0.2        # a jump in brightness bigger than this share is a light, not a person
        mask:                  # areas to ignore, in fractions of the picture (0,0 is the top left)
          - [[0.70, 0.00], [1.00, 0.00], [1.00, 0.45], [0.70, 0.45]]
      person:
        enabled: true          # false: movement only. Without a model file it falls back to that anyway
        model: /var/lib/wallcal-agent/models/person.onnx   # the ONNX file (see "Getting a model"). In Docker: /models/person.onnx
        model_format: yolov8   # or yolox; yolov8 is also right for YOLO11
        size: 320              # the model's input size in pixels, a multiple of 32, 128 to 640
        runtime: onnxruntime   # or opencv (OpenCV's own, slower)
        min_confidence: 0.45   # 0.05-0.99; a box scoring less than this is not a person
        active_interval_s: 2   # 0.5-60; while something moves and no person has been seen yet, look this often
        still_interval_s: 15   # 1-600 (at least active_interval_s); how often to check on someone who is still
        max_per_minute: 30     # 1-600; the most runs in any 60 seconds, whatever else asks
```

The mask is a list of polygons (up to 16, of 3 to 64 points) for things that move or flicker on their own: a window with trees outside, a TV, a fish tank. It is empty by default; the one above is only a sample. The easiest way to draw one is in the app: the Pi agent panel on the Displays tab takes a picture from the camera and lets you click round each area (see [The camera and privacy](#the-camera-and-privacy) for what happens to the picture). Or run `hw-probe camera --snapshot FILE --mask "0.7,0 1,0 1,0.45 0.7,0.45"` (see [tools/hw-probe](../tools/hw-probe/README.md)), which saves a frame with the mask drawn on it, and move the corners until the right things are covered. The mask works for person detection too: only the part of the picture outside the polygons is shown to the model, and a person whose centre is inside one is not counted.

The `person` keys are all checked, even with `enabled: false`, and an unknown key is an error. The agent doesn't look for the model file: the vision service, which is the one that reads it, says if it is missing.

#### Person detection

Person detection runs a small neural network (a "YOLO" model, in ONNX format) on a frame and counts the people in it, with `onnxruntime` on the CPU. It gives the camera three things movement can't: a curtain or a fan doesn't count as a person, someone sitting very still is still seen, and the agent knows how many people are in view.

It is costly, so a **gate** decides when to run it, once for each frame the motion detector has looked at:

| Situation | When the detector runs |
|---|---|
| Movement starts | At once, on that frame. |
| Movement continues and no person has been seen since it started | Every `active_interval_s`. |
| Movement continues and a person has already been seen | Every `still_interval_s`. |
| Presence is on and nothing moves | Every `still_interval_s`, to check that someone is still there. This is what keeps presence on for a person who is reading. |
| Presence is off (or not known yet) and nothing moves | Never. An empty, still room costs nothing beyond movement detection. |
| The camera is blind, switched off or closed | Never. |
| Always | At most `max_per_minute` runs in any 60 seconds. |

"Presence" there is the combined answer of all the inputs, which the agent passes to the vision service for this. With a radar as well, the radar's yes is what makes the camera look at a still person.

When it runs, the frame is cropped to the area outside the mask, shrunk to `size` and run through the model. Only the person class counts. A box is kept when its score reaches `min_confidence`, overlapping boxes are merged, and a box whose centre is in a masked area is dropped.

**What it says.**

- **A person seen** counts as someone being there, with the model's confidence, and it is a confirmation: in `confirm` mode a radar's arrival is confirmed by it and held by it. It also restarts the quiet timer, as movement does.
- **Movement alone** (no person seen) still counts as someone being there at a modest confidence, but only as a trigger, as before. A curtain alone doesn't wake the screen unless something else agrees (or nothing can confirm and `unconfirmable` is `trust_trigger`).
- **A no** needs no person and no movement for twice `still_interval_s` (30 seconds with the defaults), while the camera is lit and working. With person detection off, or not working, it is 30 seconds without movement, as before.
- **Blind is unknown, never nobody.** The camera is blind when the picture is darker than `dark_luma`, or, with `sensors.light` on, when the room's latest reading is under `dark_lux`, and for a while after the lights come on, which fools any motion detector. A blind camera, one that is failing, and one just started that hasn't yet seen long enough of stillness all say nothing: the other inputs decide, and a dark room never turns the screen off by itself.
- **The screen's own light is not movement.** Switching the panel on or off changes the light in the room, which the movement detector can take for someone arriving, and the screen would go off and come straight back on. So the agent leaves the camera's movement out for `screen_settle_s` (15 seconds) each time it switches the panel. Make it longer if the screen still comes back on by itself, or shorter if it is slow to notice you, and 0 turns it off. Someone who walks in during that time is noticed at the end of it, if they are still moving. A person the detector sees still counts at once.
- **Switched off is unknown too.** When the camera is off (by its switch, its `off_hours` or because it is ignored, see [The camera and privacy](#the-camera-and-privacy)) it says nothing and the others decide, and in `confirm` mode that is `unconfirmable` as for a blind one.
- It has failed (the same "unknown") if the vision service isn't running, drops off, or sends nothing for 10 seconds. The agent warns once in its log, such as `Camera input camera: the vision service has not connected; is wallcal-vision running? (install.sh --vision)`.
- **If person detection can't work**, the camera carries on with movement alone and the agent warns once, such as `Camera input camera: person detection is not working: no model at /var/lib/wallcal-agent/models/person.onnx; see 'Getting a model' in the pi-agent README; using motion only`. It says once at info when it works again. The model is loaded again each time the vision service reconnects, so after fixing the file, restart the service (`docker compose restart vision`, or `sudo systemctl restart wallcal-vision`).

The detail's entry for the input has `motion`, the share of the picture that is changing (three decimal places, or `null` when it has no reading), `people`, the number of people the last run counted (or `null` when it has no current count: person detection is off or failing, or the last run is too old), and `off`, which is `true` while the camera is switched off or in its `off_hours`.

**What it costs.** A run takes roughly 50 to 150 ms on a Pi 5 and 200 to 500 ms on a Pi 4 at `size: 320` (estimates, not measurements on your room; `hw-probe camera --model FILE` times it on your Pi, also while the kiosk draws). With the gate, the average in a lived-in room is a few runs a minute, and an empty room costs nothing. Chromium is already drawing the display on the same chip, so **a Pi 5 is recommended** if you want person detection. A Pi 4 can run movement only, or person detection with a longer `still_interval_s`, a lower `max_per_minute` and `size: 256`. The service is niced and capped at 60% of one core, so it can never slow the browser down much, but a slow Pi will get slow answers.

#### Getting a model

No model comes with the agent and nothing downloads one: you choose one, get it as an ONNX file with a person class, and put it where the service reads it. Two families are known to work.

- **YOLOv8n or YOLO11n** (Ultralytics) are the most accurate for their size. Export one once, on any machine with Ultralytics installed (not the Pi), at the size you want:

  ```sh
  pip install ultralytics
  yolo export model=yolov8n.pt format=onnx imgsz=320
  ```

  That gives `yolov8n.onnx`. Use `model_format: yolov8` (the default) and `size: 320` (or whatever `imgsz` you used). **Licence:** Ultralytics' code and weights are AGPL-3.0, or a commercial licence from Ultralytics. The agent never imports `ultralytics`: the export happens once, on a machine of your choosing, and the agent only reads the resulting ONNX file with `onnxruntime`. Whether that use suits you under the AGPL is your call, not something this project can decide for you.
- **YOLOX-Nano** (Apache-2.0) is a permissively licensed alternative. Use `model_format: yolox`. The official `yolox_nano.onnx` release is 416 x 416, so set `size: 416`. If you export it yourself, don't pass `--decode_in_inference`: the agent expects the raw output and decodes it itself.

In Docker, put the file in `pi/models/` as `person.onnx` (readable by everyone: `chmod 0644`), which the containers see as `/models/person.onnx`, then `docker compose restart vision`. Under systemd, install the file so that the `wallcal-vision` user can read it. It is not the agent's user, and the service can't read your home folder:

```sh
sudo install -D -m 0644 person.onnx /var/lib/wallcal-agent/models/person.onnx
sudo systemctl restart wallcal-vision
```

(`install.sh --vision` makes that folder.) If your file is elsewhere, set `person.model` to its path, which the service must be able to read. A smaller `size` is faster and less accurate: `size: 256` is the usual choice for a Pi 4. The model's input must be `[1, 3, size, size]`, so export it at the size you set.

If the model is missing or doesn't fit, `docker compose logs vision` (or `journalctl -u wallcal-vision`) and the agent's log say so, and the camera uses movement alone. The usual messages say which:

- `no model at PATH; see 'Getting a model' in the pi-agent README`: nothing at `person.model`, or the file isn't readable by `wallcal-vision`.
- A shape message, such as a yolov8 model exported at 640 having an output of `[1, 84, 8400]` where `size: 320` needs 2100 boxes: say what was found and what was expected. Set `size` to the size the model was exported at, or export it again at the size you want. For `yolox`, check that `model_format` is right and that it wasn't exported with `--decode_in_inference`.
- The runtime isn't installed: `onnxruntime` comes with `install.sh --vision`; for `runtime: opencv` the OpenCV in the venv is used.

**The two services.** The picture is looked at by a separate service, `wallcal-vision`, so it can be sandboxed. It runs as its own user, with no network at all (`PrivateNetwork`, `IPAddressDeny=any`), a read-only filesystem, access to video devices and nothing else in `/dev`, a lower priority (`Nice=10`) and limits of 60% of one core (`CPUQuota`) and 450 MB (`MemoryMax`, more than it needs for movement alone, because of onnxruntime and the model). The agent listens on a Unix socket, `/run/wallcal-agent/vision.sock`, which is given the `wallcal-vision` group and mode `0660` so that only that service can connect. The service connects, is sent the camera's settings (so it never reads the config file, which has the MQTT password), whether the camera may be on and the combined presence (for the gate), and then reports a few numbers once a second, or at once when something changes: whether the camera works, whether it is blind, whether it sees movement, the picture's brightness and, with person detection, how many people it counted, the best score and how tall the largest was. If the agent restarts the service reconnects within a couple of seconds.

A change to the config takes effect when the agent restarts. What the camera does and doesn't do with the picture, and how to turn it off, is in [The camera and privacy](#the-camera-and-privacy).

```sh
docker compose logs -f vision
docker compose run --rm vision wallcal-vision doctor
# without Docker:
journalctl -u wallcal-vision -f
systemctl status wallcal-vision
```

The log says which camera mode it got (such as `YUYV 320x240`) and why it can't open one (no device, in use by another program, no frames).

### The camera and privacy

This is what the camera does with what it sees, and how to stop it.

**What it does with frames.**

- A frame stays in memory in the `wallcal-vision` process, is shrunk (and, for person detection, cropped to the area outside your mask), run through the movement detector and, when the gate says so, the person-detection model, reduced to a few numbers (whether the camera works, whether it is blind, the share of the picture that is moving, whether that counts as movement, the mean brightness and, with person detection, how many people, the best score and how tall the largest was) and forgotten.
- Nothing is written to disk, published, sent over the network or logged. The log says which camera mode it got and why it failed, never what it saw. The one exception is the snapshot below, and only when you press its button.
- The service has no network at all (`PrivateNetwork=yes`, `IPAddressDeny=any`, and only `AF_UNIX` sockets allowed), so there is nothing for a frame to be sent over even if the process were taken over. It runs as its own user, `wallcal-vision`, with a read-only filesystem and access to video devices and nothing else in `/dev`.
- It never reads the agent's config, which holds the MQTT password: the agent sends it the settings over the socket.
- The agent never touches frames. It only receives the numbers, and the one small JPEG of a snapshot you asked for, which it passes on without keeping.
- The one thing that ever writes a frame is `hw-probe camera --snapshot FILE`, and only when you run it and give it a file (see [tools/hw-probe](../tools/hw-probe/README.md)). It is for placing the mask, and is not part of the services.
- **The snapshot for the mask.** The app's settings page (Displays, the Pi agent panel) can ask for one picture to draw the mask on, when someone with the remote PIN presses **Take a picture to draw on**. The app sends `pi/camera/snapshot/get`, the agent asks the vision service over its socket, and the service makes the next frame into one small JPEG (at most 480 pixels wide), which goes back over the socket to the agent and out once on `pi/camera/snapshot`, not retained, to the settings page that asked. The agent, the broker and the app keep it nowhere: the page holds it in memory until it is closed. It is refused while the camera is switched off, in its `off_hours` or ignored (the camera stays closed), and the vision service still has no network: the picture leaves through the agent, as the numbers do. Nothing else ever asks for one, and the log only says that one was asked for.
- Person detection runs the model on the frame inside the same process, on the Pi. Only counts leave it: the number of people, never a picture, a position or who they are. The model file is read from disk, and nothing is sent to anyone to run it.

**The switch.** The agent publishes a Home Assistant switch, **Camera**, when `sensors.presence` is on and a camera input is configured. It works through two topics:

- `pi/camera/set` takes `ON` or `OFF` (not retained). A retained message is ignored, because a stale request must not turn the camera on or off after a restart, and so is an empty one. Anything else is ignored with a warning.
- `pi/camera/state` is `ON` or `OFF`, retained: the switch itself, as the agent last saw it.

Turning it off closes the camera device, so its activity light goes out, and the vision service opens nothing until it is turned on again. The choice is saved in `/var/lib/wallcal-agent/state.json`, so it survives a restart of the agent or the Pi. With no file, or a file that can't be read, the camera is on, and the agent warns once about a bad file. If the file can't be written the switch still works until the next restart, and the agent warns. `pi/camera/state` shows the switch, not what `off_hours` does, so the Home Assistant switch doesn't flip by itself at night.

**Off hours.** To keep the camera off at set times, such as when you are in bed, give the input `off_hours`:

```yaml
    - id: camera
      type: camera
      off_hours: {from: "23:00", to: "06:30"}
```

The times are the Pi's local time, `HH:MM` on a 24-hour clock. The camera is off from `from` (inclusive) up to `to` (exclusive), and the window may cross midnight, as this one does. `from` and `to` are both needed and can't be equal. Quote them: YAML reads an unquoted `23:00` as a number, and the agent refuses it with a message saying so. While `off_hours` apply the camera is off exactly as if the switch were off, and the log says so (`off for its off_hours (23:00-06:30)`). The switch and `off_hours` are separate: the camera is on only when the switch is ON and the time is outside `off_hours`.

**Off when ignored.** In the app's quiet hours, and in a schedule's screen-off window that presence may not wake, nobody walking past can change the screen, so the agent closes the camera for that time as if the switch were off. The app says until when on `pi/camera/ignored` (retained), and the agent opens the camera again 2 minutes before that by its own clock, so it has watched the room by the time it counts, and an app that has gone away can't leave it closed. The log says `off while quiet hours or a screen-off window ignore it`. The camera stays on in these cases:

- `pause_when_ignored: false` on the input, or **Off when ignored** turned off in the app's Pi agent panel. Do that if a Home Assistant automation uses the Pi's presence at night.
- The camera estimates the room's light (`light`) and auto brightness is on, because the app uses the light all night.
- Auto presence is off in the app, because Home Assistant may be using the presence instead.
- The night view is up only because the room is dark. Presence still turns the screen on and off then.

**What off means for presence.** A camera that is switched off, in its `off_hours` or closed because it is ignored, counts as "don't know", never "nobody". It is left out like a blind one, so the other inputs decide on their own, and in `confirm` mode a camera that can't confirm is `unconfirmable` (see `presence.fusion.unconfirmable`). A radar alone therefore keeps working at night. The detail shows the camera's entry with `off: true`, and its `reason` says `switched off`.

### Distance and detail

Besides `pi/presence`, the agent publishes up to three more topics, which are not retained, so a late subscriber never reads an old value as current.

- `pi/presence/distance` is the distance in metres to the nearest person, with two decimal places (`2.10`), or empty when nobody is in a zone. It is only published when an input is `ld2420_uart`, and takes the smallest distance among those inputs that are working and have one. It is sent when it goes between empty and a number, or moves by at least `presence.distance_report_m` (0.1 by default) from the last one sent, and at most once a second. Set it higher to send less often, lower to follow a person more closely.
- `pi/presence/people` is the number of people the camera sees, as a whole number (`2`). It is only published when there is a `camera` input with person detection on, and only once the camera has counted: never empty, and nothing while it has no count (no model, a blind or switched-off camera, a count that has gone stale). It is sent when the count changes, and again after every connect, at most once a second.
- `pi/presence/detail` is JSON that says why the answer is what it is: the fused `state`, the `mode`, a `reason` (the same sentence the log uses, or `no reading yet`), `failed` (every input has failed, so the last state stands) and `inputs`, one entry for each input with `present`, `healthy`, `blind` and `ghosts`, `distance_m` for an LD2420, and `motion`, `people` and `off` for a camera. It is published whenever one of those changes except a distance, at most once a second, and at least every 30 seconds. It is there whenever `sensors.presence` is on, even with one input.

With more than one input there is also `pi/presence/<id>` for each one, retained, with `ON`, `OFF` or empty. That is the input's own answer. It is empty when the input has no reading yet, has failed or is blind, and Home Assistant shows it as unknown. 

Nothing is published while the broker is away. After a reconnect the agent sends the current values again, within the one-second limit.

### Record and replay

How the readings are combined (each input's hold, roles, `weight`, `decay_s`, `trust_within_m`, `stale_after_s`, and the whole `presence.fusion` block) is easiest to tune from a real evening and not from guessing. The agent can write down what every presence input reported and every change of the answer, and `wallcal-agent replay` plays that through another config on a laptop and says when the answer would have changed.

**Record.** In Docker, set `WALLCAL_RECORD_PRESENCE=/recordings/evening.jsonl` in `pi/.env` and run `docker compose up -d`. The file appears in `pi/recordings/`, which has to be writable by uid 10001 (`sudo chown 10001:10001 recordings`; see [`pi/recordings/README.md`](../pi/recordings/README.md)). Take the line out and run `docker compose up -d` again when you have enough.

Without Docker, add `--record-presence FILE` to the agent. To try it once, stop the service and run the agent yourself as the service user, with the file in a folder it can write to (`/var/lib/wallcal-agent` is the service's `StateDirectory`; the service can write nowhere else, because of `ProtectSystem=strict`):

```sh
sudo systemctl stop wallcal-agent
sudo -u wallcal-agent /opt/wallcal-agent/venv/bin/wallcal-agent --config /etc/wallcal-agent/config.yaml \
  --record-presence /var/lib/wallcal-agent/presence.jsonl
```

To record while the service runs, give it the flag in a drop-in. `sudo systemctl edit wallcal-agent` opens an override file, in which the first `ExecStart=` empties the unit's own, so the second one is the whole command:

```ini
[Service]
ExecStart=
ExecStart=/opt/wallcal-agent/venv/bin/wallcal-agent --config /etc/wallcal-agent/config.yaml --record-presence /var/lib/wallcal-agent/presence.jsonl
```

Restart the service, and delete the drop-in (`sudo systemctl revert wallcal-agent`) when you have enough. The agent logs `Recording presence to ...` when it starts. A path it can't write is an error (exit code 2) before anything else starts. Recording is on top of the agent and never in its way: if a write fails (the disk is full), the agent logs one warning (`Presence recording stopped: ...`) and carries on without recording.

**What is in the file.** One JSON object per line, with numbers and short texts only and never an image, even for the camera. A `start` line says what the inputs and the fusion were set to; then each input's reading as the fusion took it (present or not, confidence, whether the input was healthy, and the distance, the people count and the motion where it has them), the moments the agent forgot an `mqtt` input because the broker was lost, each change of the fused answer with its reason, and a `stop` line when the agent stopped cleanly. All times are the agent's own clock, and the `start` line says what time that was on the wall. An LD2420 reports about ten times a second, so expect a few megabytes an hour from it, which makes an evening or two fine for the card and a month not. An input that reports less (a door sensor, a PIR through MQTT) adds almost nothing.

The file is only added to: every start of the agent adds a new segment to the end, so one file can hold several nights (and a restart or a reboot in the middle of one). Each segment is replayed on its own. A last line cut short by a power failure is skipped, and the report says so.

On a Pi without the agent set up, `hw-probe presence --record FILE` (see [tools/hw-probe](../tools/hw-probe/README.md)) makes the same file for the sensors you can name on its command line. The camera isn't one of them, because it needs the vision service, so record the camera with the agent's `--record-presence`.

**Replay.** On the Pi, in Docker, play it through another config kept in `pi/config/`:

```sh
docker compose run --rm agent wallcal-agent replay /recordings/evening.jsonl --config /config/other.yaml
```

Or copy the file to a computer with Python 3.11 or later, install the agent there (`pip install ./pi-agent`, or in a virtual environment, as for development below), and run:

```sh
wallcal-agent replay presence.jsonl --config other.yaml
```

| Option | Default | |
|---|---|---|
| `FILE` | | The recording. |
| `--config PATH` | none | The config to play it through: its inputs' settings and its `presence.fusion`. Without it, each segment is played with the settings recorded in it, which should give back exactly what the Pi did (a check that replay works). |
| `--rename OLD=NEW` | | Use the recorded input `OLD` as the config's input `NEW`. Repeat it for several. For when the ids differ, as with a recording from `hw-probe presence`, whose ids are `gpio`, `ld2410` and `ld2420`. |
| `--tolerance SECONDS` | `2` | How close in time a recorded and a replayed change must be to count as the same one. |
| `--segment N` | all | Only play this segment, counting from 1. |

For each segment it prints when it was recorded and for how long, which inputs it holds and how many readings each made, which of the settings differ from the ones it was recorded with, and a table of the changes of the answer in time order: each change that happened, each one the other config would have made, with what happened when they agree, how many seconds apart and the reason. Under it come the number of changes each way, how many were the same within the tolerance, how long someone was there in each, and the possible ghosts (something that said someone was there with nothing to confirm it) the replay saw for each input. It mentions inputs in the recording that the config doesn't have (left out) and inputs in the config that were never heard. It exits with 0 when it ran, and 2 when the file or the config or an option can't be used.

**What replay can't do.** It re-runs the part after the sensors: each input's hold, roles, `weight`, `decay_s`, `trust_within_m` and `stale_after_s`, and the whole `presence.fusion` block. It can't change what a sensor itself reported, because that was decided before anything was written down: the LD2420's zone and thresholds, the camera's motion and person settings, and the camera's own gate, which only looks for people while the fused answer says someone is there, so it followed what the original settings said. To try those, record again with them changed.

## Light sensor

A VEML7700 or a BH1750 ambient light sensor tells the wall how bright the room is. The agent publishes the reading in lux to `pi/illuminance`, and the app's auto brightness policy can dim the display with it. Home Assistant gets an Illuminance entity too. Both chips are small breakout boards on the Pi's I²C pins, and the agent reads them with the `smbus2` library. Set `sensors.light: true` in the config (and `light.chip: bh1750` if that is the one you have) and restart the agent.

Wire either chip:

| Sensor | Pi |
|---|---|
| VIN (or VCC) | 3.3 V (pin 1) |
| GND | GND (pin 6) |
| SDA | GPIO2 (pin 3) |
| SCL | GPIO3 (pin 5) |

I²C is off by default on Raspberry Pi OS, so run `sudo raspi-config`, then Interface Options, I2C, and answer **Yes**. The installer does not do that for you, because it changes the Pi's boot settings. Afterwards `/dev/i2c-1` should exist. To check the wiring, `sudo apt install i2c-tools` and run `i2cdetect -y 1`: a VEML7700 shows as `10` and a BH1750 as `23` (or `5c` with its ADDR pin high; set `light.address` to match). The service user is in the `i2c` group, which is what lets it open the bus.

How it behaves:

- The sensor is read every `light.sample_ms` (1 s), but most readings are the same room again, so a reading is published only when it has changed meaningfully, or `light.report_seconds` (30 s) after the last one published, so a subscriber is never more than that out of date. A change is meaningful when it is at least `light.change_percent` (10%) of the last published value and at least `light.change_lux` (0.5 lx), so a bright room has to move a good deal and flicker in a dark one doesn't count. The payload is the lux as text with at most two decimal places, such as `0`, `12.5` or `430`.
- A reading is a measurement, not a state, so it is not retained: a stale one replayed to a subscriber that connects later would be worse than none. Nothing is saved while the broker is away. Every connect starts afresh, so the new connection hears the light at the next sample.
- The VEML7700 has two ranges and the agent moves between them as the light changes: a fine one for rooms (up to about 1100 lx) and a coarse one for daylight (up to about 35 klx, with the chip's non-linearity corrected). It is never a reading from the wrong range: after a move the agent waits for a fresh one. The BH1750 reads up to about 27 klx in its 0.5 lx mode.
- If the bus can't be opened or the chip doesn't answer (I²C is off, the wiring is loose, the service user has no access), the agent logs one warning, such as `Could not read the light sensor: /dev/i2c-1 is not there; is I2C switched on in raspi-config?; will keep trying`, and carries on without it. It keeps trying every sample, opening the bus and setting the chip up again each time, so a sensor that is plugged in later is found. A repeat of the same failure goes to debug level, and `The light sensor is reading again` is logged once when it recovers. The Home Assistant entity is still announced, because that follows the config, and goes unavailable if nothing is published for three report intervals.

Watch it with the Mosquitto tools while you cover the sensor with your hand:

```sh
mosquitto_sub -h <broker> -t 'wallcal/<display id>/pi/illuminance' -v
```

### Light from the camera

A Pi with a camera input and no light sensor can estimate the room's light from the camera, while the camera carries on watching for motion and people. Give the camera input `light: true`:

```yaml
sensors:
  presence: true
  light: false          # the light comes from one place: the sensor or the camera
presence:
  inputs:
    - id: camera
      type: camera
      light: true
```

The estimate goes to `pi/illuminance` in lux, exactly as a sensor's reading would, so the Illuminance entity in Home Assistant and the app's auto brightness work without any change. `light.change_percent`, `light.change_lux` and `light.report_seconds` decide which estimates are published, as for a sensor.

How it works: the vision service sends the mean brightness of the whole picture (the motion `mask` doesn't apply, because a masked window is still light in the room), and the exposure time and gain the camera used for it. The brightness alone would say little, because the camera's auto exposure brings every picture back towards mid-grey. What changes with the room's light is how long the camera has to expose for, and how much it has to amplify. So the agent divides the light in the picture by the exposure (and the gain), and turns that into lux with a constant that suits a typical webcam ([`camera_light.py`](src/wallcal_agent/camera_light.py)). Only these numbers leave the vision service, as before: never a frame.

It is an estimate, not a measurement. It follows the room up and down well enough for auto brightness and automations, but to read close to real lux, tune it:

- **`scale`** (default 1) multiplies the estimate. Hold a lux meter (a phone app is close enough) by the wall, note what it says and what Home Assistant shows, and set `scale` to the meter's reading divided by the camera's.
- **`gain_unity`** (default none) is the raw V4L2 gain at which the camera doesn't amplify. Most webcams turn the gain up only once the exposure is at its longest, in a dim room. Without `gain_unity` the gain is ignored, so a dim room reads brighter than it is. `v4l2-ctl -d /dev/video0 --list-ctrls` shows the camera's `gain` with its `min` and `default`; the `default` is usually a good value.

```yaml
      light:
        scale: 1.3
        gain_unity: 32
```

Things to know:

- **It needs the camera on.** While the camera is switched off (the Camera switch, its `off_hours`, or being ignored with auto brightness off), the service is down, or the camera is broken, nothing is published, and Home Assistant shows the entity as unavailable after three report intervals, as for an unplugged sensor. A camera in `off_hours` at night therefore gives no light at night, which the auto brightness's night action needs: leave `off_hours` out if you want it.
- **A dark room still gives a reading.** A camera too dark to see anyone (blind) still says how dark it is, which is what the light is for.
- **The camera has to say what exposure it used.** Most UVC webcams report the exposure they chose under auto exposure. One that doesn't gives no estimate, and the agent warns once: `the camera doesn't say what exposure it uses, so it can't estimate the room's light`.
- **Point it into the room.** The screen lights the room at night, and the camera sees that, like a sensor would.
- **One source.** The camera's estimate is not used to decide whether the camera itself is blind (`dark_lux` needs a real sensor), and `light` on a camera with `sensors.light` on is a config error.

## Settings from the app

Changes are made on the settings page's Displays tab, in the display's **Pi agent** panel, which appears once the agent has published its settings over MQTT.

About 45 tuning settings can be changed from the app's settings page as well as in `agent.yaml`: the presence timings and fusion, each input's ranges, weights and roles, the camera's motion, person detection, light and mask, the button's timings, the light sensor's reporting, the offline fallback, the screen's polling and the diagnostics' interval. The pins, devices, model paths, MQTT and kiosk settings stay in the file only: a wrong one there could leave the wall unable to hear the app to undo it.

The app's changes are kept as overrides in the state file (`/var/lib/wallcal-agent/state.json`), never written into `agent.yaml`. The agent starts from its defaults, then the file, then the overrides, then the `WALLCAL_*` environment variables. Every change is checked the same way the file is, and refused with a reason if it doesn't fit. A change the agent can't apply on the spot makes it exit with code 75 after it answers; Docker (`restart: unless-stopped`) and systemd (`Restart=always`) start it again, with the change, in a few seconds.

If saved overrides no longer fit the file (an input was renamed, say), the agent warns and starts with the file alone. To see or drop them by hand:

```sh
docker compose exec agent wallcal-agent settings show
docker compose exec agent wallcal-agent settings reset   # then: docker compose restart agent
```

Without Docker, run `sudo wallcal-agent settings show|reset` and `sudo systemctl restart wallcal-agent`. An agent started without its config file (it waits for one) can't be changed from the app, and says so.

**From Home Assistant.** Three of the settings are Home Assistant entities too, under the Pi's device, for calibrating at the wall: **Camera light** (a switch: the camera's light estimate on or off, keeping its scale), **Camera light scale** (a number box, 0.001 to 1000, which also turns the light on) and **Offline fallback** (a switch: `fallback.enabled`). The first two need a camera input. Each has its own command topic (`pi/settings/camera_light/set`, `pi/settings/camera_light_scale/set` and `pi/settings/fallback/set`, not retained) and is handled exactly like a change from the settings page: checked, saved as an override, and the agent restarts for a few seconds to use it. The answer goes on `pi/settings/result` with a `request_id` that starts `ha-`, and a refusal is logged. Their state is read from `pi/settings/state`, so they always show what the agent runs. They are only there when the agent's settings can be changed (it was started with its config file).

## Offline fallback

The app's presence policy turns the screen on and off, but it runs on the home server. If the server is down, the wall would stay as it was, lit all night. So the agent has a small rule of its own for that case: it goes by the presence sensor (`sensors.presence`), and by the screen-off times of the schedule the display runs (see [The screen timetable](#the-screen-timetable)). Without a presence sensor it follows the screen-off times alone. With `fallback.enabled: false` the agent never does this.

The agent hears whether the app is up from the app's `availability` topic, which the app publishes retained, with a last will, so it goes `offline` if the app dies. The app counts as **down** unless the agent is connected to the broker and the last thing it heard there was `online`. So an `offline` message, a broker that can't be reached, and nothing heard yet all count the same. A message that is neither `online` nor `offline` is logged and counts as down too.

The rules:

1. Once the app has been down for `fallback.timeout_minutes` (5) without a break, the agent takes over. If the app comes back sooner, nothing happens and the wait starts again next time. A Pi that boots while the server is down counts from the moment the agent starts, so it takes over after the same wait.
2. While the agent is in charge, someone arriving turns the panel on. It acts when presence goes from nobody to someone. If someone is already there when it takes over, the screen is left as the app left it.
3. While the agent is in charge, nobody there for `fallback.off_after_minutes` (10) turns the panel off, once. The wait counts from when presence went to nobody, or from when the agent took over, whichever is later, so a Pi that has been empty all along turns the screen off 10 minutes after it takes over, not 15. Someone arriving cancels the wait, and if they leave again a new one starts.
4. If someone turns the screen on by hand while nobody is there (a live `pi/screen/set` of `on`, such as one sent with `mosquitto_pub`), the wait starts again from then, so it still goes off later.
5. The moment the app is up again, the agent hands back and does nothing more. It applies the newest `pi/screen/set` it has heard, ignored or not, so the panel goes back to what the app wants. That matters when it was the Pi that lost the broker and the app never went away: an app that has just started publishes the screen state again anyway.

The app's retained `pi/screen/set` is ignored while the agent is in charge. It is only the app's last word from before it went away, and the broker replays it on every reconnect, so obeying it would undo what the fallback just did. It is applied at the hand-back instead. A live request is still applied. When the agent is not in charge the screen works as in [Screen power](#screen-power), retained request included.

### The screen timetable

The app publishes the screen-off windows of the schedule the display runs on `pi/screen/schedule`, retained: the next 8 days of them, as UTC times, in JSON `{ "windows": [{ "start", "end", "wake_on_presence" }], "generated_at" }`, on every connect, whenever the schedule changes and every day at 03:00. The agent keeps the newest in memory and in its state file (`/var/lib/wallcal-agent/state.json`, the `state` volume in Docker), so a Pi that restarts while the app is away still has it. An empty message clears it, and one that isn't valid is logged and ignored. While the app is up the agent ignores the timetable, because the app sends `pi/screen/set` itself. While the agent is in charge:

- A window beginning turns the panel off, whatever presence says. If the agent takes over in the middle of a window that began after the app went away, it turns the panel off then, as nobody else did.
- Inside a window, presence does nothing and there is no wait for an empty room, unless the window has `wake_on_presence`. Then someone arriving turns the panel on, and nobody for `fallback.off_after_minutes` turns it off again, as outside a window.
- A window ending turns the panel on. With nobody there the wait for an empty room starts then.

The times are the app's, worked out in its time zone, so the agent needs no time zone rules; it only needs its own clock to be right. `wallcal-agent doctor` shows the next screen-off time it has kept. With no presence sensor, as on a wall with none, the timetable is the only thing that turns the monitor off at night while the network is down.

With the `black` back end the agent's switch does nothing to the panel, so the fallback has no visible effect: the page that would have gone black is served by the app, which is down. Use `cec` or `output` to make it count.

How it behaves:

- The agent subscribes to `availability` and `pi/screen/schedule` (QoS 1) on every connect, only when the fallback is in use (enabled). At start it logs `Offline fallback: on (takes over after 5 min without the app; screen off after 10 min with nobody there, and at the screen-off times)`, `Offline fallback: on (takes over after 5 min without the app; follows the screen-off times only, as there is no presence sensor)`, or `Offline fallback: off`.
- Taking over is a warning (`The app has been away for 5 minutes; the agent is looking after the screen until it is back`) and handing back is `info`, as are the panel switches it makes (`Offline fallback: nobody for 10 minutes, turning the panel off`, `Offline fallback: a screen-off time has begun, turning the panel off`).
- The panel is switched through the same worker as a `pi/screen/set`, so a slow `cec-client` still never holds anything up, and `pi/screen/state` is published as usual.

To try it, stop the app and watch the agent's log. With the stack from the repo's compose file:

```sh
docker compose stop calendar-app
docker compose logs -f agent        # or journalctl -u wallcal-agent -f under systemd
```

The app's last will puts `availability` to `offline` at once, and after `fallback.timeout_minutes` the agent logs that it is in charge. Walk away from the wall and wait for the screen to go off, then walk up to it. Start the app again to see it hand back. Setting both times to 1 makes this quick.

## Logs

```sh
docker compose logs -f agent
docker compose ps
```

Docker keeps three files of 10 MB at most for each service. Under systemd:

```sh
journalctl -u wallcal-agent -f
systemctl status wallcal-agent
```

For more detail, add `--log-level debug` to `ExecStart` under systemd (with `sudo systemctl edit --full wallcal-agent`). Under Docker, a `docker-compose.override.yml` in `pi/` with `command: ["wallcal-agent", "--log-level", "debug"]` under the `agent` service does the same. The agent logs the first failed connection to the broker, and then keeps retrying quietly, with a wait that grows up to a minute.

## What it publishes

Everything is under `wallcal/<display id>/`, as text. The contract has the schemas.

| Topic | Retained | Payload |
|---|---|---|
| `pi/availability` | yes | `online` or `offline` (the last will) |
| `pi/cpu_temperature` | no | °C to one decimal place, such as `48.3`. Left out when the temperature can't be read. |
| `pi/uptime` | no | Seconds since the Pi booted, a whole number. |
| `pi/cpu_usage` | no | How busy the processor has been since the last reading, as a whole percentage of all its cores, such as `12`. The whole Pi, not just the agent, in Docker too. With the diagnostics, from the second time on: the first has nothing to count from. |
| `pi/memory_usage` | no | The memory in use, as a whole percentage, such as `46`. The whole Pi, not just the agent, in Docker too. File cache that the kernel would give back doesn't count. With the diagnostics. |
| `pi/disk_usage` | no | The disk in use, as a whole percentage as `df` counts it, such as `31`. In Docker it is the disk that Docker keeps its data on. With the overlay file system on, it is the space in RAM where changes are kept until the next reboot, not the SD card. With the diagnostics. |
| `pi/disk_read`, `pi/disk_write` | no | How fast the Pi has read from and written to its disks since the last reading, in whole kB/s, such as `1250`. The whole Pi and all its disks (SD card, NVMe, USB), in Docker too. Traffic to the RAM of the overlay file system isn't disk traffic, so it isn't in here. With the diagnostics, from the second time on. |
| `pi/power_estimate` | no | Roughly what the Pi draws, in watts to one decimal place, such as `4.2`, averaged over the last minute and without USB devices or the monitor. With the diagnostics. Left out on a Pi without the power meter ([`pi/power-meter`](../pi/power-meter/README.md)), and on any Pi but a Pi 5. |
| `pi/wifi_signal` | no | The Wi-Fi signal in whole dBm, such as `-56` (about -30 is excellent, -67 good, -80 poor). With the diagnostics. Left out on a Pi with no Wi-Fi. In Docker it reads the host's `/proc/1/net/wireless`, which the Compose file mounts. |
| `pi/connected_at` | yes | When the agent last connected to the broker, in UTC to the second, such as `2026-12-12T19:40:05+00:00`. Published on every connect. A Pi whose network drops can't say so at the time; this says afterwards when it came back. |
| `pi/reconnects` | yes | How many times the agent has connected again since it started, from `0`. Published on every connect. |
| `pi/wifi_watchdog_actions` | no | How many recovery steps the Wi-Fi watchdog ([`pi/wifi-watchdog`](../pi/wifi-watchdog/README.md)) has taken since the Pi booted, such as `2`. With the diagnostics. Left out on a Pi without the watchdog. |
| `pi/wifi_ssid` | no | The name of the Wi-Fi network the Pi is on, as it is, such as `Home-5G`. With the diagnostics. The watchdog reads it on the host, as the agent's container can't, so it is left out on a Pi without the watchdog, and while the Pi is on no Wi-Fi network. |
| `pi/wifi_watchdog_last_action` | no | The watchdog's last step since boot: `reconnect`, `restart_networkmanager`, `reload_driver` or `reboot`, and `none` before the first. With the diagnostics. Left out on a Pi without the watchdog. |
| `pi/screen/state` | yes | `on` or `off`: what the panel is doing, as far as the agent can tell. Left out when it can't tell. |
| `pi/screen/backend` | yes | `black`, `cec` or `output`: the configured `screen.backend`. Published on every connect, so the app can warn when `cec` and its own `monitor.power` would both switch the monitor's power. |
| `pi/button` | no | `single`, `double` or `long`: one message for each press of the button, only when `sensors.button` is on. Not retained, so a press is never replayed to someone who connects later. |
| `pi/presence` | yes | `ON` when the mmWave sensor sees someone, `OFF` when it doesn't, only when `sensors.presence` is on. Published on every confirmed change and on every connect, and retained, because it is a state: a subscriber that connects later learns it at once. |
| `pi/presence/detail` | no | JSON with the fused state, mode, reason, `failed` and each input's `present`, `healthy`, `blind`, `ghosts` and, for some inputs, `distance_m` (LD2420), `motion` (camera), `people` (camera) and `off` (camera), only when `sensors.presence` is on. See [Distance and detail](#distance-and-detail). |
| `pi/presence/distance` | no | Metres to the nearest person with two decimal places, such as `2.10`, or empty when nobody is in a zone. Only with an `ld2420_uart` input. |
| `pi/presence/<id>` | yes | `ON`, `OFF` or empty (unknown) for one input, only with more than one input. `<id>` is the input's `id`. |
| `pi/camera/state` | yes | `ON` or `OFF`: the camera switch (the saved choice, not `off_hours`), only when `sensors.presence` is on and there is a camera input. Published on every connect and every request. See [The camera and privacy](#the-camera-and-privacy). |
| `pi/presence/people` | no | The number of people a camera input sees, a whole number such as `2`. Only with a `camera` input that has person detection on, and only once it has counted. Sent when it changes, at most once a second, and again on every connect. See [Distance and detail](#distance-and-detail). |
| `pi/illuminance` | no | The room's light in lux, at most two decimal places such as `12.5`, only when `sensors.light` is on, or a camera input estimates it (its `light`, see [Light from the camera](#light-from-the-camera)). Published when it changes meaningfully and at least every `light.report_seconds`. Not retained: a stale reading is worse than none. |
| `pi/settings/state` | yes | JSON: the settings the app can change, each one's value and where it came from (`default`, `file` or `remote`), the overrides' `revision`, whether the agent can be changed (`editable`) and which sensors and inputs it has. Published on every connect and after every change. See [Settings from the app](#settings-from-the-app). |
| `pi/settings/result` | no | JSON: the answer to a `pi/settings/set` or `pi/agent/restart`, with its `request_id`, `ok`, the new `revision`, `applied` (`unchanged` or `reloading`) and any `errors` by setting. |
| `pi/camera/snapshot` | no | JSON: the answer to a `pi/camera/snapshot/get`, with its `request_id`, the `input`, `ok`, and the picture (`jpeg` as base64, `width`, `height`) or the `error`. Only in answer to a request. See [The camera and privacy](#the-camera-and-privacy). |

It subscribes to `pi/settings/set` and `pi/agent/restart` (QoS 1, not retained), the app's requests to change its settings and to restart it, and to `pi/settings/camera_light/set`, `pi/settings/camera_light_scale/set` and `pi/settings/fallback/set`, Home Assistant's settings entities, and answers each on `pi/settings/result`. A retained one is ignored, and one that names a stale `base_revision` is refused, so two people changing settings at once can't undo each other. See [Settings from the app](#settings-from-the-app).

It subscribes to `pi/kiosk/set` (QoS 1), `console` or `kiosk` (not retained), and writes the request to `/run/wallcal-kiosk-control/request` for the kiosk's control on the host, which switches the Pi's own screen between a command-line login and the kiosk (see "Getting a console" in [`kiosk/README.md`](../kiosk/README.md#getting-a-console)). `WALLCAL_KIOSK_CONTROL_PATH` moves the file; the Compose file points it at the host's folder, mounted in. A retained or empty message is ignored, and a request with nowhere to go (the control isn't installed) is a warning.

It subscribes to `pi/screen/set` (QoS 1), which the app publishes retained, `on` or `off`, or `WALL` (not retained). See [Screen power](#screen-power). It also subscribes to `pi/screen/route` (QoS 1), which the app publishes retained, `agent` or `homeassistant`, and which only ever produces a warning. See [Home Assistant and the monitor's power](#home-assistant-and-the-monitors-power). With a camera input it also subscribes to `pi/camera/set` (QoS 1), `ON` or `OFF` from Home Assistant, not retained, to `pi/camera/ignored` (QoS 1, retained), until when the app ignores the camera, and to `pi/camera/snapshot/get` (QoS 1, not retained), the settings page's request for one picture to draw the mask on. See [The camera and privacy](#the-camera-and-privacy). When the offline fallback is in use it also subscribes to the app's own `availability` (QoS 1), which the app publishes retained, `online` or `offline`, and which the agent only reads, and to `pi/screen/schedule` (QoS 1), the screen-off timetable. See [Offline fallback](#offline-fallback).

The discovery configs go to `<discovery_prefix>/sensor/wallcal_pi_<display id>/<cpu_temperature|uptime|cpu_usage|memory_usage|disk_usage|disk_read|disk_write|power_estimate|wifi_signal|connected_at|reconnects|wifi_ssid|wifi_watchdog_actions|wifi_watchdog_last_action>/config`, `<discovery_prefix>/binary_sensor/wallcal_pi_<display id>/panel_power/config`, `<discovery_prefix>/event/wallcal_pi_<display id>/button/config`, `<discovery_prefix>/binary_sensor/wallcal_pi_<display id>/presence/config` and `<discovery_prefix>/sensor/wallcal_pi_<display id>/illuminance/config`, retained. With presence on, there are also `<discovery_prefix>/sensor/wallcal_pi_<display id>/presence_detail/config`, `.../presence_distance/config` (with an LD2420 input), a People in view sensor (with a camera input that has person detection on) and, with several inputs, `<discovery_prefix>/binary_sensor/wallcal_pi_<display id>/presence_input_<id>/config` for each input. Home Assistant creates `sensor.wall_calendar_pi_cpu_temperature`, `sensor.wall_calendar_pi_uptime`, `sensor.wall_calendar_pi_cpu_usage`, `sensor.wall_calendar_pi_memory_usage`, `sensor.wall_calendar_pi_disk_usage`, `sensor.wall_calendar_pi_disk_read_speed`, `sensor.wall_calendar_pi_disk_write_speed`, `sensor.wall_calendar_pi_estimated_power`, `sensor.wall_calendar_pi_wi_fi_signal`, `sensor.wall_calendar_pi_last_connected`, `sensor.wall_calendar_pi_reconnects`, `sensor.wall_calendar_pi_wi_fi_network`, `sensor.wall_calendar_pi_wi_fi_watchdog_actions`, `sensor.wall_calendar_pi_wi_fi_watchdog_last_action`, `binary_sensor.wall_calendar_pi_panel_power`, `event.wall_calendar_pi_button`, `binary_sensor.wall_calendar_pi_presence` and `sensor.wall_calendar_pi_illuminance`, and for presence `sensor.wall_calendar_pi_presence_detail`, `sensor.wall_calendar_pi_presence_distance` and, for an input with the id `radar`, `binary_sensor.wall_calendar_pi_presence_radar` (the entity ID follows the name "Presence radar", the object ID in the topic follows the id). Detail and the input sensors are diagnostic. Detail is also expired after 90 seconds without a message, because it is sent at least every 30. The distance doesn't expire, because it is only sent when it changes, and the input sensors don't, because they are states that can stay the same for days. Nobody in a zone, and an input with no answer, both show as unknown. Removing an input from the config leaves its sensor in Home Assistant until you delete it there. All of them go unavailable while the agent is offline, and the sensors also if they stop being reported for three intervals (the diagnostics' interval, or `light.report_seconds` for the illuminance; the panel power doesn't expire, because it only changes when someone asks, the button is an event, not a reading, and presence is a retained state that can stay the same for days). The CPU temperature, uptime, CPU, memory and disk usage, disk speeds, estimated power, Wi-Fi signal, last connected, reconnects, Wi-Fi network, the two Wi-Fi watchdog sensors and panel power are diagnostic entities. Last connected and reconnects don't expire, because they are only sent on a connect; the button, presence and illuminance are not, because they are the ones you would put on a dashboard or use in an automation. The button's event types are `single`, `double` and `long`, Presence is an `occupancy` binary sensor (`ON` is detected), and Illuminance is an `illuminance` sensor in `lx`. When `sensors.button`, `sensors.presence` or `sensors.light` is off, the agent publishes an empty retained config to that entity's topic, which removes the entity if it was there from an earlier run. When Home Assistant restarts and announces `online` on `<discovery_prefix>/status`, the agent publishes the configs again. See [docs/home-assistant.md](../docs/home-assistant.md).

Watch it with the Mosquitto tools:

```sh
mosquitto_sub -h <broker> -t 'wallcal/<display id>/pi/#' -v
```

## Development

You need Python 3.11 or newer. Nothing here needs a Pi or a broker.

```sh
cd pi-agent
python3.11 -m venv .venv
.venv/bin/pip install -e '.[dev]'
.venv/bin/ruff check .
.venv/bin/ruff format .
.venv/bin/pytest
shellcheck install.sh
```

The tests use a fake MQTT client and fake hardware, and a fake command runner for the screen back ends, so nothing runs `cec-client` or `wlopm`. Some of them hold the agent to [`contracts/mqtt.json`](../contracts/mqtt.json), the same file the app's tests use: every topic the agent publishes must be in it, from the Pi, with the same retain flag, and every payload must match its schema, and every `pi/screen/set` example is applied while every invalid one is ignored, and the button's gestures and presence's `ON` and `OFF` are the contract's, and the illuminance payloads match the contract's pattern. A new `pi/` topic in the contract fails a test until the agent handles it, or the test names the PR that will. `tests/test_install.py` runs `install.sh` against a scratch folder, so it needs no root.

The button is tested in layers. `button.py` is the gesture classifier: it has no threads and no clock of its own, so `tests/test_button.py` plays presses at exact times (noise, bounce, doubles, a long press, a triple press). The agent tests use a `FakeButton` whose `press()` and `release()` stand in for the GPIO library's callback, an injected clock, and no worker thread: a test presses the button, moves the clock and calls `run_button_work()`, as the screen tests call `run_screen_work()`. A few tests run the real worker thread with the shortest timings the config allows. `hardware/gpio.py` is tested against gpiozero's own `MockFactory`, driving a mock pin low and high, so that part needs no Pi either.

Presence is tested the same way, in layers. `presence.py` is the filter: pure, with no clock of its own, so `tests/test_presence.py` plays readings at exact times (flickers, a late tick, a zero hold). `fusion.py` is pure in the same way, and `tests/test_fusion.py` checks that one input behaves exactly like its filter alone and plays several inputs through scenario tables (a fan, a cat, a still reader, a dark room, a camera unplugged mid-evening, every input failing) for each mode, with their own holds and health. `hardware/ld2410.py` has a pure frame parser, tested in `tests/test_ld2410.py` with byte strings (frames split at every place, garbage, a false header, command replies, a capped buffer), and a reader thread, tested against a fake serial port handed in through a port factory, so no serial device is needed. `hardware/ld2420.py` is built the same way and tested in `tests/test_ld2420.py`: the parser with byte strings, the zone logic as plain tables of energies and the expected answers, and the reader against a scripted fake serial port that answers commands (baud auto-detection, a sensor that ignores commands or refuses energy mode, text-only firmware, silence and recovery, a failing port, and the raw-frame hook `calibrate` listens on). `tests/test_calibrate.py` tests the calibration analysis with plain tables, how an input is chosen, and the whole command against a fake port that keeps streaming frames (a bad port, a silent or text-only sensor, Ctrl-C), and checks that the printed block is accepted by the config parser. The agent tests use a `FakePresence` and `run_presence_work()`, as for the button (with two inputs configured, one `FakePresence` for each, or for an LD2420 a small fake input that hands in evidence directly), and `hardware/gpio.py`'s `GpioPresence` runs on gpiozero's mock pins.

The light sensor is tested the same way. `light.py` is the reporter that decides which readings are published: pure, with no clock of its own, so `tests/test_light.py` plays readings at exact times (changes just under, at and over each threshold, the heartbeat, a reset, a clock that steps back). `hardware/light.py` has the VEML7700's and the BH1750's conversions as pure functions, and the two chips run against a fake I²C bus handed in through a bus factory, so `tests/test_light_hardware.py` checks the registers written, the auto-range up and down, the error messages, and the bus being opened again after a failure with no Pi and no sleeping. The agent tests use a `FakeLight` and `run_light_work()`, as for the others.

To build the agent's image from the checkout, as CI does: `docker build --target agent pi-agent`.

To run the agent against a broker on your machine, without any Pi hardware:

```sh
cp config.example.yaml /tmp/wallcal-agent.yaml   # set mqtt.host to localhost
.venv/bin/wallcal-agent --config /tmp/wallcal-agent.yaml --fake-hardware --log-level debug
```

`--fake-hardware` reports made-up readings (the uptime counts up from when the agent started) and uses a pretend panel that starts on and follows `pi/screen/set`, whatever `screen.backend` says. With `sensors.button` on it uses a button that is never pressed, with `sensors.presence` on a presence sensor that sees nobody, and with `sensors.light` on a light sensor that always reads 150 lux. To try presence without a sensor, publish it yourself: `mosquitto_pub -h localhost -t 'wallcal/<display id>/pi/presence' -r -q 1 -m ON`. To try the light without a sensor, publish a reading yourself: `mosquitto_pub -h localhost -t 'wallcal/<display id>/pi/illuminance' -q 1 -m 12.5`. To try a gesture without wiring anything, publish it yourself: `mosquitto_pub -h localhost -t 'wallcal/<display id>/pi/button' -q 1 -m double`. `--record-presence FILE` writes the presence readings and the answer to a file for `wallcal-agent replay` (see [Record and replay](#record-and-replay)); it works with `--fake-hardware` too, but the readings are the pretend ones. `python -m wallcal_agent` does the same as the `wallcal-agent` command, and `--version` prints the version.

The code is in `src/wallcal_agent/`. The hardware sits behind small interfaces in `hardware/`, with a real Linux implementation and a fake one, so that new sensors can be added the same way. The screen back ends are in `hardware/screen.py`, the button's and the presence pin's GPIO are in `hardware/gpio.py`, the LD2410's serial reader and frame parser are in `hardware/ld2410.py`, the LD2420's reader, frame parser and zone logic are in `hardware/ld2420.py`, the pure threshold maths it shares with `hw-probe ld2420` is `ld2420_thresholds.py`, the `wallcal-agent calibrate` command is `calibrate.py`, the recording file format, with its writer and reader, is `presence_record.py`, the `wallcal-agent replay` command is `presence_replay.py`, the light sensor chips are in `hardware/light.py`, the gesture classifier is `button.py`, the presence filter is `presence.py`, the code that combines several presence inputs is `fusion.py`, the `mqtt` presence input (payload reading, pure) is `mqtt_input.py` and the light reporter is `light.py`. `tools/hw-probe`'s sensor probes import the hardware classes, the gesture detector, the presence filter, the fusion and the light reporter straight from here, so keep them importable without PyYAML or the hardware libraries (`tests/test_hardware_imports.py` checks this).
