# Getting started

Everything is set up from the app's settings page, at `/settings`. A small `config.yaml` is only needed for the very first start; after that the app keeps its config in its database, and the settings page is where you change it. Every change there takes effect at once, with no restart.

1. **Start the app.** On the home server, follow [Running with Docker](#running-with-docker): it starts from a config with one person and one display.
2. **Open the settings page** at `http://<server>:8080/settings` and work through the tabs, in this order:
   - **System**: set a **PIN** first, so nobody else on the network can change settings. Then add your **MQTT broker** (needed for Home Assistant's entities and the Pi; see [docs/home-assistant.md](home-assistant.md#broker-setup)) and check the **time zone**. **Backup** downloads everything as one file, or imports one. An existing `config.yaml` can be imported here too.
   - **Home Assistant**: its address and token, for Home Assistant calendars, the weather, the next alarm, kitchen timers, tiles and the doorbell camera. Below the connection, **Weather**, **Next alarm**, **Kitchen timers**, **Cameras** and **Triggers** set what the wall shows from it ([docs/home-assistant.md](home-assistant.md)).
   - **People**: everyone the calendars are for, with their colours and the other names events use for them, the groups they are in, and who has a star chart.
   - **Calendars**: add each calendar (an ICS address, or a Home Assistant calendar), who it is for, and the rules that pick out other people's events. **Events kept** is how many months are kept. Settings that rarely need changing, there and on the other tabs, are folded away under **Advanced**.
   - **Displays**: add a display for each wall (its id is what the Pi and the URL use), with its monitor and the view it starts on. Its card shows how it is doing, and **Edit** opens each of its sections: **Look** (theme, style, week start, hours, burn-in shifting), **Schedule and timing**, and **Setup**. The **Every display** card has what they all share: when the screen goes off and dims, the **Brightness curve** (how bright the wall is in each light) and what the Pi's **Button** does. The Pi agent section appears here once the Pi is running (step 4).
   - **Photos**: where the photos come from (**Immich**, **Unsplash**, a **Local folder** and **Photo feeds**), the photo frame (how long each photo stays, and how videos play), sharing to the wall, and photo pools.
   - **Layouts**, **Schedules** and **Special days**: the layouts, pre-made and your own, and the Home Assistant tiles they use, what the wall shows through the day, and birthdays and holidays. [Using the wall](using-the-wall.md) describes layouts, star charts and sharing.
3. **Set up the Pi as the wall**: flash it and run the kiosk ([Raspberry Pi kiosk](#raspberry-pi-kiosk)), pointing it at `/display?id=<display id>`.
4. **Run the Pi agent** if the Pi has a button, a presence sensor, a light sensor or a camera, or should switch the monitor off ([Pi agent](#pi-agent)). Its `.env` file only says which display it is, where the broker is and which sensors are wired. Its tuning (presence timings, the camera's motion detection, mask and person detection, the light, the offline fallback and more) is then changed on the Displays tab, in the display's **Pi agent** panel.
5. **Add the remote to your phone**: open `/remote?id=<display id>` and use "Add to Home Screen".

If you use Home Assistant, the app and the Pi agent show up there by themselves over MQTT: see [docs/home-assistant.md](home-assistant.md).

The library editors (layouts, tiles, schedules, special days, photo pools) and the display preferences also have a **Form | Code** switch, which shows the same settings as YAML or JSON to copy, paste or give to an AI assistant. The other documents, and `config.example.yaml`, name each setting by its key (`photos.interval_seconds`, a display's `week_start`), which is how that code, a backup and `config.yaml` write them; the form for it is on the settings page under the heading of the same name. [Configuration](configuration.md) says what each one does.

## Running with Docker

The home server runs the app from the `ghcr.io/kallb123/wall-display/calendar-app` image, built from [`calendar-app/Dockerfile`](../calendar-app/Dockerfile) for amd64 and arm64 by the [Publish images](../.github/workflows/publish.yml) workflow. Every push to `main` publishes `:latest`, `:sha-<short sha>` and [the version](development.md#versions), such as `:0.2.0`; a `v1.2.3` tag publishes `:1.2.3` and `:1.2`. It needs Docker with the Compose plugin. From the repo root:

```sh
mkdir config data
cat > config/config.yaml <<'YAML'
timezone: Europe/London
people:
  - { id: me, name: Me, colour: "#C67139" }
displays:
  - { id: kitchen, name: Kitchen }
YAML
sudo chown 1000:1000 data                        # the container runs as uid 1000, not root
docker compose up -d
```

That config is only the starting point: it is copied into the database on the first start, and everything else (more people, calendars, displays, MQTT, Home Assistant, photos and the PIN) is set up on the settings page at <http://localhost:8080/settings>, which takes effect without a restart (see [Getting started](#getting-started)). The display's `id` is what the Pi's kiosk and agent use, so pick it now; a display can be added or renamed later, but not given a new id. To start from a whole config instead, copy [`config.example.yaml`](../config.example.yaml) and [`secrets.example.yaml`](../secrets.example.yaml) into `config/` and edit them before the first start, or import a config or a backup on the System tab's Backup card later.

Check <http://localhost:8080/api/health> (use the server's address from another machine). It should return `{"status":"ok", ...,"db":"ok"}`. `docker compose ps` also shows `healthy` once the app is up. Logs are in `docker compose logs -f calendar-app`. Changes on the settings page need no restart. An edit to `config.yaml` after the first start is only noticed with `WALLCAL_CONFIG_RECOPY` (see [Configuration](configuration.md)), and then needs `docker compose restart calendar-app`.

- The image includes `ffmpeg`, which the photo frame uses to transcode videos and animations. It makes the image about 100 MB bigger. Transcoded videos are kept in the photo cache and count against `photos.cache_max_mb`, so raise it when videos are on (a few minutes of clips can fill the default).
- `./config` is mounted read-only at `/config`. `./data` is mounted at `/data` and holds the database, the special day art and the rendered photos (`photos/`).
- `docker compose --profile mqtt up -d` also starts a Mosquitto broker on port 1883, with its settings in `mosquitto/config/mosquitto.conf`. It allows anonymous connections, so keep it on your home network (the file explains how to add a password). Leave the profile off if you use the Home Assistant Mosquitto add-on.
- To update, `docker compose pull` then `docker compose up -d`. `git pull` first if `docker-compose.yml` or the examples changed. To hold a version, change `:latest` in `docker-compose.yml` to a version or `sha-` tag.
- GHCR makes a new package private. Either make it public (the package's settings on GitHub, under "Danger Zone") or run `docker login ghcr.io` on the server with a personal access token that has `read:packages`.
- To build the image from the checkout instead, `docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`.
- Back up `./data` and `./config`. Special days and their art, and star charts, are stored only in `./data`.

No home server? A Raspberry Pi 5 can run the app and Mosquitto itself, from the same images and these same `config/`, `data/` and `mosquitto/` folders: see "A Pi that is its own server" in [`pi-agent/README.md`](../pi-agent/README.md#a-pi-that-is-its-own-server).

## Raspberry Pi kiosk

The wall display runs on a Raspberry Pi with Raspberry Pi OS Lite, showing the `/display` page in a Chromium kiosk. [`kiosk/setup.sh`](../kiosk/setup.sh) sets that up: auto-login, a minimal Wayland compositor, Chromium with flags tuned for the Pi, no screen blanking, and a restart if Chromium exits. The Pi holds nothing but the display URL, so reflashing is the way to start again.

```sh
sudo ./kiosk/setup.sh --url 'http://<server>:8080/display?id=hallway'
```

For a panel hung in portrait, add `--rotate 90` (or `270`) so the Pi turns its output and the display page lays itself out portrait. On a Pi, leave the output unrotated and add `&rotate=90` (or `270`) to the URL instead, so the page turns itself: a Pi 5 can't turn the output smoothly at 2560×1440 ([kiosk README](../kiosk/README.md#on-a-pi-turn-the-page-instead)).

The kiosk is the one part of the Pi that stays native, not in Docker: it needs the console's auto-login, the GPU and a real Wayland session on the Pi's own screen. On a Pi that is its own server (see [Pi agent](#pi-agent)) the URL is `http://localhost:8080/display?id=hallway`.

[`kiosk/README.md`](../kiosk/README.md) covers reflashing the Pi, the setup options, extra Chromium flags, logs and troubleshooting.

## Pi agent

A small Python service on the Pi that reports to the same MQTT broker as the app. It publishes `pi/availability` (with a last will) and creates a "Wall Calendar Pi" device in Home Assistant with CPU temperature, uptime, and CPU, memory and disk usage sensors and a panel power sensor. It follows the display's screen state (`pi/screen/set`) by turning the panel on or off with one of three back ends, chosen in its config: `black` (the default: the wall page goes black and the panel stays on), `cec` (HDMI-CEC standby with `cec-client`, which also switches the monitor back to the Pi's input: see [Casting to the monitor](using-the-wall.md#casting-to-the-monitor)) or `output` (the Pi's HDMI output off with `wlopm` or `wlr-randr`, so the monitor goes to standby). The button (GPIO17: single, double and long press) is published on `pi/button`, and as an event entity in Home Assistant. The mmWave presence sensor (an LD2410: its OUT pin on GPIO27 by default, or its UART frames) is published retained on `pi/presence`, and as an occupancy sensor in Home Assistant. The light sensor (a VEML7700 or BH1750 on I²C, which needs I²C switched on in `raspi-config`) is published on `pi/illuminance`, and as an illuminance sensor in Home Assistant. The agent runs in Docker. The [`pi/`](../pi) folder is a Compose project for it. Install Docker (`curl -fsSL https://get.docker.com | sh`, then `sudo usermod -aG docker $USER` and log in again), then on the Pi:

```sh
git clone --depth 1 https://github.com/kallb123/wall-display.git
cd wall-display/pi
cp .env.example .env
chmod 600 .env     # it holds the MQTT password
nano .env          # the display id, the broker, which sensors
docker compose up -d
```

The `.env` says which display the Pi is (the display's `id` on the settings page's Displays tab), where the broker is and which sensors are wired. Once the agent is running, its other settings (presence timings and fusion, each input's range and roles, the camera's motion detection, mask, person detection, off hours and light, the button's timings, the offline fallback and the screen's polling) are changed in the display's **Pi agent** panel on the Displays tab, and the agent restarts itself to use them. Pins, devices and the MQTT login stay in the file. See [Settings from the app](../pi-agent/README.md#settings-from-the-app).

Updating is `git pull && docker compose pull && docker compose up -d`. Adding `camera` to `COMPOSE_PROFILES` in `.env` also runs the webcam service. Adding `server` runs the app and Mosquitto on the Pi too, for a household without a home server. [`pi-agent/README.md`](../pi-agent/README.md#run-with-docker) covers all of it, with the config, logs, troubleshooting and development.

To run the agent without Docker, [`pi-agent/install.sh`](../pi-agent/install.sh) installs it as a systemd service. See [Install without Docker (systemd)](../pi-agent/README.md#install-without-docker-systemd).

## Hardware probes

[`tools/hw-probe`](../tools/hw-probe) is a small tool you copy to the Pi to answer the hardware questions before relying on the answers: whether the monitor can be switched off and on over HDMI-CEC or by turning the HDMI output off, whether DDC/CI brightness works, how smoothly Chromium draws the month grid and photo crossfades at 2560×1440 with the kiosk's flags, and how to tune the button's press timings, the mmWave sensor's range and placement, and the light sensor's thresholds (the sensor probes run the Pi agent's own sensor code). It needs nothing but the Pi's own Python and a few apt packages, and each probe adds its findings to a markdown report, committed as `docs/hardware-findings.md`. [`tools/hw-probe/README.md`](../tools/hw-probe/README.md) covers it.
