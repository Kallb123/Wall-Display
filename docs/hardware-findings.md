# Hardware findings

What was measured and checked by hand on real Raspberry Pis, so the code and the docs can say what is true. Nothing here is a result until a cell is filled in. The probes in [`tools/hw-probe`](../tools/hw-probe/README.md) add their own findings to a report like this one.

## D.2: the Pi Compose stack

The [Pi in Docker plan](pi-docker-plan.md) puts the agent in a container that sees the host's `/dev` and may open only some kinds of node. These checks say whether the numbers in `pi/docker-compose.yml` are right and whether the agent works in the container as it does under systemd. Do them on a Pi 4 and a Pi 5, each with Raspberry Pi OS Bookworm and Trixie.

### Device majors

Run `ls -l /dev/gpiochip* /dev/cec* /dev/ttyAMA* /dev/ttyS* /dev/i2c-* /dev/ttyUSB* /dev/ttyACM*` and write down the major (the first number before the date). The Compose file's rules are `c 89:*` (I²C), `c 204:*` (`ttyAMA`), `c 4:64` and `c 4:65` (`ttyS0` and `ttyS1`), `c 188:*` (`ttyUSB`), `c 166:*` (`ttyACM`), and the two dynamic ones below. Also check that `wallcal-agent doctor` agrees with the table.

The defaults, 254 for `/dev/gpiochip*` and 239 for `/dev/cec*`, are **not yet measured**. They are guesses: the GPIO chip's major is usually the first of the dynamic ones, 254, and the CEC one is whatever is left over after the other drivers have taken theirs.

| | Pi 4, Bookworm | Pi 4, Trixie | Pi 5, Bookworm | Pi 5, Trixie |
|---|---|---|---|---|
| `/dev/gpiochip*` major (default 254, not measured) | not yet measured | not yet measured | not yet measured | not yet measured |
| `/dev/gpiochip*` that the header is on | not yet measured | not yet measured | not yet measured | not yet measured |
| `/dev/cec*` major (default 239, not measured) | not yet measured | not yet measured | not yet measured | not yet measured |
| `/dev/ttyAMA*` major (expected 204) | not yet measured | not yet measured | not yet measured | not yet measured |
| `/dev/ttyS0` and `ttyS1` major and minor (expected 4:64 and 4:65) | not yet measured | not yet measured | not yet measured | not yet measured |
| `/dev/i2c-1` major (expected 89) | not yet measured | not yet measured | not yet measured | not yet measured |
| Do the majors change between boots? | not yet measured | not yet measured | not yet measured | not yet measured |

If a major differs from the default, put the measured one in `pi/docker-compose.yml` (when all four agree) or note it here and in `pi/.env.example`.

### Hardware, in Docker and under systemd

For each, on each Pi and release: does it work in the container as it does under systemd, and does `wallcal-agent doctor` say nothing is wrong?

- [ ] The button on GPIO17: single, double and long presses reach `pi/button`.
- [ ] An LD2410 on its OUT pin: `pi/presence` follows someone walking up to the wall.
- [ ] An LD2420 on the UART: the readings arrive, and `docker compose run --rm agent wallcal-agent calibrate ld2420` works with the agent stopped. Note whether the serial console had to be turned off.
- [ ] A VEML7700 on I²C: `pi/illuminance` follows the room.
- [ ] The `cec` screen back end: the panel goes into standby and comes back.
- [ ] The `output` screen back end, with the kiosk running: `wlopm` turns the output off and on through the shared Wayland socket.
- [ ] A USB serial adapter plugged in after the container started is found without a restart.
- [ ] The kiosk's `/run/user/1000`, made at login after the container started, shows up in the container (the `rslave` mount).

### Choices to check

- [ ] `lgpio` from PyPI (what the image uses) against `python3-lgpio` from Raspberry Pi OS: do the button and the OUT pin behave the same on a Pi 4 and a Pi 5? If the PyPI build falls short, the image adds the Raspberry Pi apt repository instead.
- [ ] Docker's memory overhead: the Pi's free memory with the agent in Docker and under systemd, and Chromium's frame times, against the numbers from the kiosk probes (H.1).

## D.3: the vision container

The camera runs in its own container with no network, a read-only root and device rules for video4linux only (`pi/docker-compose.yml`, `vision`). These checks say whether it costs what the systemd service costs and works as well. Nothing below is measured yet. Do them with a USB webcam on a Pi 5 with a person model, and on a Pi 4 with motion only (`person.enabled: false`, or no `pi/models/person.onnx`).

- [ ] **CPU and memory:** `docker stats` for the vision container with the camera on, against the numbers [H.4](implementation-plan.md) (`hw-probe camera`) measured for the same webcam, mode and model, and against `systemctl status wallcal-vision` under systemd. The limits are 0.6 of a core and 450 MB: note whether the Pi 5 with a model comes near them.
- [ ] **A camera plugged in again recovers:** pull the webcam out and put it back. The service picks it up without `docker compose restart vision`, and the agent's `pi/presence/detail` goes back from failed to working.
- [ ] **The video group:** `getent group video` is 44 on both Pis and both releases, so `WALLCAL_VIDEO_GID` is not needed. If not, note it and the number.
- [ ] **The majors:** `ls -l /dev/video*` shows major 81 on both.
- [ ] **Doctor agrees:** `docker compose run --rm vision wallcal-vision doctor` and `docker compose run --rm agent wallcal-agent doctor` say nothing is wrong with the camera running, and say the right thing with the webcam unplugged, with the model missing and with `WALLCAL_VIDEO_GID` wrong.
- [ ] **Chromium's frame times** with the camera container running, against the kiosk probes (H.1).

| | Pi 4, motion only | Pi 5, person detection |
|---|---|---|
| Vision container CPU (mean, peak) | not yet measured | not yet measured |
| Vision container memory (mean, peak) | not yet measured | not yet measured |
| The same under systemd (H.4) | not yet measured | not yet measured |
| Video group number | not yet measured | not yet measured |

## D.4: a Pi that is its own server

With `COMPOSE_PROFILES=server` in `pi/.env`, one Pi runs the kiosk, the calendar app, Mosquitto and the agent (`pi/docker-compose.yml`, `calendar-app` and `mosquitto`), for a household with no home server. These checks say whether a Pi 5 copes and what is left for Chromium. Nothing below is measured yet. Do them on a Pi 5 with 4 GB or more, with `data/` on a USB SSD, and the display showing a real week.

- [ ] **Memory:** `free -m` and `docker stats` with everything running and the kiosk showing the display for an hour, then a day. Note the free memory, the swap in use and what each container takes. Compare with the same Pi running only the kiosk and the agent.
- [ ] **CPU:** `docker stats` and `top` at rest and while a phone loads the remote, the app syncs its calendars and Home Assistant discovery runs. Note the temperature, and whether the Pi throttles (`vcgencmd get_throttled`).
- [ ] **Chromium's frame times** with the app and Mosquitto running on the same Pi, against the numbers from the kiosk probes (H.1). The kiosk uses `http://localhost:8080/display?id=<id>`.
- [ ] **The data on a USB SSD:** `WALLCAL_DATA_DIR=/mnt/ssd/wallcal-data` (owned by uid 1000) works and the app writes to it. Note how the app copes with the SSD unplugged and plugged in, and with the SD card for comparison.
- [ ] **The remote from a phone:** `http://<pi>:8080/remote` works on the home Wi-Fi, and a change shows on the wall.
- [ ] **Home Assistant:** its MQTT integration reaches the Pi's port 1883, and the Pi's entities (the screen, the camera switch, the sensors) appear and work.
- [ ] **The agent finds the broker with no `WALLCAL_MQTT_HOST`:** its log says the broker came from the server profile, and `docker compose run --rm agent wallcal-agent doctor` says the same.
- [ ] **A reboot:** power the Pi off and on. The containers come back by themselves, the agent reconnects to Mosquitto once it is up, and the kiosk shows the display again without anyone touching it. Note how long that takes, and whether the kiosk starts before the app is ready and what it shows then.

| | Pi 5 (4 GB), kiosk + agent only | Pi 5 (4 GB), the whole server profile |
|---|---|---|
| Free memory, swap in use | not yet measured | not yet measured |
| CPU at rest, temperature | not yet measured | not yet measured |
| Chromium frame times (H.1) | not yet measured | not yet measured |
| `calendar-app` memory (mean, peak) | not yet measured | not yet measured |
| Time from power on to a full display | not yet measured | not yet measured |

## H.1: the monitor (`hw-probe screen`)

[`hw-probe screen`](../tools/hw-probe/README.md#screen-probe) runs on a Pi with the Samsung M80F connected, and its report is the source for the first table. The CEC rows for casting ([casting plan](casting-plan.md) section 1.5) answer two questions: does the Pi's CEC Active Source bring the wall back after the monitor switched to one of its own apps or a cast, and does the monitor say on the CEC bus that it switched away. The first decides whether the agent's `screen.cec.take_input` (on by default) is useful. The second decides whether the agent can publish `pi/screen/input`, which the contract has but the agent does not send yet.

| | M80F |
|---|---|
| Does `cec` standby and wake work (`CEC standby`, `CEC wake`)? | not yet measured |
| Does the power state the monitor reports follow what it did (`CEC power follows`)? | not yet measured |
| Does Active Source bring the wall back from the monitor's own apps (`CEC switch-back from apps and casts`)? | not yet measured |
| Does Active Source bring the wall back from a Google Cast (YouTube, Chrome, Google Photos)? | not yet measured |
| Does Active Source bring the wall back from an AirPlay cast? | not yet measured |
| Does the monitor announce that it switched away from the Pi (`CEC monitor announces switching away`): which opcode (Active Source 0x82, Routing Change 0x80, Set Stream Path 0x86 or Inactive Source 0x9D), or not seen? | not yet measured |
| Does the `output` back end put the monitor into standby, and how long does the picture take to come back? | not yet measured |
| Does DDC/CI brightness work? | not yet measured |

The probe asks about one app or cast at a time, so run it once for each of the three switch-back rows and note the answer here.

### Home Assistant, by hand

`hw-probe` has no Home Assistant, so these are checked by hand, with the M80F on the network. They choose the README's recommended setup and the defaults of C.1a.

- [ ] The built-in Samsung Smart TV integration finds the M80F.
- [ ] It switches the M80F to HDMI from YouTube.
- [ ] It turns the M80F off.
- [ ] Its `source` changes when someone else switches the input (with the remote, or by opening an app).
- [ ] The M80F appears in SmartThings.
- [ ] The SmartThings integration reports the input.
- [ ] The SmartThings integration turns the M80F on from standby.
- [ ] The M80F's network menu has Wake-on-LAN (or "Power on with mobile").
- [ ] Wake-on-LAN (or "Power on with mobile") turns the M80F on from standby over Ethernet.
- [ ] Wake-on-LAN (or "Power on with mobile") turns the M80F on from standby over Wi-Fi.
