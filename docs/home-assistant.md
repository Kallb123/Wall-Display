# Home Assistant

The app talks to Home Assistant (HA) over MQTT. It publishes MQTT discovery configs, so HA creates a "Wall Calendar" device for each display with no YAML. The device has a layout select, a screen switch, a brightness slider, a message box and more, which you can use on dashboards and in automations. The design is in [architecture §7.4](architecture.md).

You need:

- An MQTT broker that both the app and HA connect to (see Broker setup below).
- The broker set in the app: on the settings page under **Settings > System > MQTT broker**.

The connections (Home Assistant on the Home Assistant tab, MQTT and the PIN on the System tab) take effect when you save them, with no restart: the MQTT connections, and everything that reads Home Assistant (weather, the next alarm, kitchen timers, tiles, triggers, the monitor and Home Assistant calendars), connect again with the new settings. Tokens and passwords are write-only there: the page says whether one is set, never what it is. A `WALLCAL_SECRET_<NAME>` variable still overrides what the page saves, and the page says so.

Optional: the Home Assistant connection (**Settings > Home Assistant > Connection**: HA's address and a long-lived access token, made under your profile in HA, Security, Long-lived access tokens) lets the app read calendars from HA (`homeassistant` calendar sources) a weather entity ([Weather](#weather) below) and the next alarm for the night view ([Next alarm](#next-alarm) below), and values for the wall's tiles ([Tiles](#tiles) below). That uses HA's REST API and has nothing to do with MQTT. The same block lets the wall listen for things happening in HA, such as the doorbell ringing, and show a camera when they do ([Doorbell camera](#doorbell-camera) below), over HA's WebSocket API.

Each feature below is set up on the settings page. The YAML beside each is the same settings as the config names them (the `homeassistant` block is the connection), for a `config.yaml` written before the first start or imported on the Backup card; [`config.example.yaml`](../config.example.yaml) has them all.

## Broker setup

Pick one broker. Both are set the same way in the app, on **Settings > System > MQTT broker**: only the address and the login differ.

| | Mosquitto from this repo | HA Mosquitto add-on |
|---|---|---|
| Runs on | The home server, next to the app | The HA machine |
| Login | None by default, optional password file | Required |
| Button and presence while HA is down | Keep working | Stop |
| Extra setup | Point HA's MQTT integration at it | Add a user for the app |

Choose the first if you want the wall's button and presence to keep working when HA is down ([architecture §10](architecture.md)). Choose the add-on if you already run it and don't want another container.

### Option A: Mosquitto on the home server

Start the broker with the compose `mqtt` profile:

```sh
docker compose --profile mqtt up -d
```

In the app, on **Settings > System > MQTT broker**, set the address to `mqtt://mosquitto:1883` (the compose service's name) and save. The app connects at once.

In HA, go to Settings → Devices & services → Add integration → MQTT. Set the broker to the server's IP address and the port to 1883. Leave the username and password empty.

The broker allows anonymous connections, so keep port 1883 on your home network. [`mosquitto/config/mosquitto.conf`](../mosquitto/config/mosquitto.conf) explains how to switch to a password file. If you do, the app, HA and the Pi agent all need the login. In the app, add the username and password on the same MQTT card. The password is write-only there: the page says whether one is set, never what it is.

### Option B: the HA Mosquitto add-on

Install the Mosquitto broker add-on and start it. HA discovers it and offers to set up the MQTT integration (Settings → Devices & services). Accept.

The add-on refuses anonymous logins, so the app needs an account:

- Either create an HA user (Settings → People → Users), for example `wallcal`. It can be a local-only, non-admin user. The add-on accepts HA users.
- Or add a login in the add-on's `logins` option.

In the app, on **Settings > System > MQTT broker**, set the address to `mqtt://homeassistant.local:1883` (or HA's IP address), the username and the password, and save. The app connects at once.

Leave the compose `mqtt` profile off.

### Check it works

Watch the topics. With option A:

```sh
docker compose exec mosquitto mosquitto_sub -t 'wallcal/#' -v
```

With option B, run `mosquitto_sub` from any machine that has it, adding `-h <host> -u <user> -P <password>`. You should see `wallcal/<display id>/availability online` and the retained `…/state` topics. To see the discovery configs:

```sh
mosquitto_sub -t 'homeassistant/+/wallcal_hallway/#' -v
```

Other places to look:

- The header of `/settings` shows the MQTT and HA status. Its Displays tab shows each display's MQTT link.
- `docker compose logs -f calendar-app` shows connection errors. The app keeps retrying in the background, waiting longer each time, up to a minute.

## The device

Each display becomes one HA device. It is called "Wall Calendar" when the config has one display, and "Wall Calendar Hallway" (the display's name) when it has several.

The entities use names relative to the device, so HA normally generates the IDs below. With several displays the device name is part of the ID, for example `select.wall_calendar_hallway_view`. If an ID differs from the table (you renamed it, or a clash added `_2`), look it up under Settings → Devices & services → MQTT → the device.

| Name | Entity ID | What it does |
|---|---|---|
| Layout | `select.wall_calendar_layout` | The layout on the wall. Its options are the pre-made layouts (`Month`, `Agenda`, `Week`, `Day parts`, `Week and photo`, `Photo frame`, `Night`) and then the ones you made on the settings page's Layouts tab (or the remote's Edit layouts), by name. Choosing one switches the wall to it. The options follow your layouts as they are added, renamed and deleted. If one of yours already had a pre-made one's name, it keeps it, and the pre-made one is listed as `Month (pre-made)`. An automation can also publish a layout's name or id to `wallcal/<display>/layout/set`. |
| View | `select.wall_calendar_view` | The older way to pick a pre-made layout, for automations that already use it. A new Home Assistant starts with it disabled, because Layout does the same. Its options are `month`, `week`, `week_parts` (week by part of day), `week_photo` (week with a photo pane), `agenda`, `photo`, `night`, `custom` (the layout of your own last chosen, or the first by name) or `next`. `next` steps through your own layouts too, after the pre-made ones with a calendar. |
| Month shown | `sensor.wall_calendar_month_shown` | The month the month view shows, as `YYYY-MM`. |
| Previous month, Next month, This month | `button.wall_calendar_previous_month`, `button.wall_calendar_next_month`, `button.wall_calendar_this_month` | Move the dates on the wall a month on, a month back or to now, whatever view is up: the month view, a week, the agenda or a layout's days. On the photo frame or night, which have no dates, they switch to the month view. |
| Week shown | `sensor.wall_calendar_week_shown` | The first day of the week the week view shows, as `YYYY-MM-DD`. |
| Previous week, Next week, This week | `button.wall_calendar_previous_week`, `button.wall_calendar_next_week`, `button.wall_calendar_this_week` | The same by a week. The month view, which can't move by a week, moves a month. On the photo frame or night they switch to the week view. |
| Screen | `switch.wall_calendar_screen` | Screen on or off. |
| Photo source | `select.wall_calendar_photo_source` | Which source the photo frame uses: `immich`, `google`, `local` (the local folder) or `unsplash`. Config category. A source that isn't set up in the config is still listed, because HA can't hide options; choosing one makes the wall use the first source that is set up instead (Immich, then the folder, then Unsplash). A layout's or a schedule step's own `photo_feed` comes before this choice. `google` is accepted but not built yet, so it is never set up. |
| Brightness | `number.wall_calendar_brightness` | A 0–100 % slider. It dims the page with an overlay. It is not the panel's backlight. |
| Auto presence | `switch.wall_calendar_auto_presence` | Turns the built-in presence policy on or off. Config category. Turn it off when a Home Assistant automation takes over the screen, so the two don't fight (see [Presence, driven by an automation](#presence-driven-by-an-automation-needs-the-pi-agent)). |
| Auto brightness | `switch.wall_calendar_auto_brightness` | Turns the built-in brightness policy on or off. Config category. Turn it off when a Home Assistant automation sets the brightness, so the two don't fight (see [Brightness, driven by an automation](#brightness-driven-by-an-automation-needs-the-pi-agent)). |
| Schedule | `select.wall_calendar_schedule` | Which schedule from the library (the settings page's Schedules) the wall runs, by name, or `None` for no schedule. The options follow the library as schedules are added, renamed and deleted. An automation can also publish a schedule's id or name to `wallcal/<display>/schedule/set`. Choosing one ends any pause (see [Schedules, driven by automations](#schedules-driven-by-automations)). |
| Schedule paused | `switch.wall_calendar_schedule_paused` | On while the schedule is paused: by hand (someone changed the view) or for the night (auto brightness's night view). Turning it on pauses the schedule until its next entry; turning it off resumes it, and the wall goes to the step due now. |
| Next step | `button.wall_calendar_next_step` | Moves the schedule's playlist on to its next step now. The steps after it keep their lengths from there. Does nothing outside a playlist entry. |
| Schedule step | `sensor.wall_calendar_schedule_step` | What the schedule shows now: a layout (a pre-made one as the View select names it, your own by its name, and a scene step by the scene's name), `Paused`, `Screen off`, or empty in a gap or with no schedule. |
| Schedule override | `sensor.wall_calendar_schedule_override` | The name of the date override in charge of the schedule now (such as `Christmas Day`), or empty when the week's own entries are, in a gap, or with no schedule. An automation can react to a special day this way. |
| Message | `text.wall_calendar_message` | Shows a banner on the wall (up to 200 characters). Text only: no icon, and no time limit, so it stays until cleared. Clear the box to remove it. The box empties by itself when the message runs out or is cleared elsewhere. |
| Next photo | `button.wall_calendar_next_photo` | Shows the next photo at once and starts the wait for the one after it again, so a skip is never followed straight away by a scheduled change. Does nothing visible unless the wall is on the `photo` or `week_photo` view, or a custom layout with a photo pane. |
| Refresh calendars | `button.wall_calendar_refresh_calendars` | Syncs every calendar now. |
| Show the wall | `button.wall_calendar_show_the_wall` | Switches the monitor back to the Pi's input, after a cast to the monitor or one of its own apps. It changes nothing else on the wall. The app sends it to the Pi agent, so it needs MQTT and the agent (with the `cec` screen back end, it sends HDMI CEC Active Source; with the others it does nothing). A display with a `monitor` block (PR C.1a) does it through the monitor's own `media_player` entity instead, with `media_player.select_source`, and needs no agent for it. The camera a doorbell trigger puts up does the same, so it shows even if the monitor was on an app. The physical button can do it too, with `button.single`, `button.double` or `button.long` set to `show_wall`. |
| Showing the wall | `binary_sensor.wall_calendar_showing_the_wall` | On when the monitor is showing the Pi's input, off when it has switched to one of its own apps or a cast. Unknown until something says: the Pi agent reports it only where the monitor announces switching away on the CEC bus (the Pi agent's `pi/screen/input`, not published yet), or, for a display with a `monitor` block and `track_input`, the monitor's entity in Home Assistant, from its `source`. |
| Shared photo | `binary_sensor.wall_calendar_shared_photo` | On while photos shared to the wall hold it, off otherwise. An automation can also publish `OFF`, or a JSON list of shared photo ids (as `GET /api/shared` lists them) to `wallcal/<display>/shared/set` to end the share or put stored photos back on the wall, for example `{"photos": ["<id>"], "minutes": 30}`. Uploading a picture is not possible over MQTT. |
| Last sync | `sensor.wall_calendar_last_sync` | When a sync last succeeded (a timestamp, diagnostic). Unknown until the first successful sync. |
| Special day | `sensor.wall_calendar_special_day` | The name of today's special day, or empty when there is none. If two fall on one date, it is the one that comes first by precedence (a one-off before a yearly one, then the most recently edited). Unknown until the app has worked out today's special days. The sensor has a `person` attribute: the name of the person that day is linked to on the settings page, or `null` when there is no special day or it is linked to nobody. In a template, that is `state_attr('sensor.wall_calendar_special_day', 'person')`. |

All of them show as unavailable while the app is offline. They follow the app's `availability` topic and its last will.

To show a message with an icon or a time limit, publish to the overlay topic yourself. See the bins reminder variant below.

### The Pi device

The Pi agent (see [`pi-agent/`](../pi-agent/README.md)) publishes a second device, "Wall Calendar Pi", the same way. It is only there when the agent runs on the Pi and has `mqtt.discovery` on.

| Name | Entity ID | What it does |
|---|---|---|
| CPU temperature | `sensor.wall_calendar_pi_cpu_temperature` | The Pi's CPU temperature in °C. Diagnostic. |
| Uptime | `sensor.wall_calendar_pi_uptime` | Seconds since the Pi booted. Diagnostic. |
| CPU usage | `sensor.wall_calendar_pi_cpu_usage` | How busy the Pi's processor was over the last minute, in % of all its cores. The whole Pi: the kiosk's browser, the camera and everything else. Diagnostic. The first reading comes a minute after the agent starts. |
| Memory usage | `sensor.wall_calendar_pi_memory_usage` | How much of the Pi's memory is in use, in %. The whole Pi, without the file cache it can take back. Diagnostic. |
| Disk usage | `sensor.wall_calendar_pi_disk_usage` | How full the Pi's disk is, in %. With the overlay file system on, it is the space in RAM where changes are kept until the next reboot, not the SD card. Diagnostic. |
| Disk read speed | `sensor.wall_calendar_pi_disk_read_speed` | How fast the Pi read from its disks over the last minute, in kB/s: the SD card and any NVMe or USB drive together. A lot of reading while memory is nearly full can mean the Pi is short of memory. Diagnostic. |
| Disk write speed | `sensor.wall_calendar_pi_disk_write_speed` | The same for writing. Writing is what wears out an SD card, so a figure that stays high is worth a look. Diagnostic. |
| Estimated power | `sensor.wall_calendar_pi_estimated_power` | Roughly how many watts the Pi is using, averaged over the last minute. Worked out from what a Pi 5's own power chip measures, so without USB devices (such as the webcam) or the monitor; a smart plug gives the true total. Diagnostic. Has no value on a Pi without the [power meter](../pi/power-meter/README.md), or that isn't a Pi 5. |
| Wi-Fi signal | `sensor.wall_calendar_pi_wi_fi_signal` | The Pi's Wi-Fi signal in dBm (about -30 is excellent, -67 good, -80 poor). Diagnostic. Not there on a Pi with no Wi-Fi. |
| Last connected | `sensor.wall_calendar_pi_last_connected` | When the agent last connected to the broker (a timestamp). A Pi whose network drops can't say so while it is down, so this and Reconnects say it afterwards: a time that keeps moving means the connection keeps dropping. Diagnostic. |
| Reconnects | `sensor.wall_calendar_pi_reconnects` | How many times the agent has reconnected since it started (it goes back to 0 when the agent restarts). Its history in HA shows how often the network drops. Diagnostic. |
| Wi-Fi network | `sensor.wall_calendar_pi_wi_fi_network` | The name of the Wi-Fi network the Pi is on, handy with a fallback network or a second band (see "Start again with your own Wi-Fi connections" in [`kiosk/README.md`](../kiosk/README.md)). Diagnostic. Read by the Wi-Fi watchdog, so not there on a Pi without it. |
| Wi-Fi watchdog actions | `sensor.wall_calendar_pi_wi_fi_watchdog_actions` | How many recovery steps the Pi's Wi-Fi watchdog has taken since the Pi booted (see [`pi/wifi-watchdog`](../pi/wifi-watchdog/README.md)). A watchdog reboot starts it from 0 again, as the count is kept in RAM, so a jump in Uptime back to minutes after the count had grown is likely one. Diagnostic. Not there on a Pi without the watchdog. |
| Wi-Fi watchdog last action | `sensor.wall_calendar_pi_wi_fi_watchdog_last_action` | The watchdog's last step since boot: `reconnect`, `restart_networkmanager`, `reload_driver` (the Wi-Fi chip had hung) or `reboot`, and `none` before the first. Diagnostic. Not there on a Pi without the watchdog. |
| Button | `event.wall_calendar_pi_button` | Fires `single`, `double` or `long` for every press of the physical button, whatever the app does with it (see `button:` in the app's config). Only there when `sensors.button` is on in the agent's config; turning it off removes the entity. |
| Presence | `binary_sensor.wall_calendar_pi_presence` | On while the mmWave sensor sees someone (device class occupancy). A change only counts once it has held for `presence.hold_ms` (half a second by default), so a flicker doesn't show. Only there when `sensors.presence` is on in the agent's config; turning it off removes the entity. The app's built-in policy uses the same reading (see `policies.auto_presence`).  With several presence inputs it is the combined answer. |
| Presence detail | `sensor.wall_calendar_pi_presence_detail` | Why the answer is what it is, as a sentence such as `radar at 2.1 m, confirmed by door`. The attributes carry the rest: `mode`, `failed`, and `inputs` with each input's `present`, `healthy`, `blind`, `ghosts` and, for an LD2420, `distance_m`, and for a camera `motion`, `people` (the number of people it counted, or `null`) and `off` (`true` while the camera is switched off or in its `off_hours`). Diagnostic. Only there when `sensors.presence` is on. It goes unavailable if the agent stops reporting for 90 seconds (the agent sends it at least every 30). |
| Presence distance | `sensor.wall_calendar_pi_presence_distance` | How far the nearest person is, in m (device class distance, two decimals). Unknown while nobody is in a zone. Only there when `sensors.presence` is on and an input is an LD2420 (`ld2420_uart`). It is sent when it changes by `presence.distance_report_m` (0.1 m by default) and at most once a second, so it won't draw a smooth line. |
| Presence <input id> | `binary_sensor.wall_calendar_pi_presence_radar` | One for each input, for an input with the `id` `radar`: that input's own answer (device class occupancy). Unknown while it has no reading, has failed or is blind. Diagnostic. Only there when there is more than one input. The entity ID follows the name "Presence radar", and the object ID the agent publishes follows the `id` (`presence_input_radar`). Removing an input from the config leaves its entity in HA until you delete it there. |
| People in view | `sensor.wall_calendar_pi_people_in_view` | How many people the camera sees, a whole number (state class measurement, no unit). Unknown until the camera has counted. Only there when `sensors.presence` is on and a camera input has person detection on (`person.enabled`, with a model file installed; see [Camera](../pi-agent/README.md#camera)). It is sent when the count changes, at most once a second, and is not retained. |
| Camera | `switch.wall_calendar_pi_camera` | Turns the USB camera on or off. Off closes the device, so its light goes out, and the camera counts as "don't know" rather than "nobody", so the radar decides alone. Home Assistant sends the choice on `pi/camera/set` (`ON` or `OFF`, not retained) and the agent keeps it in `/var/lib/wallcal-agent/state.json`, so it survives a restart. The state, on `pi/camera/state` (retained), is the switch and not the camera's `off_hours`, so the switch doesn't flip itself at night. Only there when `sensors.presence` is on and an input is a camera. |
| Illuminance | `sensor.wall_calendar_pi_illuminance` | The light in the room in lx (device class illuminance). It is sent when it changes meaningfully (by 10 % and at least 0.5 lx by default) and at least every `light.report_seconds` (30 by default). Only there when `sensors.light` is on in the agent's config; turning it off removes the entity. The app's built-in policy uses the same reading (see `policies.auto_brightness`). |
| Camera light | `switch.wall_calendar_pi_camera_light` | Whether the camera estimates the room's light (its `light` setting, see [Light from the camera](../pi-agent/README.md#light-from-the-camera)). Turning it on keeps the scale it had. A configuration control. Changing it restarts the agent for a few seconds, as a change from the settings page does (see [Settings from the app](../pi-agent/README.md#settings-from-the-app)). Only there with a camera input, and when the agent can change its settings. |
| Camera light scale | `number.wall_calendar_pi_camera_light_scale` | The camera light's scale, 0.001 to 1000: set it to the lux meter's reading over the Illuminance sensor's, times the scale now. Unknown while the light is off; a value turns it on. A box, not a slider, because each change restarts the agent. A configuration control, there when Camera light is. |
| Offline fallback | `switch.wall_calendar_pi_offline_fallback` | Whether the agent runs the screen itself while the app is down (`fallback.enabled`, see [Offline fallback](../pi-agent/README.md#offline-fallback)). A configuration control. Changing it restarts the agent for a few seconds. Only there when the agent can change its settings. |
| Panel power | `binary_sensor.wall_calendar_pi_panel_power` | Whether the panel is on, as the agent last found it. With the `cec` back end that is what the monitor reports, so it also follows the monitor's own remote; with `output` it is whether the Pi's HDMI output is on; with `black` it is the state the agent was last asked for. Diagnostic. |

All of them show as unavailable while the agent is offline (they follow `wallcal/<display id>/pi/availability`). The two diagnostic sensors also go unavailable if the agent stops reporting for three times its diagnostics interval, and so does the illuminance sensor, for three times `light.report_seconds` (90 seconds by default).

To turn the screen on or off, use the app's `switch.wall_calendar_screen`, not the Pi: the app passes it on to the agent on `pi/screen/set`. The panel power sensor is there to check that the panel really followed.

### How discovery behaves

- The configs are retained, so it makes no difference whether the app or HA starts first.
- When HA starts, it publishes `online` on `homeassistant/status` (the MQTT integration's birth message, on by default). The app answers by publishing the configs again.
- The `/settings` System tab has a "Republish discovery" button for the same job. It sends `POST /api/settings/discovery`, which needs the PIN if one is set.
- If HA's MQTT integration uses a different discovery prefix, set `mqtt.discovery_prefix`. `discovery: false` turns discovery off.
- The topics are `homeassistant/<component>/wallcal_<display id>/<object id>/config`.

## Weather

The wall can show the weather from one of HA's `weather` entities: the current conditions under today's date in the month view, the forecast for each day in the side panel, and a line for today and tomorrow in the agenda. Turn it on under **Settings > Home Assistant > Weather**: pick the entity and how often to read it. Leave it off and none of that is drawn. Which views draw the forecast beside their dates is a display preference (**Weather on dates**, on the Displays tab).

In the config:

```yaml
homeassistant:
  url: http://homeassistant.local:8123
  token: !secret ha_token

weather:
  entity_id: weather.home
  poll_seconds: 600   # default 600; at least 60
```

- **Which entity.** Any `weather.*` entity from a weather integration, such as Met Office, Met.no, OpenWeatherMap or Pirate Weather. Settings → Devices & services → Entities lists them. The Home Assistant connection must be set up too.
- **It needs daily forecasts.** The app asks the entity for its daily forecast with the `weather.get_forecasts` action, which HA 2023.12 and later has. An entity that only offers hourly or twice-daily forecasts is refused by HA (HTTP 400), and the app logs `Home Assistant could not give a daily forecast for "weather.home" (HTTP 400)`. Try the action under Developer tools → Actions to see what your entity gives.
- **The hourly forecast is optional.** The app also asks for the entity's hourly forecast (`type: hourly`), up to the next 48 hours, and the photo frame's **Today's forecast** (a pane option of the photo frame, off by default) is built from it: a condition icon, a temperature and the rain for the morning, noon, afternoon and evening still to come. An entity with no hourly forecast answers HTTP 400, which is not an error: everything else works and that strip is left out. Any other failure of the hourly request fails the poll like the daily one does.
- **Wind.** The forecast's wind speed is shown beside a day's temperatures, and under a part of the day in the photo frame's forecast, when it is above the display's **Show wind above** (Settings > Displays > Look; `wind_above`, empty by default, which never shows it). Beside it is the unit (`wind_unit`): mph, km/h, m/s or knots, which the app converts to from whatever the entity reports, or the entity's own by default. The threshold is in the chosen unit, and changing the unit leaves the number as it is. Wind is optional in HA: an integration that leaves `wind_speed` out of its forecast shows none, and the setting says so. The narrowest places (a day's tile, a week's column) show the number without its unit, and the portrait Soft month's tiles, which hold only an icon, leave it out.
- **How often.** Every `poll_seconds`, 10 minutes by default; the first poll comes a few seconds after the app starts. A failing HA is retried after twice the interval, then four times, up to an hour, and the last good weather is kept meanwhile. A failure is logged once, not at every poll, and never contains the URL or the token. The **Refresh calendars** button, the `refresh` command and `POST /api/refresh` fetch the weather again too.
- **What shows when.** The current temperature and condition are hidden once they are three hours old, so a wall that has lost the app doesn't claim it is sunny. Forecast days are hidden when HA gave none for that date. A condition the app has no name for (anything outside HA's list) shows no icon.
- **Dates and temperatures.** A forecast day is placed on the date it falls on in the config's `timezone`, not UTC. Temperatures are rounded to whole degrees and shown with `°` only: the unit is whatever the entity reports, which follows HA's unit system.
- **To look at it.** `GET /api/weather` answers `{ "weather": … }` (with `hourly`, empty when there is none) with what the displays hold, or `{ "weather": null }` before the first poll or with no `weather` block.

## Next alarm

The night view (the very dim clock) can show the time of your next alarm under the clock, so you can see from bed that it is set. Two settings do it: the entity that holds the alarm, under **Settings > Home Assistant > Next alarm**, and the display's **Night view text** set to the next alarm, in its preferences on the Displays tab (`night_text`). Leave the alarm off, or the night view's text at none or the first event, and no alarm is read.

In the config:

```yaml
homeassistant:
  url: http://homeassistant.local:8123
  token: !secret ha_token

alarm:
  entity_id: sensor.pixel_8_next_alarm
  poll_seconds: 300   # default 300; at least 30

displays:
  - id: bedroom
    name: Bedroom
    night_text: next_alarm   # none (default) | first_event | next_alarm
```

- **Which entity.** Either of these:
  - The phone's **next alarm sensor** from the HA companion app (Settings → Companion app → Manage sensors → Next alarm). It is a sensor called something like `sensor.pixel_8_next_alarm` whose state is the alarm's time, with a timestamp device class. On Android it is enabled in the app's sensor settings; the state is `unknown` or `unavailable` when no alarm is set.
  - An **`input_datetime`** helper that has both a date and a time, such as `input_datetime.next_alarm`, if an automation of yours keeps it up to date. One with only a time has no day, so it counts as no alarm.
- **Only these two kinds.** The entity id must start with `sensor.` or `input_datetime.`, and the Home Assistant connection must be set up, or the settings are refused. So is a display showing the next alarm with no alarm entity set.
- **What shows.** The wall shows an alarm that is still to come and within the next 24 hours, with "Today" or "Tomorrow" in front of the time. An alarm that has passed, or is further away, is left out. With no alarm the line is left out.
- **How often.** Every `poll_seconds`, 5 minutes by default, so an alarm you set on your phone appears on the wall within about that long. A failing HA is retried after twice the interval, then four times, up to an hour, and the last good answer is kept meanwhile. A failure is logged once, with a `[alarm]` prefix, and never contains the URL or the token. The **Refresh calendars** button, the `refresh` command and `POST /api/refresh` read the alarm again too.

## Kitchen timers

The wall can show the countdown timers you have running in Home Assistant, such as "set a timer for ten minutes" said to a Nest speaker. The timers count down on the wall itself, so nothing is sent each second. They are read from HA entities you list under **Settings > Home Assistant > Kitchen timers**, from either of two sources below, each for every display or only some.

In the config:

```yaml
homeassistant:
  url: http://homeassistant.local:8123
  token: !secret ha_token   # an administrator's long-lived access token

timers:
  entities:
    - entity_id: sensor.kitchen_speaker_timers
      displays: [kitchen]   # left out: every display
    - entity_id: timer.pasta
  poll_seconds: 30   # default 30; at least 5
  done_seconds: 60   # default 60; 0 to 600
```

- **Which entities.** `entities` lists at least one, each a `sensor.<speaker>_timers` entity from the Google Home integration or a `timer.*` helper (anything else that has a `timers` list in its attributes in the same format is read too). `displays` limits an entity to some displays; left out, every display shows it. The settings are refused if the Home Assistant connection isn't set up, an entity id is listed twice or isn't written `domain.object_id`, or a display is unknown.
- **How they get to the wall.** The app logs in to HA's WebSocket and subscribes to the state of the listed entities, so a timer appears as soon as HA has it. HA only allows that to an administrator's token, as for [triggers](#doorbell-camera); with another user's token the log says `[timers] Home Assistant refused trigger "timers": Unauthorized` and the timers are still read, but only every `poll_seconds`. Either way the app also polls each entity with `GET /api/states/<entity_id>` every `poll_seconds` (30 by default, so a timer can take up to that long to show), starting a few seconds after the app does. A failing HA is retried after twice the interval, then four times, up to an hour, and the last good timers are kept meanwhile. Problems are logged once, with a `[timers]` prefix, and never contain the URL or the token. The **Refresh calendars** button, the `refresh` command and `POST /api/refresh` read the timers again too.
- **What shows.** Each timer is shown as running (counting down), paused (held at the time left) or ringing (a speaker is going off now). Ringing timers come first, then ones that have finished, then running ones by how soon they end, then paused ones.
- **Done.** A source drops a timer as soon as it is over, so the app can't see it end. If a running timer disappears at its end time (or within 3 seconds before it), the app knows it ran out, and keeps it on the wall as **Done** for `done_seconds` after the end time, then takes it down. One that disappears earlier was cancelled and goes at once, and so does one that was ringing: it was dismissed. `done_seconds: 0` shows no Done at all.

### Source 1: Google Nest speakers

Google gives no official way to read a speaker's timers, but the [ha-google-home](https://github.com/leikoilja/ha-google-home) custom integration does. Install it from HACS and sign in. It adds a `sensor.<speaker>_timers` entity for each speaker, whose attributes list that speaker's timers (with their label, end time and whether they are set, paused or ringing). Put those entities in `timers.entities`.

- It polls the speakers every 15 seconds by default (you can change that in the integration's options), so a timer you set by voice reaches HA, and so the wall, within about that long.
- It can only read timers and delete them. It cannot create one, so you can't start a timer from HA with it.
- It relies on an unofficial local API of the speaker and on a Google account login, so a change on Google's side may break it. If the sensor shows `unavailable`, check its page in HA first: the wall shows no timers for an entity that isn't available.

### Source 2: a `timer` helper

A `timer.*` helper is a countdown that HA keeps itself. Create one under Settings → Devices & services → Helpers → Create helper → Timer, and give it a name such as "Pasta": its entity is `timer.pasta`, and the name is what the wall shows. A running helper counts to its `finishes_at`, and a paused one is held at the time it has left.

The wall only shows a helper; starting one is up to you. For an HA Voice device, an Assist sentence can start it:

```yaml
- alias: Kitchen timer by voice
  triggers:
    - trigger: conversation
      command: "set the kitchen timer for {minutes} minutes"
  actions:
    - action: timer.start
      target:
        entity_id: timer.pasta
      data:
        duration:
          minutes: "{{ trigger.slots.minutes }}"
    - set_conversation_response: "Kitchen timer set for {{ trigger.slots.minutes }} minutes."
```

and when it runs out, an automation can say so on a speaker:

```yaml
- alias: Kitchen timer finished
  triggers:
    - trigger: event
      event_type: timer.finished
      event_data:
        entity_id: timer.pasta
  actions:
    - action: tts.speak
      target:
        entity_id: tts.home_assistant_cloud
      data:
        media_player_entity_id: media_player.kitchen_speaker
        message: "The kitchen timer has finished."
```

Assist's own built-in timers ("set a timer for ten minutes" with no automation) have no entity in HA yet, so the wall can't show them directly. The sentence above is the way round: it starts a helper that the wall does show.

## Tiles

The wall can show a few values from HA as small cards, so it is the house's glance screen as well as its calendar: the outside temperature, the next bin day, the washing machine finishing, a door left open, what is playing in the kitchen. Each tile reads one entity, its state or one of its attributes. Tiles are read only: the wall shows them and never controls anything.

Make them on the settings page, under **Settings > Layouts**, in **Your tiles**, then add a **Tiles** pane to a custom layout above them. The pane draws the tiles that show now, in the order of that list, wrapping onto as many lines as they need and centred. A tile that doesn't show takes no room.

By default the pane draws every tile set up for its display. To show only some, select the Tiles pane in the layout editor, switch off **Every tile** under **Tiles to show**, and tick the ones you want. So a kitchen layout can show the appliances and the hallway's layout the weather and the bins, on the same display. The choice is the layout's, for both orientations. A chosen tile still shows only on the displays it is set for and while its conditions hold, and in the order of your tiles, not the order you ticked them. The list says which layouts picked each tile. Deleting a tile takes it out of the layouts that picked it. If it is the only tile a layout picked, the delete is refused and names the layout, so choose other tiles for that layout first. The tiles need the Home Assistant connection (Settings > Home Assistant); without it they are kept, but nothing reads them and the list says so.

To put some tiles in one place and some in another, such as the song in one corner and the weather in the opposite one, give the layout more than one Tiles pane. Once **Tiles** is on under **Shows**, **Tiles 2** is offered, then **Tiles 3** and **Tiles 4**. Each is a pane of its own: it is moved and sized like any other, picks its own tiles, and has its own cards, size and opacities. A pane left on **Every tile** draws the ones that no other Tiles pane of the layout picked, so a tile isn't shown twice unless you pick it twice. To keep tiles in a corner, raise the pane onto a layer (**Raise**) and move it there: its cards keep to the edges of the wall it touches. As code the panes are the components `tiles`, `tiles_2`, `tiles_3` and `tiles_4`, each with its own entry under `options`.

Each layout also sets how its Tiles pane draws the tiles, under **How the tiles look** in the layout editor, for both orientations:

- **Cards** is what every card is drawn on. **Theme** is the theme's tile colour with its text colours. **Glass** is the dark, blurred glass of the photo frame's overlays, with white text, so tiles over a photo match its pills. The photo pane has the same choice under **Overlays**, so the two can match either way.
- **Size** is how big every card is, on the same scale as the photo frame's overlays, from XXS to XXL. M is the standard size. The label, value and icon all grow or shrink with it.
- **Background** is how opaque the pane's own ground is. It only shows when the pane floats on a layer over other panes. At 0% the ground and its shadow are gone, and only the cards float over the panes below.
- **Foreground** fades everything on the pane, cards and all.
- Each tile the pane draws has a row of its own. Its **size** is the pane's until you pick another. Its **Background** fades its card (and a glass card's blur and shadow with it), and its **Foreground** fades its icon, label and value. So a tile can be a bare value over a photo, or a dim card that stays out of the way.

A tile's own size and opacities belong to the layout, so the same tile can be large on a kitchen layout and small on the hallway's. Deleting a tile takes it out of every layout's styles too.

Each tile has a form with a preview of the card beside it. **Read now** asks HA for the entity's value, so the preview shows what the wall would, the label can be filled from the entity's name, and the attribute box offers the entity's attributes. The tab lists the tiles with the last value the app read for each, and the arrows put them in order. Saving, deleting and reading an entity ask for the remote's PIN when there is one.

- **What it shows.** An entity, such as `sensor.outside_temperature`, and a label. An attribute shows that attribute of the entity in place of its state, such as a media player's `media_title`. **Words for states** maps raw states to friendly words, such as `on` → Running; a state that isn't listed is shown as it is. **Decimal places** rounds a number. The unit after the value is the entity's `unit_of_measurement`, unless the tile gives its own (left empty, it shows none); a tile showing an attribute has no unit unless it gives one. A tile with no value yet, or whose entity is `unavailable` or `unknown`, shows a dash.
- **Second line.** A smaller line under the value, such as the artist under a song. Fill in **Second line** with an attribute of the tile's entity, or name another entity beside it to show that one's state (or an attribute of it). While there is nothing to show, the line isn't drawn. On a tile with a second line, a very long value is cut off. As code it is `detail: { attribute: media_artist }`.
- **Time left.** Switch on **Count down to when it finishes** and the tile shows the time left, such as `42 min` or `1 h 5 min`, in place of the value. It counts down on the wall itself and shows only while there is time left, so it needs no conditions. It works from any of these:
  - A [timer helper](https://www.home-assistant.io/integrations/timer/), such as `timer.washing_machine`, which an automation starts when the machine does. A paused timer says Paused. Switch on the helper's **Restore** option in HA, or a restart of HA clears it.
  - An entity whose state is the time it finishes, as many appliances' own integrations have, or an attribute that is. The time needs a time zone, as HA's timestamp sensors have.
  - An entity whose time is when it **started**: also fill in **Minutes it runs for**. An `input_datetime` helper with both a date and a time works too, for a start or a finish. If a boolean also says whether the machine is running, add it as a State condition (is one of `on`), so the tile goes as soon as the machine stops.

  As code it is `countdown: {}`, or `countdown: { minutes: 90 }` for a start time.
- **How it looks.** An icon from the grid (a thermometer, a washing machine, a bin and so on) or any single emoji. A colour tints the icon, the value and the underline; without one they are the theme's text colour. The size of the whole tile is the layout's (see above).
- **Text.** Under **Text**, the label, the value, the unit and the second line each have a size from XXS to XXL (M is the part's usual size), a weight (**Standard** is the tile's design, or **Regular** or **Bold**) and a **Dimmed** switch. The unit grows and shrinks with the value, and its own size is on top of that. These belong to the tile, so they are the same in every layout. As code it is `text_styles: { label: { size: s, dimmed: true }, value: { weight: bold } }`, with the parts `label`, `value`, `unit` and `detail` (the second line).
- **Underline.** Switch on **Draw a bar that fills up** for a thin bar along the bottom of the tile, a quiet second reading under the first. Give it the entity to follow (the tile's own when left empty), an attribute of it if you want one, and a **Minimum** and **Maximum** in that entity's own unit. The bar is empty at the minimum and below, and full at the maximum and above. So a tile with the solar energy made today can have the solar power now as its underline, with a minimum of 0 and a maximum of what the panels can make, and the bar grows and shrinks through the day. It has the tile's colour. While the entity has no number, such as an inverter that is `unavailable` at night, there is no bar. As code it is `underline: { entity_id: sensor.solar_power, min: 0, max: 4000 }`.
- **When it shows.** A list of conditions, and the tile shows only while every one of them holds; with none it always shows. There are three kinds:
  - **State**: the state is one of the states listed under "Is one of", and none of those under "Is none of" (states separated by commas). One of the two is needed. States are compared exactly as HA writes them, so `off` is not `Off`.
  - **Number range**: the state is a number above "Above" and below "Below", both strictly. One of the two is needed. A state that isn't a number fails it.
  - **Time**: the wall's clock, in the config's time zone, is from "From" up to "Until", on one of the ticked days. Any of them may be left empty. A range that ends earlier than it starts runs over midnight (22:00 to 06:00); the day is today's.

  A state or number condition reads the tile's own entity unless it names another, and can read an attribute. So a "Door open" tile can show only at night, or a "Bins" tile only the evening before collection, or an umbrella only when the rain sensor says so. The time is checked on the wall itself, so a tile comes and goes on time even while the app is out of reach. The preview says when a condition doesn't hold right now.
- **Where it shows.** Every display (and any added later), or only the ones ticked.
- **How the values get to the wall.** As for [kitchen timers](#kitchen-timers): a WebSocket subscription to the entities' state changes when the token is an administrator's (otherwise the log says `[tiles] Home Assistant refused trigger "tiles": Unauthorized`), and a poll of each entity every minute either way. An edit there reaches the walls at once, and a new entity is read straight away. A failing HA is retried after a growing wait, and problems are logged once with a `[tiles]` prefix, never with the URL or the token. Only the state, the unit and the attributes a tile, its second line, its underline or a condition names (and the time a countdown goes by) are sent to the displays and the settings page.
- **When HA is down.** The wall keeps the last known value. Once the app hasn't been able to read an entity for a quarter of an hour its tiles fade and show a small clock by the label, until a fresh value comes. The wall also keeps the last values it had through a reload while the app is out of reach.

There can be up to 48 tiles, each with up to 8 conditions.

### What a speaker is playing

A tile can show the song and the artist playing on one speaker, and disappear when that speaker is quiet. It reads the speaker's own `media_player` entity, so music playing on a phone, in the car or in another room never shows.

1. In HA, the speaker needs a `media_player` entity. For a Google Home or Nest speaker that comes from the [Google Cast](https://www.home-assistant.io/integrations/cast/) integration, which HA usually discovers by itself (**Settings > Devices & services**). It is not the same as the Google Home integration that the kitchen timers use, so a speaker whose timers work may still need it.
2. Play something on the speaker and look at its entity under **Developer tools > States**. Its state should be `playing`, with a `media_title` and usually a `media_artist`.
3. Make a tile with that entity, such as `media_player.kitchen_speaker`, the attribute `media_title`, the second line `media_artist` and the music icon.
4. Under **When it shows**, add a **State** condition and put `playing, buffering` in "Is one of". The entity is briefly `buffering` while something loads. To keep the song up while it is paused, add `paused`.

As code:

```yaml
label: Kitchen
entity_id: media_player.kitchen_speaker
attribute: media_title
detail:
  attribute: media_artist
icon: music
conditions:
  - type: state
    is: [playing, buffering]
```

What the tile says is whatever the app playing tells the speaker, so radio, podcasts and news may give a title with no artist. When the speaker plays as part of a Google speaker group, the Cast integration gives its entity what the group is playing. Music sent to the speaker over Bluetooth may not be reported at all.

## Doorbell camera

The wall can show a camera's live feed over whatever it is showing when something happens in HA, such as the doorbell ringing, then put the view back by itself. The app listens to HA directly, so there is no automation to write in HA and MQTT is not needed. Two cards on **Settings > Home Assistant** do it: **Cameras**, the feeds, and **Triggers**, what to listen for and what to do. A camera's address is write-only there, as it may hold a token.

In the config, the same is two blocks, `cameras` and `triggers`:

```yaml
homeassistant:
  url: http://homeassistant.local:8123
  token: !secret ha_token   # an administrator's long-lived access token

cameras:
  - id: front-door
    name: Front door
    url: http://go2rtc.local:1984/stream.html?src=front_door&mode=webrtc,mse

triggers:
  - id: doorbell
    when:
      entity_id: binary_sensor.front_doorbell
      to: "on"
    displays: [hallway]   # left out: every display
    actions:
      - type: set_camera
        camera: front-door
        seconds: 60
      - type: set_overlay
        overlay: { text: Someone is at the door, icon: bell, ttl: 60 }
```

- **The feed.** The wall's browser loads the camera's `url` itself; the app never touches the video. go2rtc gives several addresses for each stream, all of which work:
  - `stream.html?src=<stream>` is go2rtc's own player, shown in a frame. It plays WebRTC or MSE, which start fastest. `&mode=webrtc,mse` keeps it to those two.
  - `api/stream.mp4?src=<stream>` is a plain MP4 stream, shown in a `<video>`.
  - `api/stream.mjpeg?src=<stream>` is MJPEG, shown in an `<img>`. It uses the most bandwidth but works everywhere.

  `kind` (`page`, `image` or `video`) says which of those a feed is. Left out, it is worked out from the address: `.mp4` and `.webm` are video, `.mjpeg` and pictures are an image, and anything else is a page. The address must be one the Pi can reach (go2rtc listens on port 1984 by default), and since it is sent to the displays it should not hold a password. A wall served over `https://` needs an `https://` feed too, or the browser blocks it. A `video` feed plays muted, as a browser won't start sound by itself; go2rtc's player page decides for itself.
- **What to listen for.** `when` is either a state change or an event:
  - `entity_id` (one, or a list) with optional `from` and `to` (a state or a list of states; quote them, as in `"on"`). A doorbell's `binary_sensor` going `"on"` is the usual one. With neither `from` nor `to`, any change of state counts except to or from `unavailable` and to `unknown`. That is what an [event entity](https://www.home-assistant.io/integrations/event/) needs, such as `event.front_door_ding` from a Ring, Reolink, UniFi Protect or Nest doorbell, whose state is the time of the last ring.
  - `event_type` with optional `event_data`, for an integration that fires an event on HA's bus instead. The event's data must contain everything in `event_data`. Developer tools → Events → Listen to events shows what a press sends.
- **What to do.** `actions` are the commands `POST /api/displays/:id/commands` takes, applied in order to each display in `displays`. `set_camera` shows a camera for `seconds` (5 to 1800, 60 by default). A camera already up is replaced, and its time starts again, so a second ring keeps it there. By default it also wakes a screen that is off and turns it off again when the camera goes (`wake: false` leaves the screen alone); someone turning the screen on or off while it is up leaves the screen as they set it. Any other command works as an action too, such as a message (`set_overlay`), a view (`set_view`) or a custom layout (`set_layout`).
- **Taking it down.** The camera goes by itself after `seconds`. The remote's Cameras section lists every camera, with a Show button to put one on the wall by hand and a Hide button on the one that is up, and `{ "type": "set_camera", "camera": null }` sent to `POST /api/displays/:id/commands` does the same from anywhere else.
- **The connection.** The app logs in to `ws://<homeassistant url>/api/websocket` with the token and subscribes to each trigger with HA's `subscribe_trigger` command, so HA does the matching and sends nothing else. HA only lets an administrator subscribe to triggers: with another user's token, the log says `Home Assistant refused trigger "doorbell": Unauthorized`. If HA goes away (a restart, say) the app connects again after 2 seconds, then 4, and so on up to 5 minutes, and pings every 30 seconds to notice a connection that died quietly. A refused token is tried again every 5 minutes. Problems are logged once with a `[triggers]` prefix, never with the URL or the token, and each ring is logged as `[triggers] "doorbell" fired: …`.
- **Checking it.** Developer tools → States can set the sensor to `on` by hand (Set state), which fires the trigger like a real ring.

To show a camera from an automation of your own instead, for a condition the `when` block can't express, give the trigger an `event_type` of your own and fire that event from the automation:

```yaml
- alias: Wall calendar – doorbell camera, only in the daytime
  triggers:
    - trigger: state
      entity_id: binary_sensor.front_doorbell
      to: "on"
  conditions:
    - condition: time
      after: "07:00:00"
      before: "22:00:00"
  actions:
    - event: wallcal_front_door
```

with `when: { event_type: wallcal_front_door }` in the app's trigger.

## Example automations

These use HA's current syntax (`triggers:`, `trigger:`, `actions:`, `action:`), which needs HA 2024.10 or later. They are a list, ready for `automations.yaml`. To use one in the automation editor instead, choose Edit in YAML and paste it as a single automation, without the leading `- `.

The entity IDs are the ones from the table above.

```yaml
# Morning agenda
- alias: Wall calendar – morning agenda
  triggers:
    - trigger: time
      at: "06:30:00"
  actions:
    - action: select.select_option
      target:
        entity_id: select.wall_calendar_view
      data:
        option: agenda

# Back to the month view
- alias: Wall calendar – back to month view
  triggers:
    - trigger: time
      at: "09:00:00"
  actions:
    - action: select.select_option
      target:
        entity_id: select.wall_calendar_view
      data:
        option: month

# Screen off when everyone leaves
- alias: Wall calendar – off when away
  triggers:
    - trigger: state
      entity_id: zone.home
      to: "0"
  actions:
    - action: switch.turn_off
      target:
        entity_id: switch.wall_calendar_screen

# Bin reminder banner
- alias: Wall calendar – bins reminder
  triggers:
    - trigger: calendar
      event: start
      entity_id: calendar.bin_collection
      offset: "-6:00:00"
  actions:
    - action: text.set_value
      target:
        entity_id: text.wall_calendar_message
      data:
        value: "Bins out tonight: {{ trigger.calendar_event.summary }}"
```

The first automation sets the agenda at 06:30 and the second goes back to the month at 09:00. Adjust the times to suit.

### Photo frame

Setting the Layout select to `Photo frame` puts the wall on the photo frame, and any other layout takes it off. One with a photo pane, such as `Week and photo`, rotates photos just the same. While the wall is on one of them, the app changes the photo every `photos.interval_seconds` (60 by default), whichever source it is using, and **Next photo** changes it at once and starts that wait again. The Photo source select picks where the photos come from. Both need a `photos` block in the app's config (see the README); without one the photo view just says it has no photos.

For example, the photo frame in the evening, when nobody is cooking and the calendar isn't needed, and the month view back in the morning:

```yaml
- alias: Wall calendar – photo frame in the evening
  triggers:
    - trigger: time
      at: "19:30:00"
  conditions:
    - condition: state
      entity_id: switch.wall_calendar_screen
      state: "on"
  actions:
    - action: select.select_option
      target:
        entity_id: select.wall_calendar_photo_source
      data:
        option: immich
    - action: select.select_option
      target:
        entity_id: select.wall_calendar_view
      data:
        option: photo

- alias: Wall calendar – calendar in the morning
  triggers:
    - trigger: time
      at: "06:30:00"
  actions:
    - action: select.select_option
      target:
        entity_id: select.wall_calendar_view
      data:
        option: agenda
```

To skip a photo from a dashboard or a voice command, press `button.wall_calendar_next_photo` (`button.press`). The physical button can do the same, or switch between the photo frame and the last calendar view, with `button.single`, `button.double` or `button.long` set to `next_photo`, `toggle_photo` or `show_wall` in the app's config. A gesture set to `ha` is left to an automation of your own, as in the long press example below.

The bins reminder uses the `calendar.bin_collection` entity from your own HA. Change the entity to whichever calendar you use. The trigger fires six hours before the event starts.

### Bins reminder with an icon and a time limit

The message box can't set an icon or a time limit. To get those, publish JSON straight to the overlay topic with the `mqtt.publish` action:

```yaml
- alias: Wall calendar – bins reminder with icon
  triggers:
    - trigger: calendar
      event: start
      entity_id: calendar.bin_collection
      offset: "-6:00:00"
  actions:
    - action: mqtt.publish
      data:
        topic: wallcal/hallway/overlay/set
        payload: >-
          {{ {'text': 'Bins out tonight: ' ~ trigger.calendar_event.summary,
              'icon': 'trash',
              'ttl': 43200} | to_json }}
```

Use one of the two bins automations, not both. The topic is `wallcal/<display id>/overlay/set`. The fields:

| Field | Meaning |
|---|---|
| `text` | 1–200 characters. Required. |
| `icon` | Up to 50 characters. Optional. |
| `ttl` | Seconds until the message goes, 1–604800 (a week). Left out, it stays until cleared. |

Here `ttl` is 43200 (12 hours), so the banner is gone by the next morning. An empty payload clears the message.

Never set `retain` on this action. The app ignores a retained message on any `…/set` topic, so that the broker doesn't replay it at every reconnect.

Icon names are `trash`, `bell`, `info`, `alert`, `heart`, `gift`, `cake`, `car`, `utensils`, `cart`, `sun`, `umbrella`, `package`, `home`, `party`, `star`, `calendar`, `clock`, `school`, `plane`, `paw`, `phone` and `key`. HA-style names such as `mdi:trash-can` are mapped to these where there is an equivalent. Anything the app doesn't know shows a speech-bubble icon.

### Alert when calendars stop syncing

The app keeps the last good events when a feed fails ([architecture §10](architecture.md)), so the wall looks fine while the data goes stale. This automation tells you when no sync has succeeded for an hour:

```yaml
- alias: Wall calendar – sync stopped
  triggers:
    - trigger: template
      value_template: >-
        {% set last = states('sensor.wall_calendar_last_sync') | as_datetime(none) %}
        {{ last is not none and now() - last > timedelta(hours=1) }}
  actions:
    - action: notify.notify
      data:
        title: Wall calendar
        message: Calendars haven't synced for over an hour. Check the app's logs.
```

Replace `notify.notify` with your own notify service if you use one. The state is unknown until the first sync, and the template copes with that. `now()` makes HA re-check the template every minute. The automation fires once, when the condition becomes true.

### Dim in the evening

```yaml
- alias: Wall calendar – evening dim
  triggers:
    - trigger: time
      at: "21:00:00"
  actions:
    - action: number.set_value
      target:
        entity_id: number.wall_calendar_brightness
      data:
        value: 40
```

### Long press (needs the Pi agent)

This one needs the Pi agent with the button on (`sensors.button` in its config). It uses the Pi's button entity and a scene of your own.

```yaml
- alias: Wall calendar – long press
  # An event entity's state is the timestamp of the last press, so trigger on any
  # state change and check the event type (an attribute trigger would miss repeat long presses).
  triggers:
    - trigger: state
      entity_id: event.wall_calendar_pi_button
  conditions:
    - condition: state
      entity_id: event.wall_calendar_pi_button
      attribute: event_type
      state: long
  actions:
    - action: scene.turn_on
      target:
        entity_id: scene.leaving_home
```

The `event` entity fires for every press, whatever the app does with it. Set `button.long: ha` in the app's config so the app leaves the long press alone and only this automation acts on it.

### Presence, driven by an automation (needs the Pi agent)

The app has its own presence policy (`policies.auto_presence`): presence turns the screen on, and nobody for ten minutes turns it off. To replace it with your own rules, such as only when someone is home, turn the **Auto presence** switch off first, then drive the screen from the Pi's presence sensor. This needs the Pi agent with the presence sensor on (`sensors.presence` in its config).

```yaml
- alias: Wall calendar – screen on when someone is there
  triggers:
    - trigger: state
      entity_id: binary_sensor.wall_calendar_pi_presence
      to: "on"
  actions:
    - action: switch.turn_on
      target:
        entity_id: switch.wall_calendar_screen

- alias: Wall calendar – screen off after 20 minutes of nobody
  triggers:
    - trigger: state
      entity_id: binary_sensor.wall_calendar_pi_presence
      to: "off"
      for: "00:20:00"
  actions:
    - action: switch.turn_off
      target:
        entity_id: switch.wall_calendar_screen
```

The `for:` makes the screen wait 20 minutes after the last movement before it goes off. Add conditions of your own, such as a `person` being home or the time of day. If the Pi agent goes offline the sensor becomes unavailable, which neither trigger matches, so the screen stays as it was.

Leaving the Auto presence switch on as well means both act, and the app turns the screen off after its own wait, which may not be the one you chose.

### Agenda when someone stands close (needs the Pi agent with an LD2420)

An LD2420 radar reports how far away the nearest person is, in metres. This switches the wall to the agenda view while someone has stood within 1 m of it for 5 seconds, so walking past doesn't trigger it. It needs the Pi agent with `sensors.presence` on and an `ld2420_uart` input.

```yaml
- alias: Wall calendar – agenda when someone is close
  triggers:
    - trigger: numeric_state
      entity_id: sensor.wall_calendar_pi_presence_distance
      below: 1
      for: "00:00:05"
  actions:
    - action: select.select_option
      target:
        entity_id: select.wall_calendar_view
      data:
        option: agenda
```

The sensor is unknown while nobody is in a zone, and a numeric trigger doesn't match unknown or unavailable, so nobody close means no trigger. Nothing here puts the view back: add a second automation for that, such as one on `binary_sensor.wall_calendar_pi_presence` going `off` for a few minutes that selects `month`. Publishing `agenda` to `wallcal/<display id>/view/set` with `mqtt.publish` does the same.

### Brightness, driven by an automation (needs the Pi agent)

The app has its own brightness policy (`policies.auto_brightness`): it follows the room's light along a curve, smooths the readings, and can switch to a layout for the dark (the night view, or one you choose on the Displays tab) or turn the screen off when the room is dark. To replace it with your own rules, turn the **Auto brightness** switch off first, then set the brightness from the Pi's illuminance sensor. This needs the Pi agent with the light sensor on (`sensors.light` in its config).

```yaml
- alias: Wall calendar – brightness follows the room
  triggers:
    - trigger: state
      entity_id: sensor.wall_calendar_pi_illuminance
  conditions:
    - condition: template
      value_template: "{{ has_value('sensor.wall_calendar_pi_illuminance') }}"
  actions:
    - action: number.set_value
      target:
        entity_id: number.wall_calendar_brightness
      data:
        value: >-
          {% set lux = states('sensor.wall_calendar_pi_illuminance') | float(0) %}
          {{ [30 + lux * 0.35, 100] | min | round(0) }}
```

This runs a straight line from 30 % in the dark to 100 % at 200 lx. Change the numbers to suit the room. Unlike the built-in policy it doesn't smooth the readings, so a passing shadow dims the wall for a moment. A `filter` sensor (the Filter integration) with the `lowpass` filter on the illuminance sensor gives a smoother one to use instead. If the Pi agent goes offline the sensor becomes unavailable, the condition stops the automation, and the brightness stays as it was.

Leaving the Auto brightness switch on as well means both act, and the app puts its own value back at the next reading.

### Schedules, driven by automations

The app runs its own schedules, kept in a library (`/api/schedules`, and the settings page's Schedules tab): playlists of views for parts of the day (the month for 5 minutes, then the agenda for 2, and round again) and screen-off windows at night. The wall runs one at a time, chosen with the Schedule select. They run on the server and keep running when Home Assistant is down. An automation can choose another schedule, for example a quieter one while the house is empty or on holiday:

```yaml
- alias: Wall calendar – holiday schedule follows the holiday switch
  triggers:
    - trigger: state
      entity_id: input_boolean.on_holiday
  actions:
    - action: select.select_option
      target:
        entity_id: select.wall_calendar_schedule
      data:
        option: "{{ 'Holiday' if is_state('input_boolean.on_holiday', 'on') else 'Every day' }}"
```

Choose `None` to stop running a schedule. The wall then stays as it is. The select is the `set_schedule` command on the HTTP API (`{"type": "set_schedule", "schedule": "<id>"}`, or `null` for none).

Changing the view by hand, from the remote, Home Assistant or the button, pauses the schedule for the display's `resume_after_minutes` (30 by default), and never past the end of the entry in force, so a view chosen in the evening doesn't hold back the screen-off at night. The Schedule paused switch shows the pause and can start or end one. To pause for a set time from an automation, send `pause_schedule` on the HTTP API (`{"type": "pause_schedule", "minutes": 60}`); `resume_schedule` ends it.

To drive the wall from automations instead, choose `None` and use time-triggered automations that set the view:

```yaml
- alias: Wall calendar – agenda in the morning
  triggers:
    - trigger: time
      at: "06:30:00"
  conditions:
    - condition: time
      weekday: [mon, tue, wed, thu, fri]
  actions:
    - action: select.select_option
      target:
        entity_id: select.wall_calendar_view
      data:
        option: agenda
```

An automation sets the view and nothing more. It doesn't go back to the view from before, so add a second one for that.

Earlier versions had a switch for each schedule in the display's YAML config (`switch.wall_calendar_schedule_<name>`). The app copies those schedules into the library once, as one schedule named "<display name> (from config)" that the display then runs, and clears the switches' discovery, so Home Assistant removes them. Update any automation that used them to use the Schedule select.

## Dashboard

### Entities card

```yaml
type: entities
title: Wall calendar
entities:
  - entity: switch.wall_calendar_screen
  - entity: select.wall_calendar_view
  - entity: select.wall_calendar_layout
  - entity: select.wall_calendar_photo_source
  - entity: button.wall_calendar_next_photo
  - entity: sensor.wall_calendar_month_shown
  - type: buttons
    entities:
      - entity: button.wall_calendar_previous_month
        name: Previous
      - entity: button.wall_calendar_this_month
        name: This month
      - entity: button.wall_calendar_next_month
        name: Next
  - entity: number.wall_calendar_brightness
  - entity: text.wall_calendar_message
  - entity: button.wall_calendar_refresh_calendars
  - entity: sensor.wall_calendar_last_sync
```

To add it: Edit dashboard → Add card → Manual, and paste the YAML.

### The remote page in a Webpage card

The phone remote can sit on a dashboard as a Webpage card:

```yaml
type: iframe
url: http://192.168.1.10:8080/remote?id=hallway
aspect_ratio: 200%
```

Use the server's address and the display's `id`. The page is built for a phone, so a tall `aspect_ratio` suits it. Adjust it until nothing scrolls.

To add it in the UI: Edit dashboard → Add card → Webpage, then enter the URL.

To give the remote its own place in the sidebar instead, go to Settings → Dashboards → Add dashboard → Webpage, and enter the same URL.

If `remote.pin` is set, the remote asks for it once and keeps it in that browser's `localStorage`. The HA companion app counts as its own browser, so it asks once too.

### Caveats

- **HTTPS.** If you open HA over HTTPS (Nabu Casa, or a reverse proxy), the browser blocks an `http://` page inside it as mixed content, and the card stays blank. Either serve the app over HTTPS as well, through a proxy of the same kind, or use the Entities card.
- **Local network only.** The app isn't exposed to the internet and shouldn't be. Away from home the Webpage card stays blank. For access away from home, use HA's own remote access with the entities above, not the Webpage card.
- The app sends no `X-Frame-Options` or `frame-ancestors` header, so HA is allowed to frame it.

## Troubleshooting

| Problem | What to check |
|---|---|
| No device appears | `discovery` is not `false` in the config. The broker is the same one HA's MQTT integration uses. HA's discovery prefix matches `mqtt.discovery_prefix`. The `mosquitto_sub -t 'homeassistant/+/wallcal_hallway/#' -v` command shows configs. Try "Republish discovery" on the `/settings` System tab. |
| Entities are unavailable | The app is offline or can't reach the broker. Check the MQTT status in the `/settings` header and `docker compose logs -f calendar-app`. Wrong URL, username or password show up there. |
| A command does nothing | The display id in a topic must match the config exactly. A retained message on a `…/set` topic is ignored, so check `retain` is off. A payload that doesn't fit the topic is ignored and logged. The PIN does not apply to MQTT. |
| A device from an old display id is still there | Renaming a display id leaves the old device behind. Delete it in HA, and clear its retained configs: `mosquitto_pub -r -n -t homeassistant/<component>/wallcal_<id>/<object>/config` for each entity. |
| "Month shown" or "Week shown" goes back by itself | A month or week picked on the remote or from HA reverts to the current one after `month_return_minutes` (15 by default, set per display, and the same time for both). |
| No weather on the wall | The config has a `weather` block (and a `homeassistant` block). `GET /api/weather` is not `null`; if it is, `docker compose logs calendar-app` has a `[weather]` line with the reason. HA refusing the token, no such entity, or an entity with no daily forecast are the usual ones. |
| No alarm on the night view | The display has `night_text: next_alarm`, and the config has an `alarm` block (and a `homeassistant` block). The entity's state in Developer tools → States is a time, not `unknown`; the time is within the next 24 hours. If it is, `docker compose logs calendar-app` has an `[alarm]` line with the reason, such as HA refusing the token or no such entity. |
| No timers on the wall | The config has a `timers` block (and a `homeassistant` block), and the display is in the entity's `displays` (or it has none). The entity's attributes in Developer tools → States list the timer (`timers` for a speaker's sensor) and its state isn't `unavailable`. `docker compose logs calendar-app` has `[timers]` lines with the reason, such as HA refusing the token or no such entity, or saying an entity has no timers to read. |
| Timers appear late | The WebSocket needs an administrator's token (`[timers] Home Assistant refused trigger`), without it they come every `poll_seconds`. A speaker's sensor is itself only updated every 15 seconds by default, in the Google Home integration's options. |
| The Webpage card is blank | See the caveats above: HTTPS, or you are away from home. |

To remove the device on purpose, delete it in HA and set `discovery: false`, or the app will bring it back at its next start. Or clear each retained config as in the table.
