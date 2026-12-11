# hw-probe

`hw-probe` answers the hardware questions from architecture §12 on the real Pi and monitor, without the calendar app. It needs no server, MQTT or config, and nothing from pip: just the Pi's own Python (3.11 on Bookworm) and a few apt packages. The sensor probes (`button`, `mmwave` and `light`) run the Pi agent's own sensor code from [`pi-agent/src`](../../pi-agent/src), so the timings and thresholds you choose with them behave exactly as they will in the agent. Each probe prints a pass/fail summary and adds a section to a markdown report, which you commit as [`docs/hardware-findings.md`](../../docs/hardware-findings.md).

The probes stay native and don't run in Docker: they are one-off, interactive checks of bare hardware and of Chromium's own rendering, made before anything else (the agent's containers included) is installed.

| Command | What it finds out |
|---|---|
| `hw-probe screen` | Whether the monitor can be switched off and on over HDMI-CEC, whether it reports its power state, whether switching the Pi's HDMI output off puts it into standby, how long each takes to wake, and whether DDC/CI brightness works. It ends with the screen back end to use as the Pi agent's default. |
| `hw-probe render` | How smoothly Chromium draws a dense month grid and a crossfading photo pair at 2560×1440 with the kiosk's own flags, how much memory it uses, and whether the Organic fonts and OKLCH `color-mix()` colours render. Run it on a Pi 4 and a Pi 5 to compare them. With `--video` it plays test clips instead, and finds the tallest video the Pi plays without dropping frames. With `--resolutions` it runs once per screen resolution (such as 1080p, 1440p and 2160p) and compares them. |
| `hw-probe button` | Whether the push button on GPIO17 reads single, double and long presses as you mean them, with live output as you press. It measures contact bounce, press lengths and double-press gaps, and suggests the agent's button timings. |
| `hw-probe mmwave` | What the LD2410 presence sensor's OUT pin says as you leave, walk in, sit still and leave again, and with `--uart` the energy in each of its distance gates. It shows noisy gates and the useful range for placing and tuning the sensor, and suggests the agent's `presence.hold_ms`. |
| `hw-probe ld2420` | The LD2420 radar over its serial port: the baud rate and firmware it has, the frame layouts it sends in energy mode, the live distance and a bar for each of its 16 gates as you walk about, and an empty-room baseline. It suggests per-gate arrive and stay thresholds for the agent's zones, and checks the size of a gate. |
| `hw-probe presence` | The agent's presence chain run live, with no agent set up: the OUT pin, an LD2410 and an LD2420 as inputs, each debounced and combined by the fusion mode you choose, with a live line for every confirmed change. With `--record FILE` it writes the evidence and the fused answers as JSON lines, to replay off the Pi with `wallcal-agent replay` and another config's settings. |
| `hw-probe light` | The VEML7700 or BH1750's lux readings: its noise, whether it responds to light, the levels in your room by day, evening and night, and how many readings the agent would publish. It suggests a darkness threshold for auto brightness, and can log readings over a whole night to a CSV file. |
| `hw-probe camera` | What a USB webcam costs the Pi for the presence camera: the camera's modes and the frame rate and CPU of each, what the motion detector costs per frame, whether it triggers falsely in an empty view and its lighting guard and blindness work, and how long a person detector model takes with onnxruntime and OpenCV. With `--with-render` it repeats the timings while Chromium draws the photo frame, the display's real load. |

## Getting it onto the Pi

Clone the repo on the Pi:

```sh
git clone --depth 1 https://github.com/kallb123/wall-display.git
cd wall-display/tools/hw-probe
```

or copy the folder from your computer. The sensor probes also need `pi-agent/src`, so copy that too if you don't clone (keep the layout: `wall-display/tools/hw-probe` and `wall-display/pi-agent/src`). Bring `kiosk/chromium-flags.conf` too if the kiosk isn't installed, so `render` can use the kiosk's flags:

```sh
ssh <username>@wallcal-pi.local mkdir -p wall-display/tools wall-display/kiosk
scp -r tools/hw-probe <username>@wallcal-pi.local:wall-display/tools/
scp kiosk/chromium-flags.conf <username>@wallcal-pi.local:wall-display/kiosk/
ssh <username>@wallcal-pi.local mkdir -p wall-display/pi-agent
scp -r pi-agent/src <username>@wallcal-pi.local:wall-display/pi-agent/
```

Install what the probes drive. Raspberry Pi OS Bookworm calls Chromium `chromium-browser`, and newer images call it `chromium`:

```sh
sudo apt install cec-utils ddcutil wlr-randr wlopm labwc chromium-browser
```

`render --video` also needs `ffmpeg` (`sudo apt install ffmpeg`), to make its test clips.

The sensor probes use the same Python libraries as the Pi agent, from apt rather than pip:

```sh
sudo apt install python3-gpiozero python3-lgpio python3-serial python3-smbus2
```

Then give your user access to the CEC, I²C, GPIO and serial devices, and log out and back in:

```sh
sudo usermod -aG video,i2c,gpio,dialout "$USER"
```

If the Pi agent is installed and running, stop it before a sensor probe (`sudo systemctl stop wallcal-agent`): it holds the button's and the presence sensor's pins and the serial port while it runs. Start it again afterwards.

DDC/CI needs the `i2c-dev` module. If `screen` says there are no `/dev/i2c-*` devices, run `sudo modprobe i2c-dev` and add a line `i2c-dev` to `/etc/modules-load.d/i2c-dev.conf` to keep it after a reboot.

Run the probes as yourself, not with `sudo`: the HDMI output steps and `render` need your own Wayland session, which `root` can't see.

## Screen probe

```sh
./hw-probe screen
```

Sit where you can see the monitor. The probe sends a command, then asks what happened ("Did the monitor go to standby? [y/n]"). When it wakes the screen it says "Press Enter when the picture is back" and times how long you take, so press Enter as soon as you see the picture. It puts everything back as it found it, even if you press Ctrl-C part way: the monitor is woken, the output switched back on and the brightness restored.

It has three parts:

- **CEC**: finds the CEC adapter (`cec-client -l`) and scans the bus for the monitor. It asks for its power state, sends `standby`, then `on` and `as` (which makes the Pi the active source so the monitor switches back to its input). It also checks whether the power state the monitor reports follows what it really did. Then it offers the casting checks (you can answer `n` to skip them), which answer two questions for the Pi agent. You need the monitor's remote, or a phone to cast from.
  - It watches the CEC bus for `--watch-seconds` (`cec-client -m`, stopped by `timeout`) while you switch the monitor to one of its own apps, or cast to it (YouTube, Google Cast, AirPlay), and leave it showing. It records whether the monitor announced the switch: Active Source (0x82), Routing Change (0x80), Set Stream Path (0x86) or Inactive Source (0x9D), sent from the monitor's address. If it did, the Pi agent can publish `pi/screen/input`. If it said nothing (`not seen`), it can't.
  - Then it sends `as` and asks whether the Pi's picture came back. If it did, the agent's `screen.cec.take_input` is useful: after every `on`, and for Show the wall, the monitor comes back to the wall. If not, set `screen.cec.take_input: false`.
- **HDMI output**: switches the Pi's HDMI output off in the compositor (`wlopm`, or `wlr-randr`). It waits `--off-seconds` and asks whether the monitor went into standby by itself rather than just showing "no signal". Then it switches the output back on and times the picture's return. This part needs a Wayland compositor running as your user. On a kiosk Pi, SSH in as the kiosk user while the kiosk is up.
- **DDC/CI**: finds the monitor with `ddcutil detect`, reads the brightness (VCP code 0x10), moves it by 30, reads it back, asks whether the picture changed, then restores it.

Without a person at the screen (`--no-prompt`, or input that isn't a terminal) the steps that need someone watching are skipped.

| Option | Meaning |
|---|---|
| `--only LIST`, `--skip LIST` | Run only, or leave out, some of `cec`, `output` and `ddc` (comma-separated). |
| `--cec-device N` | The monitor's CEC logical address. Default 0, the TV. |
| `--cec-port PATH` | The CEC adapter, such as `/dev/cec1`. The Pi 4 and 5 have one per HDMI port. Default: `cec-client`'s first. |
| `--output NAME` | The Wayland output to switch, such as `HDMI-A-1`. Default: the first enabled one. |
| `--wayland-display PATH` | The compositor's socket, such as `/run/user/1000/wayland-0`. Default: `$WAYLAND_DISPLAY`, then the first socket in `/run/user/<your uid>`. |
| `--off-seconds N` | How long the output stays off before the standby question. Default 15. |
| `--wake-timeout N` | How long to wait for the picture to come back. Default 60. |
| `--watch-seconds N` | How long to watch the CEC bus while you switch the monitor to an app or a cast. Default 30. |

The last line, `Recommended back end`, is the Pi agent's `screen.backend` to use (see [pi-agent/README.md](../../pi-agent/README.md)):

- `cec` if CEC standby and wake both worked.
- Otherwise `output` if switching the HDMI output off put the monitor into standby and it came back.
- Otherwise `black`, which always works.

If DDC/CI brightness works, so does the backlog's DDC/CI backlight item.

## Render probe

```sh
./hw-probe render
```

It serves a static benchmark page from this folder on `127.0.0.1` and opens it in Chromium with exactly the kiosk's flags. The flags come from `--flags`, else the installed `/etc/wallcal-kiosk/chromium-flags.conf` (plus your `.local.conf`), else the repo's `kiosk/chromium-flags.conf`. It also uses a throwaway profile. The page has a 2560×1440 stage, scaled to fit the screen like the display page. On a portrait screen (one rotated 90 or 270) it uses the display's portrait stage, 1440×2560, with the month in one column as the display draws it. It:

1. Loads the bundled Caprasimo and Figtree fonts and checks that each one loaded.
2. Draws an OKLCH colour and a `color-mix(in oklch, …)` onto a canvas and checks the pixels. An sRGB mix would give a different grey, so this proves the mix happens in OKLCH.
3. Reads which GPU WebGL is using.
4. Draws four photo-like JPEGs the size of the stage, or uses yours with `--photos DIR`.
5. Shows a dense October 2026 month in the Soft style for `--month-seconds`: side panel, ticking clock, 35 tiles of bars and timed rows, colour mixes, soft shadows and a veil.
6. Runs the photo frame for `--seconds`, as the app's photo view does: the next photo is decoded off screen, then faded in over the old one, with the slow drift on.

Throughout, it counts the frame time of every `requestAnimationFrame` and works out how many frames were dropped. While it runs, `hw-probe` samples the memory (PSS) of every Chromium process it started, found by their throwaway profile, since a compositor such as `labwc` starts Chromium apart from itself. If it finds none, the `Memory` check says so and names the Chromium processes it did see. The whole run takes about a minute and a half with the defaults.

For a clean baseline, nothing else should be drawing. On a kiosk Pi, switch the kiosk off and log in on the Pi's own keyboard:

```sh
sudo touch /etc/wallcal-kiosk/disabled
sudo systemctl restart getty@tty1
# then, on the Pi's console:
cd wall-display/tools/hw-probe && ./hw-probe render
```

With no compositor running, `render` starts its own: `cage` if it is installed, otherwise `labwc`. A compositor can only start from the Pi's console, not over SSH. Before it does, it checks that no kiosk launcher (`wallcal-kiosk`) is still running from the kiosk's last session. A leftover one would open the real display over the benchmark as soon as the new compositor starts, so the probe stops and gives the `kill` command. Run that, then run the probe again. Afterwards, bring the kiosk back with `sudo rm /etc/wallcal-kiosk/disabled && sudo systemctl restart getty@tty1`.

A compositor the probe starts gets the kiosk's mode and rotation, as the kiosk's launcher gives its own. The probe reads them from `WALLCAL_MODE` and `WALLCAL_ROTATE` in `/etc/wallcal-kiosk/kiosk.conf` (or the file named by `WALLCAL_KIOSK_CONF`). Without this, the run would be at the monitor's preferred mode, often 2160p, and unrotated, which is not what the wall shows. As in the launcher, the compositor first runs a small helper (`python3 -m hw_probe.resolution`) that sets both in one `wlr-randr` call and then starts Chromium. It also selects the kiosk's invisible cursor theme (`XCURSOR_THEME=wallcal-blank`, if `setup.sh` installed it), so no pointer is drawn over the benchmark. The `Mode and rotation` check says what was set and where it came from. It fails if the monitor doesn't list the mode, or `wlr-randr` showed something else afterwards. `--mode` and `--rotate` override the config, for example `--mode auto --rotate 0` for the monitor's own mode, unrotated. With no kiosk config and no options, the screen is left as the compositor starts it.

You can also run it over SSH as the kiosk user while the kiosk is up: it then opens in the kiosk's compositor. The kiosk's own Chromium keeps running alongside it, though, and the report says so (`Other Chromium`), so treat those numbers as worse than a clean run.

Use the same mode on both Pis (the kiosk's `setup.sh --mode`, which a compositor the probe starts takes too, or the probe's own `--mode`), and run each one a few times: the first run after a boot is often slower. A compositor that is already running (the kiosk's) keeps the mode and rotation it has, so `--mode` and `--rotate` are refused there.

| Option | Meaning |
|---|---|
| `--seconds N` | How long to measure the photo frame. Default 60. |
| `--month-seconds N` | How long to measure the month grid. Default 20. |
| `--warmup N` | Warm-up before measuring, also used to find the refresh rate. Default 5. |
| `--fade-seconds X` | The crossfade's length. Default 1.5, as in the app. |
| `--photo-interval N` | Seconds between photos. Default 6. |
| `--no-drift` | Turn off the slow pan and zoom on the photos (the display's `motion` setting). |
| `--photos DIR` | Use the `.jpg`, `.jpeg`, `.png` and `.webp` files in DIR (at least two) instead of the drawn ones. Use 2560×1440 photos to match what the server sends. |
| `--browser PATH` | The Chromium to run. Default: `chromium`, then `chromium-browser`. |
| `--flags FILE` | The Chromium flags file. Default: the kiosk's, as above. |
| `--compositor auto\|existing\|cage\|labwc` | `existing` uses a running compositor only. `cage` and `labwc` always start that one. `auto` (the default) uses a running one if there is one, otherwise starts one. |
| `--wayland-display PATH` | The running compositor's socket. Default: as for `screen`. |
| `--mode MODE` | The screen mode for a compositor the probe starts: `kiosk` (the default, the kiosk config's `WALLCAL_MODE`), `auto` (the monitor's own), or a resolution such as `1440p` or `2560x1440@60`. |
| `--rotate DEGREES` | The screen rotation for a compositor the probe starts: `kiosk` (the default, the kiosk config's `WALLCAL_ROTATE`), `0`, `90`, `180` or `270`. |
| `--rotate-by LIST` | How that rotation is done: `output` (the default, `wlr-randr --transform`, as the kiosk does), `page` (the output left unrotated, and the page turns itself with CSS), or `output,page` to run both and compare them. See [Comparing rotations](#comparing-rotations---rotate-by). |
| `--extra-flags=STRING` | Extra Chromium flags, as one quoted string, added after the kiosk's. Write it with `=`, as in `--extra-flags='--use-gl=egl'`, because a value that starts with `--` would otherwise be read as an option. Handy for trying a flag before you put it in the kiosk's flags. See [Video playback](#video-playback---video). Works without `--video` too. |
| `--no-launch` | Don't start Chromium: print the page's URL and wait for any browser to run it. Handy for trying the page on a laptop. |
| `--resolutions LIST` | Run once per screen resolution and compare them. See [Comparing resolutions](#comparing-resolutions---resolutions). |

### Reading the results

- **GPU**: this should name the Pi's GPU (`V3D …`). SwiftShader or llvmpipe means Chromium is drawing in software and every other number will be poor.
- **Frame times**: one row each for the month grid, the photo frame between fades, and the crossfades themselves. A frame is dropped for each refresh that a frame time spans beyond the first, so at 60 Hz a 50 ms frame counts as two dropped. "% of refreshes" is the share of the screen's refreshes in that phase that showed no new frame.
- **Pass or fail**: the month grid passes with at most 1% of refreshes dropped, and the crossfades with at most 2%. These are rough lines for "smooth enough", not specs: the numbers are what matter when you compare the Pi 4 and the Pi 5. PR 4.2's check of the real photo frame is made against the crossfade row (see [kiosk/README.md](../../kiosk/README.md#checking-photo-frame-performance-on-the-pi)).
- **Memory**: the peak and final PSS of each kind of Chromium process (browser, GPU, renderer and so on), the page's JavaScript heap, and the lowest `MemAvailable` during the run. The CPU temperature before and after, and `vcgencmd get_throttled`, show whether the Pi slowed itself down to keep cool.

### Comparing resolutions (`--resolutions`)

```sh
./hw-probe render --resolutions 1080p,1440p,2160p
```

This runs the benchmark once per resolution, one after another, so you can see what each costs on the same Pi and monitor. Before each run it switches the HDMI output to that mode with `wlr-randr`, the way the kiosk's `--mode` does, and waits a few seconds for the monitor to settle. Each run is a whole render probe run (month grid, then photo frame) in a fresh Chromium, so three resolutions take about three times as long.

Each item in the list is `720p`, `1080p`, `1440p`, `2160p` (or `4k`), or `WIDTHxHEIGHT`. Add `@RATE` to ask for a refresh rate, as in `2160p@30` or `1920x1080@50`. Without one, the probe picks the monitor's mode of that size whose rate is closest to the current mode's, so every resolution is measured at the same refresh rate where the monitor allows it. A resolution the monitor doesn't list is skipped, and the check names the sizes it does list.

Where the mode is switched depends on the compositor:

- **A running compositor** (SSH in as the kiosk user while the kiosk is up): the probe switches the output itself and puts the original mode back at the end, even if you press Ctrl-C. If that fails, the `Mode restored` check gives the `wlr-randr` command to run. The kiosk's own Chromium is redrawn at each resolution too, and its work counts against the numbers, as in any run alongside the kiosk.
- **A compositor the probe starts** (`cage` or `labwc`, from the Pi's console): `wlr-randr` can only reach it from inside, so the compositor first runs a small helper (`python3 -m hw_probe.resolution`) that switches the mode and then starts Chromium. It also sets the kiosk's rotation (or `--rotate`), so a portrait wall is measured portrait. The list gives the modes, so `--mode` is refused here. The compositor stops after each run, so there is nothing to put back. `cage` may not let `wlr-randr` change the mode (see the kiosk README), in which case use `labwc`.

`wlr-randr` must be installed (`sudo apt install wlr-randr`; the kiosk's `setup.sh` installs it). `--resolutions` works with the month grid and photo frame only, not with `--video` or `--no-launch`. Every other render option applies to each run.

#### Reading the results

- **Resolutions compared**: one row per resolution, with the mode that was set, the screen the page saw in device pixels, the month grid's and the crossfades' dropped refreshes, the photo frame's mean frame rate, the crossfades' p95 and worst frame times, Chromium's peak memory and the lowest `MemAvailable`. "Result" is `fail` if any check for that resolution failed.
- **Checks**: the GPU, font and colour checks appear once. Then each resolution has its own checks, named after it: `1080p: Mode`, `1080p: Page ran`, `1080p: Month grid smoothness` and so on, judged as in a single run. `Mode` fails if the page saw a different screen size from the mode that was set (a rotated screen counts as the same size).
- **Tables and notes**: each resolution's frame time and memory tables, and its heap and photo decode notes, named after it.
- The runs are one after another, so the Pi is warmer for the later ones. Check the temperature and `Throttled` facts, and if two rows are close, run again with the list in another order.
- On a Pi 4, 2160p at 60 Hz needs `hdmi_enable_4kp60=1` in `/boot/firmware/config.txt`. Without it the Pi lists 2160p modes up to 30 Hz only, and the probe picks the closest of those.

### Comparing rotations (`--rotate-by`)

```sh
./hw-probe render --compositor labwc --rotate-by output,page
```

A portrait wall can be turned two ways. The kiosk turns the output with `wlr-randr --transform`, so the compositor has to turn every frame before it goes to the screen, because the Pi's display hardware can't rotate by 90 or 270 degrees. Or the output can stay unrotated, and the page turns its portrait stage with a CSS transform, so Chromium turns it while it draws anyway. This runs the benchmark once each way, at the same mode, and compares them, to see whether the second is cheaper.

- **`output`**: the compositor gets the kiosk's rotation (or `--rotate`), as in any run.
- **`page`**: the compositor's output is made sure to be unrotated. The page gets the rotation in its config and draws the 1440×2560 stage turned onto the landscape screen: `rotate(90deg)` for a `--transform` of 270, and `rotate(270deg)` for 90. That is the same picture on the panel, checked against `labwc`. If it shows upside down on your monitor, the cost is the same; tell us and use the other `--rotate`.

Both need a compositor the probe starts (from the Pi's console), and a rotation of 90 or 270 from the kiosk config or `--rotate`: the kiosk's own compositor keeps its rotation, so `--rotate-by page` is refused there. Combine it with `--resolutions` to compare both ways at each resolution, as in `--resolutions 1080p,1440p --rotate-by output,page` (four runs). The report is as for `--resolutions`, with a "Runs compared" table and each run's checks named after it, such as `1440p, page rotation: Crossfade smoothness`.

`--rotate-by page` alone also works for a single run, and with `--video`, so the video probe can be run once each way. Comparing both in one run is for the month grid and photo frame only.

### Video playback (`--video`)

```sh
./hw-probe render --video
```

This answers how tall a video the Pi's Chromium can play, for the app's `photos.video.max_height`. It replaces the month grid and the photo frame with video. It uses the same server, the same Chromium with the kiosk's flags, the same compositor and the same memory sampling. Step by step:

1. **ffmpeg.** It checks that `ffmpeg` is installed and has the `libx264` encoder (and `libx265` if HEVC is on). Then it makes any test clips that are missing: a moving test pattern with a little noise, 12 seconds at 30 fps, no sound, as H.264 High in an MP4 (the kind of file the app will serve). It keeps them in the clip cache (`--clip-dir`) and reuses them on later runs. Nothing is committed to the repo.
2. **Set-up.** The page checks the fonts, the colours and the GPU as usual, prepares the photos, and shows the first photo with the pill on top. It warms up there for `--warmup` seconds to find the refresh rate.
3. **Each clip, in turn.**
   - **Alone**: the clip fills the stage at once and plays once to its end.
   - **Crossfade**: a photo is on show, the clip is loaded off screen, then it plays and fades in over the photo. It keeps playing, then the photo fades back in over the end of it. The pill stays on top the whole time, as it will in the app.
   - Then the video is released, and the page rests for a second before the next clip.
4. **Drift.** For one clip (the H.264 one at 1080p, or the nearest below), it plays again alone with the slow photo drift on the video. This answers whether ambient motion is cheap enough to keep on a video. `--no-drift` skips it.

By default it makes clips at 720p, 1080p, 1440p and 2160p, in H.264, and adds HEVC on a Pi 5. The stage is 2560×1440 (1440×2560 on a portrait screen), so 2160p is more than the stage can show. It is there to see how far the Pi can go.

**How long it takes.** The first run makes the clips, which takes minutes on a Pi, and 2160p is the slowest (it says so before each one). Later runs reuse them. Then each clip is played about twice (alone and crossfade) plus a few seconds to load, so a full run is several minutes. Without `--video`, nothing here applies and `ffmpeg` isn't needed.

`--seconds`, `--month-seconds` and `--photo-interval` don't apply to `--video`. `--photos`, `--no-drift`, `--no-launch` and the other render options work as before.

| Option | Meaning |
|---|---|
| `--video` | Play test clips instead of the month grid and the photo frame. |
| `--video-heights LIST` | Clip heights, comma-separated, each an even number from 144 to 2160. The width is 16:9. Default `720,1080,1440,2160`. |
| `--video-codecs LIST` | `h264`, `hevc` or both. Default `auto`: `h264`, plus `hevc` on a Pi 5. |
| `--clip-seconds N` | How long each clip is. Default 12, at least 4. |
| `--video-fps N` | The clips' frame rate, 1 to 60. Default 30. |
| `--clip-dir DIR` | Where the clips are kept and reused. Default `$XDG_CACHE_HOME/hw-probe/clips`, else `~/.cache/hw-probe/clips`. |
| `--extra-flags=STRING` | Extra Chromium flags, as above. Use it to try a hardware-decoding flag. |

#### Reading the results

- **One check per clip**, named like `H.264 1080p`. It passes if the decoder keeps up: played alone, the clip has at most 1% of its frames dropped, at most 3% of the frames that should have shown missed, and no stalls; and it plays through its crossfade to the end without stalling. Frames dropped while the clip fades in and out over a photo are not held against the decoder, since the same fade between two photos drops frames with no video at all; the detail then says "keeps up, but the fades to and from it are not smooth".
- **Fades over video**: the refreshes dropped during the fades to and from the clips that keep up. It passes with at most 2% for every clip, as the render probe's crossfade check does. The detail gives the numbers, the system and Chromium CPU, and "hardware decoding" if Chromium says it is using it. A H.264 clip that can't play fails. An HEVC clip that can't play is skipped ("this Chromium can't play HEVC"), since the app only needs H.264.
- **Video playback** table, one row for each clip and phase: the bitrate (Mbps), the video's frames and how many the decoder dropped, "Missed %" (frames that should have shown and didn't), the page's dropped % (for a crossfade, during the fades), the worst frame time, how long the first frame took to start, the system's CPU %, Chromium's CPU % (of one core, so it can pass 100) and its peak memory. A "-" means it couldn't be measured. A clip that failed to load gets one row with the error.
- **Ambient motion on video**: the drift run judged like the alone run. It is skipped if there was none.
- **Suggested max_height**: the tallest H.264 clip that kept up, and the `photos.video.max_height` to use. It is capped at the screen's short side in device pixels (its height in landscape, its width in portrait, times its pixel ratio), because `max_height` is a clip's short side and a taller clip would only be scaled down. If taller clips also kept up, a note says so. If no H.264 clip kept up, the check fails. A note gives the YAML to use once the app reads it:

  ```yaml
  photos:
    video:
      max_height: 1080
  ```

- **Hardware decoding**: a note for each codec lists the heights that Chromium reported as power efficient, which usually means hardware decoding. On a Pi 4, an H.264 clip up to 1080p that isn't power efficient is probably decoding in software. Try your Chromium's hardware-decoding flag with `--extra-flags` (for example `./hw-probe render --video --extra-flags='--enable-features=<feature>'`; which feature depends on the Chromium build, so check its release notes) and compare the runs. A flag that helps goes in `/etc/wallcal-kiosk/chromium-flags.local.conf`. The Pi 5 has no H.264 decoder, so it decodes in software, and the table shows whether that keeps up.
- **Feature flags are merged.** Chromium only honours the last `--enable-features=` and the last `--disable-features=` on the command line. So the probe adds your `--extra-flags` values to the kiosk's lists rather than adding a second one, and the report shows the flags that ran. The report also says how many CPU cores there are.

## Button probe

```sh
./hw-probe button
```

Run it on the Pi with the button wired between GPIO17 and ground. It runs the Pi agent's own code (its GPIO input and its gesture detector, from `pi-agent/src` in this repo), so the timings that feel right here are the timings the agent will use. Stop the agent first (`sudo systemctl stop wallcal-agent`), because it holds the button's pin while it runs. It needs the GPIO libraries from apt: `sudo apt install python3-gpiozero python3-lgpio`, and your user in the `gpio` group.

It does three things:

1. **Opens the pin** like the agent does (internal pull-up, so a press reads low). If that fails, the check says why, and gives the `apt` line when a library is missing.
2. **Guided steps**: it asks you to press once, double-press, and press and hold, waiting up to `--step-timeout` for each. A step passes if exactly the expected gesture came. If it did not, the detail says what came instead, with how long each press was held and the gap between them, which usually shows which timing to change. A step where nothing happens is skipped.
3. **Free watch**: for `--seconds`, or until you press Enter, press the button however you like. Every confirmed press (`down 112 ms`) and every gesture (`-> double`) is printed as it happens.

With no one at the terminal (`--no-prompt`, or input that isn't a terminal) the guided steps are skipped and only the free watch runs, so `--no-prompt --seconds 120` records whatever the button gets in two minutes.

| Option | Meaning |
|---|---|
| `--pin N` | The BCM GPIO number. Default 17. |
| `--bounce-ms MS` | The debounce time to run the detector with. Default 30. |
| `--double-ms MS` | The longest gap that still makes a double press. Default 400. |
| `--long-ms MS` | How long a press is held to count as long. Default 1000. |
| `--seconds N` | How long the free watch lasts. Default 60. 0 skips it. |
| `--step-timeout N` | How long to wait for each guided press. Default 15. |

The three timing options take the agent's own defaults and accept the ranges its config accepts (bounce 0 to 200, double 100 to 2000, long 300 to 10000). Try a setting by passing it here, for example `./hw-probe button --double-ms 600`, and see whether your presses are read as you meant them.

### Reading the results

All the edges from the guided steps and the free watch are analysed together, whatever settings were in use, so one run can tune all three timings. Two tables are printed (and written to the report):

- **Presses**: how many short presses, holds (presses of 0.6 s or more), gaps between presses (under 1 s) and bounces (a level shorter than 50 ms) were seen, with the shortest, median and longest of each.
- **Timings**: for each setting, the value used and a suggestion.
  - `bounce_ms`: twice the longest bounce seen, rounded up to 10 ms, and at least 10. A clean button gets 10. Needs at least three presses.
  - `double_press_ms`: one and a half times the longest gap between two presses that were meant as a double, rounded up to 50 ms. A longer window makes every single press wait that much longer before it is reported, so make the double presses you want to allow, and no slower.
  - `long_press_ms`: halfway between twice the longest short press and the shortest hold, so an ordinary press is never long. Needs short presses and at least one hold.

Where there is not enough to go on the table says so ("not enough presses", "no double presses recorded") instead of guessing. Do a few of each kind of press and run it again.

A note gives the block to use, with the settings that could not be suggested left as they were used. Put it in the Pi agent's `/etc/wallcal-agent/config.yaml` and restart the agent:

```yaml
button:
  pin: 17
  bounce_ms: 10
  double_press_ms: 300
  long_press_ms: 850
```

If the free watch shows no presses at all, the wiring is the first thing to check: the button goes between the GPIO and ground, with nothing else on the pin.

## mmWave probe

```sh
./hw-probe mmwave
./hw-probe mmwave --uart
```

Wire the LD2410's OUT pin to GPIO27 (physical pin 13) and read it as the agent does. For `--uart`, also connect the sensor's TX to GPIO15 (pin 10) and its RX to GPIO14 (pin 8), and in `sudo raspi-config` (Interface Options, Serial Port) turn the serial port on but the login console off. Stop the Pi agent first if it is running: it holds the same pin and port. Your user needs to be in the `gpio` group, and in `dialout` for the serial port. The probe reuses the agent's own code (`GpioPresence`, the LD2410 parser and `PresenceFilter` from `pi-agent/src`), so what it measures is what the agent will see.

Steps (each `--step-seconds` long, after you press Enter; skipped when no one is at the terminal):

1. **Empty room**: leave the sensor's view. Passes if the sensor read "nobody" for the second half of the step.
2. **Walking**: walk towards the display. Passes if the sensor saw you, and says how many seconds that took.
3. **Still**: sit or stand where you usually would. Passes if the sensor kept seeing you; otherwise it counts the dropouts and the longest one.
4. **Clear time**: leave again and press Enter as you go. Reports how long the sensor took to say "nobody" (compare it with the sensor's own no-one time).

Then a free watch runs until you press Enter or `--seconds` pass. It prints every change of the OUT pin with its time and, with `--uart`, one line a second with the moving and still targets (distance and energy).

With `--uart` the probe first waits for frames, then reads the sensor's firmware and settings and switches engineering mode on (that is what makes the sensor send the energy of every gate). While the sensor is in configuration mode it stops sending reports, which is expected. When the probe ends, even on Ctrl-C, it switches engineering mode off and leaves configuration mode again. It never changes the sensor's range or sensitivities. If engineering mode will not switch on, the probe carries on with basic frames, without the gate table.

| Option | Meaning |
|---|---|
| `--pin N` | BCM GPIO of the OUT pin. Default 27. |
| `--no-pin` | The OUT pin is not wired: use the serial frames for presence (needs `--uart`). |
| `--uart` | Also read the serial frames, for the gate energies. |
| `--device PATH` | The serial port. Default `/dev/serial0`. |
| `--baud N` | The serial speed, one of the agent's allowed rates. Default 256000. |
| `--hold-ms N` | The agent's `presence.hold_ms`, which flickers are counted against. Default 500. |
| `--step-seconds N` | How long each guided step lasts. Default 20. |
| `--seconds N` | How long the free watch lasts. Default 120. |

**Reading the results.** A flicker is a reading that flipped back sooner than `--hold-ms`: the agent's presence filter drops those, and the summary says how many confirmed changes the agent would have seen. If the Still step had dropouts longer than the hold, a note suggests a larger `presence.hold_ms`; put it in the agent's `/etc/wallcal-agent/config.yaml`:

```yaml
presence:
  hold_ms: 1500
```

A longer hold hides dropouts but delays turning the screen on and off by as much.

The **Gate energies** table (with `--uart`) has one row per distance gate, each 0.75 m deep at the sensor's factory resolution: the distance it covers, the moving and still thresholds the sensor is set to (the energy, 0 to 100, a gate must reach to count), and the highest energy seen in the empty room (moving / still), while walking (moving) and while sitting still (still). Read it like this:

- A gate whose empty-room energy reached its threshold is a noise source (a fan, a curtain, a reflection). The notes list them: raise that gate's threshold, or lower the maximum gate if it is farther than anyone needs to be seen.
- The notes also give the farthest gate where you were seen. If you were seen far beyond where people will be, lower the maximum gate; if the energy while walking or sitting stays below the thresholds, lower them for the gates where you were, or move the sensor nearer.

The sensor is tuned in the maker's HLKRadarTool app (over Bluetooth or a USB-serial adapter), not by this probe or the agent. Change a setting there, then run the probe again to see the effect.

## LD2420 probe

```sh
./hw-probe ld2420
./hw-probe ld2420 --baud 115200 --gate-metres 0.7
```

The LD2420 is read over its serial port, in energy mode, where it sends the distance to whoever it sees and the energy in each of its 16 distance gates, several times a second. The agent's LD2420 input will use those (presence plan §3), so this probe is where the real sensor's frames are checked before that parser is finished. What it finds goes in `docs/hardware-findings.md`.

**Before you start.** Wire the sensor: its **3V3 pin to the Pi's 3.3 V (pin 1 or 17), not 5 V** (unlike the LD2410, the LD2420 is a 3.3 V part, and 5 V can destroy it), GND to GND, OT2 (its TX) to GPIO15 (pin 10) and RX to GPIO14 (pin 8). The probe asks you to confirm the 3.3 V wiring first, and stops without opening the port if you say no. Then, in `sudo raspi-config` (Interface Options, Serial Port), turn the serial port on but the login console off, and make sure your user is in the `dialout` group. Stop the Pi agent first if it is running: it uses the same port. The probe uses the agent's serial code (`pi-agent/src`), and the frame parser in `hw_probe/ld2420_protocol.py`, which has no dependency on the probe so that the agent can lift it as it is.

What it does, in order:

1. **Baud rate.** With `--baud auto` (the default) it opens the port at 115200, 256000, 57600, 230400, 460800 and 9600 in turn, sends "enable configuration" twice at each, and takes the first rate at which the sensor answers (or sends an energy frame or a line of text, which also shows the rate is right). A rate that gives only noise is let go.
2. **Firmware and settings.** It reads the firmware version, the output mode the sensor was in, and the sensor's own gate range, timeout and thresholds. A command that gets no answer is a failed check and the probe carries on.
3. **Energy mode.** It switches the sensor to energy mode and waits up to 3 seconds for energy frames. If none arrive but the sensor sends text lines (`ON`, `OFF`, `Range 123`), it carries on with those, without gate energies.
4. **Guided steps** (each after you press Enter, skipped when no one is at the terminal): **Empty room** (`--baseline-seconds`: leave the sensor's view and stay out; the first few seconds are not counted), **Walking** (`--step-seconds`: walk slowly towards the sensor and away again; it reports the nearest and farthest distance seen) and **Still** (`--step-seconds`: sit or stand where you usually would; it counts the dropouts).
5. **Free watch.** Until Enter or `--seconds`, a line a second such as `ON   2.10 m   ▁▂[▅█▇]▃▁  3 gates over`: whether it sees someone, the distance, and a character for each gate on a log scale (blank for no energy up to a full block at 65535). A run of gates in square brackets has reached the sensor's own move threshold.

When it ends, even on Ctrl-C, it puts the sensor's output mode back to what it was (to normal, the factory setting, if it could not be read). **It never writes the sensor's thresholds**: the command that does is not in the code. While the sensor is in configuration mode it sends no frames, which is expected.

| Option | Meaning |
|---|---|
| `--device PATH` | The serial port. Default `/dev/serial0`. |
| `--baud auto\|N` | The serial speed, or `auto` to try the likely ones. Default `auto`. |
| `--baseline-seconds N` | How long the empty-room step lasts. Default 30. |
| `--step-seconds N` | How long the walking and sitting steps last. Default 20. |
| `--seconds N` | How long the free watch lasts. Default 120. |
| `--gate-metres M` | How deep one gate is, to label the tables. Default 0.7. |
| `--margin X` | How far above the empty-room peak the suggested stay threshold is. Default 1.25. |

**Reading the results.**

- **Frames seen** has a row for each kind of frame that arrived: its kind (an energy frame, a reply to a command named by its command word, a text line, or an unknown frame), its header, its data length, how many there were and the first one's data in hex. This is the layout to put in `docs/hardware-findings.md`: the datasheet gives an energy frame 35 bytes of data (presence, distance, 16 gates), and a different length means different firmware.
- **Gate energies** has a row for each gate: the distance it covers (from `--gate-metres`), the sensor's own move and still thresholds, the empty-room peak and 95th percentile, the peak while walking and while sitting, and the suggested arrive and stay thresholds. The energies are raw numbers and can reach the tens of thousands. The notes list the gates whose empty-room peak reached the sensor's own move threshold: something there (a fan, a curtain, a reflection) can make the sensor see someone.
- **Gate size.** The probe takes each frame with someone there and one clearly strongest gate, and divides the reported distance by the middle of that gate (gate + 0.5). The median is the metres per gate the sensor's readings imply. If it does not agree with `--gate-metres` (within a quarter), a note says so and gives the figure; run again with it so that the table's distances are right, and give the agent's zones the same.
- **Suggested thresholds.** For each gate, stay is the empty-room peak times `--margin`, rounded up to two significant figures and at least one above the peak (so an empty room never holds a gate on). Arrive is 1.5 times stay, rounded up the same way. The gap is the hysteresis that keeps someone sitting still from flickering out: they arrive on a strong reading and stay on a weaker one. The sensor's own thresholds are not used, because the agent applies these instead of them. Both are capped at 65535, the most the sensor can report and the agent's config accepts; a gate that was that loud in the empty room cannot make anyone arrive, and a note names it (leave it out of the zone with `min_m` and `max_m`, or find what in the room is that loud). A note gives the numbers as a line for the agent's config, under the radar input (`thresholds: {arrive: [...], stay: [...]}`); the agent reads `thresholds` under an `ld2420_uart` input. On a Pi running the agent, `wallcal-agent calibrate ld2420` does this same empty-room step with the agent's own set-up (see [`pi-agent/README.md`](../../pi-agent/README.md)). Take the empty-room step in the room as it is when it is quiet and as it is when the fan is on, and take the higher of the two.

The sensor's own thresholds are tuned in the maker's app, not by this probe or the agent.

## Presence probe

```sh
./hw-probe presence --ld2420 --record evening.jsonl
./hw-probe presence --gpio --ld2420 /dev/ttyUSB0 --mode confirm --minutes 120 --record evening.jsonl
```

This runs the whole presence chain the way the agent does, for a Pi that has no agent set up (no config file, no MQTT, no PyYAML). Each input you name is started with the agent's own code, its readings go into the agent's fusion, and a loop ticks the fusion when it is due. A line is printed each time an input's own filter confirms a change and each time the fused answer changes, with the time, the input, the distance if it has one, and the fusion's reason. Stop it with Enter or Ctrl-C (or let `--minutes` run out): the inputs are stopped, the recording is ended and closed, and the summary is written. Ctrl-C is not an error here, so you always get the summary and a complete file.

```
  Running gpio, ld2420 for 1 min. Press Enter to stop (Ctrl-C works too).
  18:02:11  ld2420   someone there 2.1 m
  18:02:11  FUSED    someone there ld2420 at 2.1 m
  18:40:02  ld2420   nobody
  18:40:02  FUSED    nobody        ld2420 clear
```

| Option | What it does |
|---|---|
| `--gpio [PIN]` | Reads the sensor's OUT pin on this BCM GPIO, as input `gpio`. With no number, 27 (the agent's default). |
| `--ld2410 [DEVICE]` | Reads an LD2410 over its serial port, as input `ld2410`. With no device, `/dev/serial0`. `--ld2410-baud N` sets its speed (default 256000). |
| `--ld2420 [DEVICE]` | Reads an LD2420 over its serial port, as input `ld2420`, with the agent's factory thresholds. With no device, `/dev/serial0`. `--ld2420-baud N` sets its speed (default `auto`, which tries the likely ones). |
| `--min-m M`, `--max-m M` | The LD2420's zone: only someone between these distances counts. Defaults 0 and 11.2. |
| `--hold-ms N` | Each input's presence hold, as the agent's `hold_ms`. Default 500. |
| `--mode any\|confirm\|score` | How the inputs are combined, as the agent's `presence.fusion.mode`. Default `any`. With one input the mode changes nothing. |
| `--minutes N` | How long to run. Default: until you press Enter or Ctrl-C. |
| `--record FILE` | Writes the recording to this file. It is **appended** to, so one file can hold several runs (each is a segment that replay handles on its own). |

At least one of `--gpio`, `--ld2410` and `--ld2420` is needed, each at most once. Stop the Pi agent first if it is running: it uses the same pins and ports. **With no terminal** (input is not a terminal, or `--no-prompt`) there is nothing to press Enter on, so `--minutes` is required and the probe stops with a failed check if it is missing. The camera is not offered, because it needs the vision service: to record it along with the other inputs, run the agent with `--record-presence FILE`.

**The recording** is the agent's own format (JSON lines, numbers only, no images): a `start` record with the inputs and fusion settings, then every reading, every fused change and a `stop`. The LD2420 reports about ten times a second, so an evening is a few megabytes at most. Copy the file to a laptop and run `wallcal-agent replay evening.jsonl --config your-config.yaml --rename ld2420=radar` to see when the fused answer would have changed with that config's holds, roles, weights and fusion settings, and how that differs from what was recorded (see [`pi-agent/README.md`](../../pi-agent/README.md)). Replay re-runs the filters and the fusion, but it can't change what a sensor itself reported, so the LD2420's zone and thresholds are fixed by the recording: record again to try those.

**Reading the results.**

- **Inputs** has a row for each input: how many readings it gave, how long its own confirmed state said someone was there, how many times that state changed, and how long it was not working (unplugged, or silent). An input with no readings at all fails the probe: check its wiring, port and speed.
- **Fused answer** gives how many times the combined answer changed and how much of the run someone was there.
- **Recording** says how many records were written and the size of the file, or fails if writing stopped part-way (a full disk).

## Light probe

```sh
./hw-probe light
```

Reads the light sensor (a VEML7700 or a BH1750) with the Pi agent's own sensor code, and asks the agent's own reporter which readings it would publish, so the settings you choose here behave the same in the agent. It finds the sensor, reads it at a steady interval, and tells you how noisy it is, whether it sees light at all, and where the line between "dark" and "evening" falls in your room.

**Before you start.** Switch I²C on (`sudo raspi-config`, Interface Options, I2C, then reboot) and wire the sensor: VIN to 3.3 V (pin 1), GND to GND (pin 6), SDA to GPIO2 (pin 3), SCL to GPIO3 (pin 5). `i2cdetect -y 1` (from the `i2c-tools` package) should show `10` for a VEML7700, or `23` (`5c` with the ADDR pin high) for a BH1750. You need the `smbus2` library (`sudo apt install python3-smbus2`) and to be in the `i2c` group. If something is missing, the probe says so and gives the command. Like the other sensor probes it needs the repo's `pi-agent/src` next to `tools/hw-probe`.

The steps:

1. **Sensor.** `/dev/i2c-<bus>` must exist. With `--chip auto` the probe tries the VEML7700 at 0x10, then the BH1750 at 0x23 and 0x5c, and the first that answers wins ("VEML7700 at 0x10 on bus 1, 143.2 lx"). If none does, it fails and lists each error.
2. **Noise.** Ten readings in steady light: their median and how far they spread.
3. **Guided steps** (only with someone at the terminal; otherwise they are skipped). Each one asks you to set the room up, waits for Enter, and reads for `--step-seconds`. In order: leave the room as it is (the baseline), cover the sensor with a finger, the lights as they are in the evening, the room dark as at night, and the room as bright as it gets. Covering the sensor passes "Responds to light" when the reading falls below half the baseline, or below 1 lx.
4. **Free watch.** Reads until you press Enter or `--seconds` have passed. With someone at the terminal every reading is printed, with "published" beside the ones the agent would send. Without anyone, only the published ones are printed (a day-long log would otherwise be a line a second).

Waving a hand over the sensor, switching a lamp, or opening the curtains during the free watch shows how the agent's change settings react.

| Option | Meaning |
|---|---|
| `--chip auto\|veml7700\|bh1750` | The chip. Default `auto`. |
| `--bus N` | The I²C bus, `/dev/i2c-N`. Default 1, the one on pins 3 and 5. |
| `--address ADDR` | The chip's address, such as `0x23`. Default: the chip's own (`auto` tries all of them). |
| `--interval-ms N` | Time between readings. Default 1000, the agent's `sample_ms`. |
| `--seconds N` | How long the free watch lasts. Default 60. |
| `--step-seconds N` | How long each guided step reads for. Default 5. |
| `--change-percent N`, `--change-lux N`, `--report-seconds N` | The agent's `light.change_percent`, `change_lux` and `report_seconds`, to count what it would publish. Defaults 10, 0.5 and 30. |
| `--csv PATH` | Adds every reading to this file as `iso_time,seconds,lux` (the header is written once, when the file is new). |

For a night's log, leave it running with nobody at the terminal:

```sh
./hw-probe light --no-prompt --seconds 43200 --csv night.csv --no-report
```

That is twelve hours of readings every second, saved as they are taken, so the file is there even if the run is cut short. Plot it, or look at the minimum and maximum: the darkest the room gets at night, and when the morning light arrives.

**Reading the results.**

- `Noise` is how much the sensor varies in steady light. The agent's `change_lux` should be clear of it (twice the spread or more); the probe notes a larger value if the one used is too small, so flicker in a dark room isn't sent as a change.
- `Would publish` is how many of the watch's readings the agent would send with your change settings. Most of them being published means the settings are passing noise on: raise `change_percent` or `change_lux`. A steady room should publish little more than the heartbeat (`report_seconds`).
- `Light levels` gives the readings, minimum, median and maximum for each guided condition and for the watch.
- `Darkness threshold` appears when both the dark and evening steps were measured. It is the geometric mean of their medians (the app reads lux on a log scale, as the eye does), rounded to a figure you would write in a config. A pitch-black room reads 0 lx, which the probe counts as 0.1.
- `Responds to light` failing means covering the sensor changed nothing: check the wiring, and that the sensor faces the room rather than the wall.

**Where the settings go.**

- On the Pi, the sensor and the change settings belong in `/etc/wallcal-agent/config.yaml`, under `light:`. The probe prints the block to copy, with the chip, bus, address, your interval as `sample_ms` (the agent reads no faster than every 200 ms) and the change settings. The `chip`, `bus` and `address` keys, the sensor's own, are in [pi-agent/config.example.yaml](../../pi-agent/config.example.yaml), and `sensors.light: true` turns it on.
- The darkness threshold goes in the app's `config.yaml` as `policies.auto_brightness.night_below_lux` (see [config.example.yaml](../../config.example.yaml)). Below it the room counts as dark and `night_action` applies. If you also set `night_above_lux` (where the room counts as light again), it must be above `night_below_lux`; left out, it is twice that. The `curve` in the same block is separate: it maps lux to brightness. The levels you measured for evening and bright light are a good guide for its points.

## Camera probe

```sh
./hw-probe camera
./hw-probe camera --model ~/models/yolov8n-320.onnx --with-render
```

Measures what the presence camera (see [docs/presence-sensing-plan.md](../../docs/presence-sensing-plan.md) section 4) would cost on this Pi, and whether its motion detector copes with your room. It uses the motion detector and the person detector helpers in `hw_probe/motion.py` and `hw_probe/detector.py`, which PRs P.7 and P.9 have lifted into the agent (the motion detector is now `wallcal_agent/vision/motion.py` and the person detector `wallcal_agent/vision/detector.py`, and the probe keeps its own copies), so the numbers are the agent's own. It needs nothing from `pi-agent/src`.

**Set-up.** Plug in a UVC webcam and put your user in the `video` group (`sudo adduser $USER video`, then log in again). Install the tools from apt:

```sh
sudo apt install v4l-utils python3-opencv python3-numpy
```

Without OpenCV and numpy the probe lists the camera and its modes, fails the "OpenCV" check with that apt line, and stops. `--help` needs neither. A Pi camera module on the CSI connector is not a V4L2 webcam and is not found. The Pi's own codec and ISP devices (`bcm2835-codec`, `rpivid`, `pispbe`), which also show up as `/dev/video*`, are skipped.

**Privacy.** The probe never logs, sends or saves a frame. Frames live in memory only for as long as they are needed (to time the motion detector, and as the picture for the person detector). The one exception is `--snapshot FILE`, which writes a single frame with your `--mask` areas drawn on it so you can check where they fall.

**What it does**, in order:

1. **Finds the camera** with `v4l2-ctl --list-devices` (or `/dev/video*` if that is missing), takes the first webcam that can capture video (or `--device`), and lists its modes with `v4l2-ctl --list-formats-ext` ("Camera modes").
2. **Times each mode** for `--mode-seconds`: a choice of cheap ones (the smallest YUYV at or above 320×240, then 640×480 YUYV, 640×480 MJPG and 1280×720 MJPG, at up to 30 fps), or your `--modes`. The "Capture" table has the size it really got, the frame rate, the time a read takes, the probe's CPU use as a percentage of one core, the time the motion detector takes per frame at that size, and what that costs at `--fps`.
3. **Watches for motion** in the smallest mode that worked, processing `--fps` frames a second. With someone at the terminal there are four guided steps (`--step-seconds` each, started by pressing Enter): **Empty view** (step out of view: it passes if nothing counts as motion), **Walk past** (it passes if motion is seen, and says how soon), **Light** (switch the room light off and on, or open a curtain: it passes if the lighting guard fired) and **Cover** (cover the lens: it passes if the camera is reported blind). Then a free watch for `--motion-seconds`, or until you press Enter, prints a line a second, such as `motion 0.023  moving  luma 112`. Without anyone there the steps are skipped and only the free watch runs. The "Motion" table has each step's frames, peak motion, frames counted as motion, light-guard frames, blind frames and mean brightness.
4. **Times the person detector** for each `--model` (an ONNX file in the YOLOv8 layout), on each runtime (`--runtimes`, default each of onnxruntime and OpenCV that is installed) and size. A model with a fixed input size is timed at that size only; a dynamic one at each of `--sizes`. After three warm-up runs it times `--runs` runs on a real frame, including the letterbox step. The "Person detector" table has the median and 90th percentile, the letterbox time and the best person score on the frame.
5. **With `--with-render`**, starts the render probe as a child (`hw-probe render --no-report --no-prompt`, plus `--render-args`), waits up to `--render-warmup` seconds until it is drawing the photo frame, then repeats steps 2 and 4 (tables marked "render") and samples the whole system's CPU use idle and under render. It stops the child when done, or if you press Ctrl-C, and kills it if it will not stop. If it exits early the probe says so, with the end of its log. Run it as the user that can run the render probe (see [Render probe](#render-probe)).
6. **Snapshot**, if `--snapshot FILE` was given: one frame from the largest mode timed.

| Option | Meaning |
|---|---|
| `--device PATH` | The camera. Default: the first webcam that can capture. |
| `--modes LIST` | Modes to time, such as `640x480@30:YUYV,1280x720@30:MJPG` (`WIDTHxHEIGHT`, then optional `@FPS` and `:FOURCC`). Default: the choice above. |
| `--mode-seconds N` | How long each mode is timed. Default 5. |
| `--motion-seconds N` | How long the free motion watch lasts. Default 60. 0 skips it. |
| `--step-seconds N` | How long each guided step lasts. Default 10. |
| `--fps N` | The motion detector's processing rate. Default 5, the plan's `motion.fps`. |
| `--mask POLYGON` | An area to ignore, as fractions of the frame from the top left: `"0.7,0 1,0 1,0.45 0.7,0.45"`. Repeat it for more areas. |
| `--model PATH` | An ONNX person detector to time. Repeat it for more models. |
| `--runtimes LIST` | `onnxruntime`, `opencv` or both. Default: each that is installed. |
| `--sizes LIST` | Input sizes to time dynamic models at. Default `256,320`. |
| `--runs N` | Timed detector runs, after three warm-up runs. Default 20. |
| `--threads N` | Threads for the person detector. Default 2. OpenCV's thread count is global, so it also applies to the motion detector in that run. |
| `--with-render` | Repeat the timings under the render probe's load. |
| `--render-args STR` | Extra options for the render probe, such as `'--photos ~/photos'`. |
| `--render-warmup N` | How long to wait for the render probe to start measuring. Default 90. |
| `--snapshot FILE` | Write one frame, with the mask drawn on it, to this file. |

**Person detector models.** The repo ships none and the probe never downloads one. Export YOLOv8n or YOLO11n to ONNX at 320 (Ultralytics: the code and weights are AGPL-3.0, so whether that suits you is your call) or use YOLOX-Nano (Apache-2.0). Only the YOLOv8 output layout (`[1, 4 + classes, N]`) is read for the best person score; other models are timed and show "n/a". onnxruntime is not in apt for Bookworm. To use it without touching the system Python, in a virtual environment that can still see the apt packages:

```sh
python3 -m venv --system-site-packages ~/hwp-venv
~/hwp-venv/bin/pip install onnxruntime
~/hwp-venv/bin/python hw-probe camera --model ~/models/yolov8n-320.onnx
```

**Reading the results.**

- Capture CPU includes OpenCV turning the camera's format into BGR, which the agent may avoid, so read it as an upper bound. The plan expects the motion detector to cost well under 5 % of one Pi 4 core at 5 fps, and the first note of each pass says whether it did.
- A camera that gives 15 fps in a mode where it lists 30 usually has too little light (it lengthens the exposure) or a USB bandwidth limit. YUYV at 640×480 is the cheapest to process; MJPG costs a JPEG decode per frame.
- Detector runs: the notes work out how many runs a minute fit in 10 % of a core (the plan's gate allows at most 30 a minute), for the fastest model and runtime. Compare a Pi 4 with a Pi 5, and idle with under render.
- A failing **Empty view** step means something in view moves (a window, a screen, a curtain, a fan). Use `--snapshot` to see the view, hide it with `--mask`, and run again. The mask goes into the agent's config later, and a note gives the `motion:` block (`fps` and the mask) as it will be written.
- A failing **Light** step usually means the change was too small or too slow. A failing **Cover** step can mean the camera's auto exposure brightens the dark scene, or the lens was not fully covered: it needs the picture below a mean brightness of 25 (of 255) for 3 seconds.

## The report

Each run adds a section at the end of `hardware-findings.md` in the current folder (change it with `--report PATH`, or leave it out with `--no-report`). A section holds the Pi's model, OS, kernel and memory, then each check and its result, then any tables. Copy the file to `docs/hardware-findings.md` in the repo and commit it. Or, from a clone on the Pi, write to it directly:

```sh
./hw-probe screen --report ../../docs/hardware-findings.md
```

The sensor probes' suggested settings are notes at the end of their sections, so they land in the report too.

The exit status is 0 when no check failed, 1 when one did, 2 for a bad option, and 130 when stopped with Ctrl-C (which writes no report).

## Development

The screen and render probes use only the standard library. The sensor probes import the Pi agent's code from `../../pi-agent/src` (see `hw_probe/agent_code.py`), which loads its hardware libraries only when a sensor is opened. The camera probe also needs numpy and OpenCV (apt `python3-numpy` and `python3-opencv`, or pip `numpy` and `opencv-python-headless`), which it imports only when it runs, so the other probes and `hw-probe camera --help` work without them. The tests need pytest, PyYAML (to check that the probes' default timings match the agent's config defaults), gpiozero (one button test drives gpiozero's mock pins through the agent's real GPIO code), and numpy and OpenCV for the camera tests, which are skipped without them. The tests that run the person detector on a real ONNX model are skipped unless onnxruntime and onnx are installed. Lint uses Ruff (the version pinned in CI):

```sh
cd tools/hw-probe
pip install pytest ruff==0.17.3 pyyaml gpiozero numpy opencv-python-headless
ruff check . && ruff format --check .
pytest
```

The tests fake every command, GPIO pin, serial port, light sensor, camera and render child, so they run anywhere. One test opens the benchmark page in headless Chromium and checks what it posts back. It looks for a browser in `$HW_PROBE_TEST_CHROMIUM`, Playwright's download folder, `google-chrome` or `chromium`, and is skipped if none is found.

The fonts in `hw_probe/render/fonts/` are the Latin subsets from `@fontsource/caprasimo` and `@fontsource/figtree` (the packages the app bundles), under the SIL Open Font License (`OFL-*.txt` beside them). The page's colours are copied from `calendar-app/app/assets/tokens.css` and the light theme in `calendar-app/app/utils/themes.ts`. If those change, update the page too.
