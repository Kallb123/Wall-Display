# Wi-Fi watchdog

A wall Pi that drops off its Wi-Fi doesn't always come back by itself. NetworkManager can give up after a few failed tries, and the Pi's Wi-Fi chip (driven by `brcmfmac`) can hang so that nothing short of reloading its driver brings it back. Nobody is at the Pi to notice. This watchdog notices for it.

Every 30 seconds it pings the router (the default gateway). Once the router hasn't answered for 3 minutes, it steps in, one step at a time, 2 minutes apart, each stronger than the last:

| Step | What it does | When |
|---|---|---|
| `reconnect` | `nmcli device connect wlan0`, after turning the Wi-Fi radio on | Always |
| `restart_networkmanager` | `systemctl restart NetworkManager` | Always |
| `reload_driver` | Unloads and reloads `brcmfmac`, the on-board Wi-Fi's driver | Only when the chip has hung: `nmcli device` shows `wlan0` as `unavailable`, or doesn't list it. Skipped when `brcmfmac` isn't loaded (the on-board Wi-Fi turned off for a USB dongle) |
| `reboot` | `systemctl reboot` | Only when the Pi has been up for 30 minutes or more |

As soon as the router answers again, it stops and starts from the first step next time. If the last step didn't happen (the Pi booted less than 30 minutes ago, or rebooting is turned off), it waits 10 minutes and starts again from the first step. The uptime rule means a network that is down for good, such as a dead router, can reboot the Pi at most about once every 40 minutes, never in a loop.

It only pings the router, not the internet: when the internet is down the Pi is fine and nothing it does would help. A Pi with no Wi-Fi connection in NetworkManager (Ethernet only) is left alone.

## The overlay file system

The watchdog writes nothing to the SD card. Its log goes to the journal, which is in RAM on Raspberry Pi OS, and its state to `/run/wallcal-wifi-watchdog/status`, also in RAM. So it works the same with the read-only overlay file system on, and its counts start again from 0 at every boot.

Install it with the overlay off, as for anything else: `install.sh` refuses to run while it is on, because nothing it wrote would survive a reboot.

## Install

`kiosk/setup.sh` installs it, so a Pi set up from a clone of this repo has it already. To install it, or update it, on its own:

```sh
sudo ./wall-display/pi/wifi-watchdog/install.sh
```

That puts the script in `/usr/local/bin`, adds and starts the `wallcal-wifi-watchdog` service, writes `/etc/default/wallcal-wifi-watchdog` if there is none, and sets `connection.autoconnect-retries 0` on every Wi-Fi connection, so NetworkManager itself never gives up (see [Wi-Fi behind the monitor](../../kiosk/README.md#wi-fi-behind-the-monitor)). Running it again is safe and keeps your settings. `--uninstall` removes the service and the script and keeps the settings.

## Settings

All in `/etc/default/wallcal-wifi-watchdog`, each with a default, so the file only needs what you change. Apply a change with `sudo systemctl restart wallcal-wifi-watchdog`.

| Variable | Default | Meaning |
|---|---|---|
| `WALLCAL_WIFI_INTERFACE` | `wlan0` | The Wi-Fi interface. |
| `WALLCAL_WIFI_TARGET` | the default gateway | The address to ping. Set it if your router doesn't answer pings, to another device on the network that is always on. |
| `WALLCAL_WIFI_CHECK_SECONDS` | `30` | How often to check. |
| `WALLCAL_WIFI_OFFLINE_SECONDS` | `180` | How long offline before the first step. |
| `WALLCAL_WIFI_STEP_SECONDS` | `120` | How long to wait after each step before the next. |
| `WALLCAL_WIFI_RETRY_SECONDS` | `600` | After the last step, how long before starting again from the first. |
| `WALLCAL_WIFI_REBOOT` | `yes` | `no` to never reboot. |
| `WALLCAL_WIFI_REBOOT_MIN_UPTIME` | `1800` | Never reboot a Pi that has been up for less than this many seconds. |

## What it did

```sh
journalctl -u wallcal-wifi-watchdog            # since this boot: each outage, each step, and when it came back
wallcal-wifi-watchdog --status                 # its counts since this boot
```

A log line such as `Back online after 312s (the last step taken was restart_networkmanager)` says which step fixed it. The journal is in RAM, so a reboot (the watchdog's or any other) clears it.

The Pi agent reads the status file and publishes two diagnostic sensors to Home Assistant, **Wi-Fi watchdog actions** (steps taken since boot) and **Wi-Fi watchdog last action**. The watchdog also writes the name of the Wi-Fi network the Pi is on (`ssid=`, read with `nmcli` at every check), which the agent can't see from inside its container, and the agent publishes it as **Wi-Fi network**. They sit beside the Wi-Fi signal, Last connected and Reconnects sensors (see [`docs/home-assistant.md`](../../docs/home-assistant.md)). Under Docker the Compose file mounts `/run/wallcal-wifi-watchdog` into the agent's container for this. A watchdog reboot can't be counted, as the count is in RAM, but it shows as Uptime going back to zero.

## Tests

```sh
pi/wifi-watchdog/test/watchdog.test.sh
```

They run the script against fake `ip`, `ping`, `nmcli`, `systemctl` and `modprobe` with a set clock, and `install.sh` against a scratch folder. CI runs them, with `shellcheck`, in the `kiosk` job.
