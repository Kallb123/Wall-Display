# Power meter

Estimates how many watts a Raspberry Pi 5 is using, for the **Estimated power** sensor in Home Assistant.

A Pi 5's power chip measures the current and voltage of 12 of the supplies on the board (`vcgencmd pmic_read_adc`). This service takes a reading every 5 seconds, adds up current times voltage, and keeps the average of the last minute in `/run/wallcal-power-meter/status`. The [Pi agent](../../pi-agent/README.md) reads it every minute and publishes the figure.

## What the figure is

- **It is an estimate.** The chip misses part of what the Pi draws, so the agent corrects the sum: watts = sum × 1.1451 + 0.5879. That line comes from [jfikar/RPi5-power](https://github.com/jfikar/RPi5-power), whose author compared their own Pi 5 with a USB-C power meter. Yours will be a little different.
- **It leaves out USB devices**, such as the webcam, and anything else on the 5 V supply, such as a HAT or an NVMe drive.
- **It leaves out the monitor.** For the true total, use a smart plug with energy monitoring.
- **It needs a Pi 5.** Other models have no such chip. The service then says so once in its log, and the sensor has no value.

## Why it isn't in the agent

The device that `vcgencmd` uses, `/dev/vcio`, can do much more than read power: it can also reboot the Pi and write its one-time memory. The agent listens to the network from a locked-down container, so it doesn't get that device. This service has the device but no network, and only hands over one number.

## Install

`kiosk/setup.sh` installs it. To install it, or update it, on its own, with the overlay file system off:

```sh
sudo ./wall-display/pi/power-meter/install.sh
```

It puts the script in `/usr/local/bin` and adds and starts the `wallcal-power-meter` service. `--uninstall` removes both. It writes nothing to the SD card, so it works with the overlay file system back on.

Under Docker the agent's container needs the folder mounted, which `pi/docker-compose.yml` does. After updating that file, run `docker compose up -d` in `pi/`.

## Check it

```sh
sudo wallcal-power-meter --once        # one reading now, in milliwatts, before the correction
cat /run/wallcal-power-meter/status    # the average that the agent reads
journalctl -u wallcal-power-meter
```

## Tests

```sh
pi/power-meter/test/power-meter.test.sh
```

They run the script against a fake `vcgencmd`, and `install.sh` against a scratch folder. CI runs them, with `shellcheck`, in the `kiosk` job.
