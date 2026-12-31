# Raspberry Pi kiosk

This folder turns a Raspberry Pi running Raspberry Pi OS Lite into a wall display. The Pi only shows the `/display` page from the Wall Display server. It holds no secrets and no config beyond the display URL, so you can reflash it at any time.

The kiosk is the one part of the Pi that stays a native install and doesn't run in Docker. It needs the console's auto-login, the GPU, DRM and a real Wayland session on the Pi's own screen, which a container would make fragile and gain nothing from. The Pi agent, which turns the panel on and off and reads the sensors, runs in Docker from the [`pi/`](../pi) folder (see "Run with Docker" in [`pi-agent/README.md`](../pi-agent/README.md#run-with-docker)).

`setup.sh` installs a Wayland compositor (`labwc` by default), Chromium and a few small scripts, and the [Wi-Fi watchdog](../pi/wifi-watchdog/README.md) from `pi/wifi-watchdog`, which brings the Pi back onto its Wi-Fi when it drops off, and the [power meter](../pi/power-meter/README.md) from `pi/power-meter`, which estimates what a Pi 5 draws. At boot:

1. The Pi logs the kiosk user in on the console (`tty1`) without a password.
2. The login hook in the user's `~/.profile` starts `wallcal-kiosk-session`.
3. That starts `labwc`, which starts `wallcal-kiosk`.
4. `wallcal-kiosk` starts Chromium in `--kiosk` mode: on the display URL if the server answers, else on the startup page, which opens the display once it does. If Chromium exits, it starts it again.

If `labwc` exits, the login ends and `getty` logs the user in again, which starts the kiosk again.

## The startup page

Until the server answers, the screen shows what the Pi is waiting for:

| Step | What it tells you |
|---|---|
| Raspberry Pi | The Pi and the kiosk are running. |
| Wi-Fi (or Network, on a cable) | Whether the Pi's Wi-Fi is ready, which saved networks it is looking for, whether it is joining one or waiting for an address, and then the network and its signal. |
| Router | The Pi's address, and whether the router answers. Some routers never answer a ping, so this is only a hint. |
| Clock | Only for an `https://` URL. The Pi has no battery for its clock, so until it is set the server's certificate can look invalid. |
| Server | The server's name, and whether it can't be found, refuses the connection, doesn't reply, or answers through a proxy while the app behind it is still down (HTTP 502, 503 or 504). |

Below the steps are the last error in full, what the Wi-Fi watchdog has tried in this outage, and how long the Pi has been up and waiting. When the server answers, the page opens the display. If everything is ready at once, the page is skipped.

The page is a file on the Pi (`startup.html`), so it needs no network. The launcher checks every two seconds and writes what it finds to `startup-status.js` in the kiosk user's runtime directory, which is in RAM. The page follows `rotate=` in the display URL, so it is upright on a panel mounted in portrait.

The page needs Chromium to be running, so the first few seconds of a boot still show the console's text and then black.

## Reflashing a Pi

You need a Pi 4 or 5, a microSD card, an HDMI display and the Wall Display server running (see [Getting started](../docs/getting-started.md)).

1. Open Raspberry Pi Imager and choose your Pi model.
2. Choose **Raspberry Pi OS Lite (64-bit)**, Bookworm or later. It is under "Raspberry Pi OS (other)".
3. Choose the SD card, then edit the OS customisation settings:
   - Hostname, for example `wallcal-pi`.
   - Username and password.
   - Wi-Fi, if you are not using Ethernet.
   - Locale and time zone.
   - Under Services, enable SSH and paste your public key.
4. Write the card, put it in the Pi and power it on. The first boot takes a few minutes.
5. Log in from your computer and update the Pi:

   ```sh
   ssh <username>@wallcal-pi.local
   sudo apt update && sudo apt full-upgrade -y
   ```

6. Get this folder onto the Pi. Either clone the repo:

   ```sh
   git clone --depth 1 https://github.com/kallb123/wall-display.git
   ```

   or copy just this folder, the Wi-Fi watchdog and the power meter from your computer, from the repo root:

   ```sh
   ssh <username>@wallcal-pi.local mkdir -p wall-display/pi
   scp -r kiosk <username>@wallcal-pi.local:wall-display/
   scp -r pi/wifi-watchdog pi/power-meter <username>@wallcal-pi.local:wall-display/pi/
   ```

7. Run the setup script with your display URL. Keep the quotes: the `?` and any `&` in the URL mean something to the shell.

   ```sh
   sudo ./wall-display/kiosk/setup.sh --url 'http://<server>:8080/display?id=hallway'
   ```

8. Reboot. The display should appear within a minute.

   ```sh
   sudo reboot
   ```

Use the server's name or IP address for `<server>` and the display's `id` from your config. The server must be reachable from the Pi.

**A Pi that is its own server.** With the `server` profile (see "A Pi that is its own server" in [`pi-agent/README.md`](../pi-agent/README.md#a-pi-that-is-its-own-server)) the app runs on the Pi itself, so the URL is on `localhost`:

```sh
sudo ./wall-display/kiosk/setup.sh --url 'http://localhost:8080/display?id=hallway'
```

The launcher waits for the app to answer, as it does for any server, so it doesn't matter that Docker starts the app a little after the kiosk.

## Options

```sh
sudo ./setup.sh --url URL [--user NAME] [--compositor labwc|cage] [--mode WxH[@R]|auto]
                    [--rotate 0|90|180|270]
```

| Option | Meaning |
|---|---|
| `--url URL` | The display URL. It must start with `http://` or `https://`. Required the first time. |
| `--user NAME` | The user who is logged in and runs the kiosk. Default: the user who ran `sudo`. It can't be `root`. |
| `--compositor labwc\|cage` | Default `labwc`. `cage` is a fallback if `labwc` gives you trouble. |
| `--mode WxH[@R]\|auto` | The HDMI mode to ask for, such as `2560x1440` or `2560x1440@60`. `auto` keeps the monitor's preferred mode. Default `2560x1440`. |
| `--rotate 0\|90\|180\|270` | Turn the picture by this many degrees, for a panel mounted in portrait. Default `0`. See Portrait mounting. |

The display page is a 2560×1440 stage that scales to fit. On a 4K panel, asking for 1440p keeps Chromium responsive on the Pi and the monitor scales it up.

`./setup.sh --help` prints the usage. A bad option or value stops the script with exit status 2 before it changes anything.

## Portrait mounting

To hang the panel in portrait, rotate it with `--rotate 90` (or `--rotate 270`, depending on which way it is hung):

```sh
sudo ./wall-display/kiosk/setup.sh --rotate 90
```

The launcher passes `--transform` to `wlr-randr` along with the mode. The display page's `auto` orientation then sees a portrait window and lays out portrait. Leave `--mode` at the panel's native mode (such as `2560x1440`): the transform turns it. With `--rotate 0` (the default) and `--mode auto`, the launcher doesn't call `wlr-randr` at all.

### On a Pi, turn the page instead

The Pi's display hardware can't turn a picture a quarter, so with `--rotate 90` or `270` the compositor draws every frame a second time, turned. A Pi 5 can't keep up with that at 2560×1440: photo crossfades drop a fifth of their frames (see [hardware findings](../docs/hardware-findings.md)). Leave the output unrotated and let the display page turn itself with `rotate=` in its URL instead, which is as smooth as a landscape screen:

```sh
sudo ./wall-display/kiosk/setup.sh --rotate 0 --mode 2560x1440 \
  --url 'http://homeserver:8080/display?id=kitchen&rotate=90'
```

`rotate=90` turns the page clockwise, as `--rotate 270` would have turned the output, and `rotate=270` matches `--rotate 90`. If the picture comes out upside down, swap them.

## Changing settings later

Run `setup.sh` again with only the option you want to change. Options you leave out keep their current values. Re-running is safe: with the same options it rewrites the same files.

```sh
sudo ./wall-display/kiosk/setup.sh --mode auto
```

You can also edit `/etc/wallcal-kiosk/kiosk.conf`, which has four keys: `WALLCAL_URL`, `WALLCAL_COMPOSITOR`, `WALLCAL_MODE` and `WALLCAL_ROTATE`. Either way, apply the change with `sudo reboot` or `sudo systemctl restart getty@tty1`.

## Extra Chromium flags

The flags are in `/etc/wallcal-kiosk/chromium-flags.conf`, one per line, with `#` comment lines. `setup.sh` replaces that file every time it runs, so put your own flags in `/etc/wallcal-kiosk/chromium-flags.local.conf` instead. It uses the same format, is read after the main file and is never touched by `setup.sh`.

Chromium only honours the last `--enable-features` and the last `--disable-features` it is given. Each may appear once across both files, so to add a feature, edit the existing line in the main file or move that flag into the local file.

## Getting a console

The kiosk takes over `tty1`. SSH always works when the network does.

**From a keyboard on the Pi, press Ctrl+Alt+F2.** Both labwc and cage (started with `-s`) pass Ctrl+Alt+F<n> to the kernel, so this switches to a login prompt on `tty2` while the kiosk keeps running on `tty1`. Log in as the kiosk user, and press **Ctrl+Alt+F1** to go back to the wall. A USB keyboard works straight away; a Bluetooth one has to be paired from a shell first (`bluetoothctl`), so keep a USB one for when the network is down.

**From the remote, press Console on the Pi** (under More). The kiosk stops and the Pi's own screen shows a login prompt on `tty1`, with a note on how to get the wall back. Log in with the kiosk user's password. **Back to the kiosk**, beside it, brings the wall back, and so does a reboot. Both buttons need the Pi agent connected to MQTT, as the app asks the agent on `pi/kiosk/set` and the agent hands the request to the kiosk's control on the Pi.

The same from a shell on the Pi (over SSH, say):

```sh
sudo wallcal-kiosk-control console   # stop the kiosk, show a login prompt on tty1
sudo wallcal-kiosk-control kiosk     # start the kiosk again (restarts it if it is running)
wallcal-kiosk-control status         # console or kiosk
```

`console` restarts `getty@tty1` without the kiosk's auto-login, which ends the kiosk's session (labwc and Chromium with it). It asks for a password, so a keyboard left plugged into the Pi doesn't give anyone a shell. Asked for again while the console is showing, it does nothing, so nobody typing at the console is thrown out. `kiosk` always restarts `getty@tty1`, so it doubles as a way to restart a kiosk that has gone wrong. Everything it changes is in `/run` (a flag in `/run/wallcal-kiosk` and a drop-in in `/run/systemd/system/getty@tty1.service.d`), so it works with the read-only overlay file system, and a reboot always brings the kiosk back.

`setup.sh` installs it, with `wallcal-kiosk-control.path`, a systemd path unit that runs it when the Pi agent leaves a request in `/run/wallcal-kiosk-control`. A Pi set up before this needs `setup.sh` run again, with the overlay file system off, and the Pi agent's container recreated (`docker compose up -d` in `pi/`) so it gets the new folder. The agent logs a warning if the control isn't there to take its request. Under Docker the Compose file in `pi/` mounts that folder into the agent's container.

To stop the kiosk for good, across reboots, and get an auto-login shell on `tty1` instead:

```sh
sudo touch /etc/wallcal-kiosk/disabled
sudo systemctl restart getty@tty1
```

Delete that file and restart `getty@tty1` again to bring the kiosk back. With the overlay file system on, the file only lasts until the next reboot.

Raspberry Pi OS leaves a user's processes running when they log out, so the launcher can outlive its compositor. It exits once its compositor's Wayland socket is gone or has been replaced by a new compositor's, and doesn't start Chromium again. Launchers from before this check kept restarting Chromium and opened the display in the next compositor to start, such as the one `hw-probe render` starts. Re-run `setup.sh` to install the new launcher. Until then, check for a leftover launcher with `pgrep -af wallcal-kiosk` and stop it with `kill <pid>`.

## Wi-Fi behind the monitor

A monitor's metal back blocks a lot of 5 GHz signal, so a Pi mounted behind one can drop off the network. Raspberry Pi OS uses NetworkManager, so from a console (above):

```sh
nmcli -f IN-USE,SSID,CHAN,FREQ,SIGNAL device wifi list      # what the Pi sees, and on which band
nmcli -t -f NAME,TYPE connection show                       # the Wi-Fi connection's name
sudo nmcli connection modify "<name>" 802-11-wireless.band bg        # 2.4 GHz only
sudo nmcli connection modify "<name>" 802-11-wireless.powersave 2    # Wi-Fi power saving off
sudo nmcli connection up "<name>"
```

`band bg` keeps the Pi on 2.4 GHz even where the router uses one name for both bands; `band a` is 5 GHz only, and `band ""` lets it choose again. Power saving off helps with drop-outs on its own.

### Start again with your own Wi-Fi connections

NetworkManager can keep several Wi-Fi connections. When the Pi is offline it joins the one with the highest `autoconnect-priority` that it can see, then the next, so a second network or band is a fallback. It doesn't switch to a stronger one while it is connected. It looks again only when the connection drops (or the watchdog reconnects it).

To clear out what Raspberry Pi Imager set up (usually one connection called `preconfigured`) and add your own:

1. **Turn the overlay file system off first.** Connections are saved in `/etc/NetworkManager/system-connections`, and with the overlay on they are gone at the next reboot.
2. **Work from the Pi's own keyboard (Ctrl+Alt+F2, see above), not over SSH.** Deleting the connection you are on drops the network, and SSH with it.
3. Delete the Wi-Fi connections:

   ```sh
   nmcli -f NAME,TYPE,AUTOCONNECT-PRIORITY connection show    # the Wi-Fi ones are type wifi
   sudo nmcli connection delete "<name>"                      # once for each
   ```

4. Add one connection for each network, with the one you want most at the highest priority. Type each password with `read`, so it isn't kept in your shell's history:

   ```sh
   read -rsp 'Password: ' PSK; echo
   sudo nmcli connection add type wifi ifname wlan0 con-name "<label>" ssid "<network name>" \
     wifi-sec.key-mgmt wpa-psk wifi-sec.psk "$PSK" \
     connection.autoconnect-priority <priority> connection.autoconnect-retries 0 \
     802-11-wireless.powersave 2
   unset PSK
   ```

   Add `802-11-wireless.band bg` (2.4 GHz) or `802-11-wireless.band a` (5 GHz) to a connection to keep it on one band. A WPA3-only network needs `wifi-sec.key-mgmt sae` instead of `wpa-psk`.

5. Bring up the one you want now, and check the rest are there:

   ```sh
   sudo nmcli connection up "<label>"
   nmcli -f NAME,AUTOCONNECT-PRIORITY,DEVICE connection show
   ```

6. Turn the overlay back on.

The settings in each of the three usual cases:

| Your network | Connections to add |
|---|---|
| **One name for both bands**, and you prefer 2.4 GHz | Two with the same `ssid`: `"Home 2.4"` with `band bg`, priority `10`, and `"Home 5"` with `band a`, priority `5`. Without the band setting NetworkManager would see them as the same network and pick the band itself. |
| **A different name for each band** (such as `Home` and `Home-5G`) | One for each name, `"Home 2.4"` with `ssid Home`, priority `10`, and `"Home 5"` with `ssid Home-5G`, priority `5`. The names already fix the band, so the band setting isn't needed. Add it anyway if the 5 GHz name is ever moved onto both bands. |
| **Any of several networks, band not important** (the router, a mesh point or extender with its own name, a phone hotspot for emergencies) | One for each name, no band setting, priorities in the order you prefer them, such as `10`, `5` and `1`. |

When the first choice is out of range, the Pi joins the next it can see. It comes back to the first choice the next time it reconnects, not while the second is working. The watchdog's first step reconnects, so after an outage it lets NetworkManager choose again. The watchdog installer sets `autoconnect-retries 0` on every Wi-Fi connection, so if you add one without it, running `sudo ./wall-display/pi/wifi-watchdog/install.sh` again (with the overlay off) sets it.

Behind the monitor, 5 GHz is usually weaker than 2.4 GHz, so the 5 GHz connection is a fallback and not a fix (see below).

### Make it reconnect by itself

By default NetworkManager tries to bring a connection back four times and then gives up until something changes, which on a Pi with nobody at it can be never. Tell it to keep trying:

```sh
sudo nmcli connection modify "<name>" connection.autoconnect-retries 0   # 0 is forever
```

`setup.sh` does this for every Wi-Fi connection when it installs the [Wi-Fi watchdog](../pi/wifi-watchdog/README.md), which covers what NetworkManager can't: once the Pi has been offline for a few minutes it brings the connection up again, then restarts NetworkManager, then reloads the Wi-Fi driver if the chip has hung, and reboots only as a last resort. It works with the overlay file system on. Its steps show in Home Assistant as the Pi's Wi-Fi watchdog sensors.

### A hung Wi-Fi chip

Sometimes it's not the signal but the Pi's Wi-Fi chip that has stopped. From a console on the Pi's own keyboard:

```sh
nmcli device                        # wlan0 "unavailable", or not listed at all: the chip has hung
journalctl -k | grep -i brcmf       # the driver's complaints, if any
```

A chip that is `disconnected` or `connecting` is working and looking for the network; one that is `unavailable` won't come back by retrying. Reloading the driver (`sudo modprobe -r brcmfmac_wcc brcmfmac && sudo modprobe brcmfmac`; leave out `brcmfmac_wcc` if `lsmod` doesn't list it) or a reboot brings it back, and the watchdog does both for you.

### The real fix: get the aerial out from behind the monitor

The Pi's aerial is on the board, and the monitor's metal back sits between it and the router. Power saving off, 2.4 GHz and the watchdog make drop-outs rarer and shorter, but with a signal around -65 dBm or worse behind the monitor they will still happen. Two things fix it properly:

- **A USB Wi-Fi dongle on a short USB extension**, with the dongle past the monitor's edge where it can see the room. Pick one whose driver is in the kernel. Turn the on-board chip off by adding `dtoverlay=disable-wifi` to `/boot/firmware/config.txt`, reboot, and set up the dongle's connection as above. It is then usually `wlan0`; if `nmcli device` names it something else, set `WALLCAL_WIFI_INTERFACE` in `/etc/default/wallcal-wifi-watchdog` to that. The watchdog's driver step is for the on-board chip's `brcmfmac` only, and skips itself when that is turned off.
- **Ethernet**, which avoids all of it.

Moving the Pi itself helps less than either, but it's free. What matters most is whether there is metal on the straight line between the Pi and the router. A Pi at the monitor's edge does better than one in the middle of its back, and one on the side nearest the router does best. A few centimetres between the board and the monitor's back also helps, as metal right against an aerial weakens it, but past that, more distance does little if the monitor is still in the way. Mounting the Pi flat against the wall puts the wall's own bricks or cables between it and the router too, if the router is on the other side of that wall. Watch the Wi-Fi signal sensor in Home Assistant, or `nmcli -f IN-USE,SSID,SIGNAL device wifi list`, while you try places. A few dB is worth having: -60 dBm is a lot steadier than -70.

## Logs

| Log | Where |
|---|---|
| Launcher messages | `journalctl -t wallcal-kiosk` |
| Compositor | `~/.local/state/wallcal-kiosk/session.log` |
| Chromium | `~/.local/state/wallcal-kiosk/chromium.log` |

`~` is the kiosk user's home folder. Each file keeps the previous run's log as `session.log.1` and `chromium.log.1`.

## What setup.sh changes

| Path | What |
|---|---|
| `/etc/wallcal-kiosk/kiosk.conf` | The URL, compositor, mode and rotation. Rewritten each run. |
| `/etc/wallcal-kiosk/chromium-flags.conf` | The Chromium flags. Replaced each run. |
| `/etc/wallcal-kiosk/chromium-flags.local.conf` | Your extra flags. Never touched. |
| `/etc/wallcal-kiosk/disabled` | If it exists, `tty1` gives a normal shell. Never touched. |
| `/usr/local/bin/wallcal-kiosk` | The Chromium launcher and restart loop. |
| `/usr/local/share/wallcal-kiosk/startup.html` | The startup page. Replaced each run. |
| `/usr/local/bin/wallcal-kiosk-session` | Starts the compositor with the blank cursor theme. |
| `/usr/share/icons/wallcal-blank/` | A cursor theme in which every cursor is invisible, so no pointer shows on the panel. Rewritten each run. |
| `/etc/chromium/policies/managed/wallcal-kiosk.json` and `/etc/chromium-browser/policies/managed/wallcal-kiosk.json` | Chromium policy that switches off translate, sign-in, password and similar prompts. Both paths, because Debian's `chromium` and Raspberry Pi OS's `chromium-browser` read different ones. |
| `/etc/systemd/system/getty@tty1.service.d/wallcal-autologin.conf` | Console auto-login. |
| `~/.profile`, or `~/.bash_profile` if it exists | A block between `# >>> wallcal-kiosk >>>` and `# <<< wallcal-kiosk <<<` that starts the kiosk on `tty1`. The rest of the file is left alone. |
| `/boot/firmware/cmdline.txt` (or `/boot/cmdline.txt`) | Adds `consoleblank=0`, which turns off the console screen blanker. |

It also installs the compositor, `wlr-randr`, `acl`, `curl`, `fonts-noto-color-emoji` (Lite has no emoji font, and calendar icons need one) and Chromium with `apt`, adds the user to the `video`, `render` and `input` groups, and sets the default boot target to `multi-user.target`.

## Checking photo frame performance on the Pi

The photo frame (`view: photo`) fades between two 2560×1440 images, which is the heaviest thing the display does. We can't measure it off the Pi, so check it on the real hardware and compare against the H.1 render baseline (`hw-probe render`, which uses the same Chromium flags and a crossfading photo pair).

1. Put the display on the photo frame with a short `photos.interval_seconds` (5 is the least), for example with the `photo_next` command or `set_view` from the remote, and let it run for a few minutes so the first photos are cached.
2. Watch for dropped frames during the crossfade. Start Chromium with `--show-fps-counter` added to `/etc/wallcal-kiosk/chromium-flags.local.conf` and look at the overlay as a fade runs, or record a trace with `chrome://tracing` (or the DevTools Performance panel over SSH port forwarding) covering a few fades and look for frames that miss their deadline or long main-thread tasks around the swap.
3. Compare the same readings with the H.1 render page on the same Pi and mode: the fades should drop no more frames than its crossfade did. If they do, the first thing to try is a lower `--mode` (such as 1920x1080), which keeps the same page.
4. Watch memory over a longer run, for example with `top` or `ps` on the Chromium processes (the renderer and GPU ones matter most), to check that it levels off and doesn't grow with each photo. Each fade holds two decoded 2560×1440 images at most, and the page lets go of the old one when the fade ends.

Remove the extra flag afterwards.

## Screen power

The Pi agent turns the panel on and off (`pi-agent/README.md` lists its back ends). Its `output` back end runs `wlopm` (or `wlr-randr`) against this kiosk's Wayland compositor, but the agent runs as its own user, `wallcal-agent`, and the kiosk user's runtime directory (`/run/user/<uid>`) is private. So when the launcher starts it checks for a `wallcal-agent` user and, if there is one, uses `setfacl` to give it search access to the runtime directory and read/write access to the Wayland socket. It logs one line when it does (`journalctl -t wallcal-kiosk`). That is why `setup.sh` installs `acl`.

The Pi agent's Docker set-up (the `pi/` folder) runs the agent as uid 10001, which has no account on the Pi, so the launcher gives that number the same access (`setfacl` takes a uid as it is). The container sees the host's `/run/user` read-only, so the kiosk user's folder shows up once it exists. Restart the kiosk once after updating it, so the launcher runs again and grants the access. Set `WALLCAL_KIOSK_AGENT_UID` to use another uid, or to nothing to turn it off. It can go in the environment or in `kiosk.conf`; the same goes for `WALLCAL_KIOSK_AGENT_USER`. The user and the uid are granted separately, each with its own log line.

With no `wallcal-agent` user and the uid turned off there is nothing to do, and the launcher skips this without a message. A uid that isn't a whole number gets a warning and is skipped. If `setfacl` is missing or fails, the launcher logs a warning and carries on: the kiosk still runs, but the `output` back end can't reach the compositor. `setup.sh` doesn't install `wlopm`; the agent's installer does.

## Troubleshooting

**Black screen, or stuck on the startup page.** The startup page says what it is waiting for. If that is the server, on a Pi that is its own server, run `docker compose ps` in `wall-display/pi` first: `calendar-app` should be `healthy`, and `docker compose logs calendar-app` says why if it isn't. The kiosk shows [the startup page](#the-startup-page) while it waits, so a screen that stays black for more than half a minute is something else: a Pi whose `setup.sh` was last run before the startup page existed, a panel that is off, or Chromium or `labwc` not starting. Check `journalctl -t wallcal-kiosk`, which also logs why the server can't be reached. Try `curl -I 'http://<server>:8080/display'` from an SSH session. Once the page has loaded, the display shows an "Offline" badge if the connection drops later and keeps the last state it had.

**Wrong resolution.** Check `--mode`. Try `--mode auto` to use the monitor's preferred mode, or ask for a mode your monitor supports. The launcher sets the mode once, when it starts, and carries on if the monitor refuses it (the log says so).

**A mouse cursor shows.** It shouldn't. `labwc` and `cage` draw a pointer even with no mouse plugged in (it appears near the top-left corner after boot), so `setup.sh` installs a cursor theme in which every cursor is invisible, `/usr/share/icons/wallcal-blank`, and `wallcal-kiosk-session` selects it with `XCURSOR_THEME`. A mouse plugged in for testing shows no pointer either. If you still see one, re-run `setup.sh` (a Pi set up before the theme existed doesn't have it) and restart the kiosk with `sudo systemctl restart getty@tty1`. To get the pointer back for a while, delete that folder and restart the kiosk: the compositor falls back to its default cursors. The next `setup.sh` run puts the folder back.

**Why `labwc`?** It is what Raspberry Pi OS itself uses, and `wlr-randr` works with it, which the launcher uses to set the mode and which the Pi agent can use to turn the panel off (see Screen power). `cage` is a fallback. It may not let `wlr-randr` change the mode, in which case the monitor's preferred mode is used.

**A desktop or panel appears behind Chromium.** `setup.sh` is meant for the Lite image. On a desktop image, `labwc` also runs the desktop's autostart files (`/etc/xdg/labwc/autostart`), so reflash with Lite.

**Anything else odd.** Look at `session.log` and `chromium.log`. If you can't find it, reflash. There is nothing on the Pi to lose.
