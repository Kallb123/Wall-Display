# Using the wall

Layouts, star charts, sharing photos from a phone, and casting to the monitor, in detail. For a picture of each, see the [README](../README.md).

## Layouts

The wall always shows a layout. The pre-made ones are Month, Agenda, Week, Day parts (the week by part of day), Week and photo, Photo frame and Night. They can't be changed or deleted; **Make a copy**, on the **Layouts** tab, turns one into a layout of your own, which can. A layout of your own can't take a pre-made one's name. In the API, MQTT and saved schedules a pre-made layout is a `view` (`month`, `agenda`, `week`, `week_parts`, `week_photo`, `photo` or `night`), and one of your own is the view `custom` with its id.

A layout of your own puts several components on the wall at once: Month, **Day columns** (the week by the hour, which the pre-made Week is made of), **Day parts rows** (the week by part of day, which the pre-made Day parts is made of), Agenda, Photo, **Day tiles**, **Today**, Stars and the night clock, arranged into rows and panes, such as a photo beside the week above the agenda. Layouts are a library shared by every display, kept in the database (not in `config.yaml`) and edited on the **Layouts** tab of the settings page or from the **Edit layouts** sheet on the remote. Each layout has two arrangements, one for a landscape wall and one for a portrait wall, which you edit separately; a new layout's portrait arrangement starts as the landscape one turned on its side, and **Start again from landscape** does that again. Both arrangements hold the same views, each once. **Day tiles** is a rows by columns grid of consecutive day tiles with their events (1 to 6 rows, 1 to 7 columns, starting today or at the start of this week), which has its own size in each arrangement; it always starts from the real today, not the pinned month or week, and a layout of just the day tiles is a full-screen one. **Full month** makes it a month: seven columns and as many rows of weeks as the month needs, with smaller tiles. Its **Title** option puts the month (or the dates shown) above the tiles, and **Day names on top**, for seven columns, names the days once above the columns instead of on every tile. An event of a day or more, such as a holiday, is one bar across its days, as in Month. **Today** is Month's today panel as a component of its own: the date and the weather now (in Classic the weather card), then the events of today and the days after it, 4 in all unless you set **Days** to something else from 1 to 7. It shows as many of them as fit, beside the date in a wide pane and under it in any other, and always starts at the real today. **Day columns** and **Day parts rows** show this week from its first day; their **Start from today** option puts today first instead, with the days that follow after it. Day columns also has a **Days** count, from 1 to 7 (the pre-made Week shows 7 from the first day of the week): 4 with Start from today is today and the next three days, and 5 without it is Monday to Friday. Going to another week from the remote shows that week from its first day, as many days of it as the layout has. The **star chart** is a rows by columns grid of cards, one for each person who has a chart switched on (1 to 6 rows, 1 to 6 columns, which it has in each arrangement), each with the person's stars for the day or the week against their goal, as star icons or a progress bar, and the days of the week as a strip when the card is tall enough; it has a Title option, like the month's, for the header above the cards. It is a layout component only, like the day tiles: there is no view or remote tile for it, and MQTT and Home Assistant know nothing of it. See [Star chart](#star-chart). An arrangement is up to 4 rows of up to 4 panes, and a row's or pane's size is a weight from 1 to 4 against its neighbours.

The views in the panes are the ordinary ones, so a pane smaller than a view was designed for shows it scaled down rather than clipped. The photo pane needs a photo source, and **Photos from**, beside its Display options, chooses which photo feed it draws from (a source such as Unsplash, or one of the `photos.feeds`), or leaves it to the display's own choice; a layout without a photo pane keeps no feed, a feed that is no longer in the config shows as "not set up" until you choose another, and a save that names one that is not set up is refused with the ones that are. Duplicating a layout copies its feed. A special day's takeover reaches the calendar panes but not the photo. The photo pane's **Display** options choose its overlays: the time, the date, the weather, **Today's forecast** and **Photo date** (both off unless you turn them on), each with a corner where it applies (the date's, the forecast's and the photo date's corners, and the time's, which the weather shares), or the corner that moves round against burn-in. **Photo date** shows the day the photo on show was taken, such as "14 July 2019" after a small camera, in the display's time zone. It is there for a photo whose source knows the date (Immich, or a file in a local folder with an EXIF date taken), and not for Unsplash photos. Today's forecast is a row of columns in the pill, one for each part of the day still to come (morning 06:00 to 11:00, noon 11:00 to 14:00, afternoon 14:00 to 18:00, evening 18:00 to 22:00), each with the expected condition's icon, the temperature and the rain (the chance in per cent when Home Assistant gives one, else the amount in mm); after 22:00 it shows tomorrow's parts under a "Tomorrow" heading. It needs the hourly forecast from the weather entity (the `weather` block of the configuration), and is left out without it.

To show a layout, tap its tile on the remote, choose it in Home Assistant's Layout select, send `set_layout` (`POST /api/displays/:id/commands`) or `layout/set` (MQTT), let `next_view` or the button step on to it, or use it in a schedule step (view `custom`, with the layout chosen). A layout cannot be deleted while a schedule step shows it. Deleting one that is on the wall puts the month view up in its place. See [the architecture](architecture.md) §4.8.

## Star chart

A star chart rewards people for the stars they earn. It is off for everyone to start with. On the **Stars** tab of the settings page, switch it on for a person and choose what it counts: a **day** or a **week** (from the display's `week_start`), and an optional goal of 1 to 99 stars for that period. The same tab lists this week's stars for everyone who has a chart, with a minus and a plus on each day, to put a miscount right (days from the last two weeks can be changed). Stars are normally given from the Stars section of the remote, with a plus and a minus for each person, always for today.

The chart is drawn by the `stars` component of a custom layout, so a layout decides where it goes and how big it is: add the Stars chip in the layouts editor and set its **Rows** and **Columns** (1 to 6 each, in each arrangement; a strip under another pane is 1×3, a block 2×2). A card is shown for each person with a chart, in the order of `people` in the config, left to right and then top to bottom; people beyond the grid are left out, and a tile with no person is left blank. A card has the person's initial and name, their total against their goal (`7 / 10`, with "today" or "this week"), a row of stars (filled for those earned, outlined for the rest of the goal, and `+N` for any beyond it or beyond what fits), or a progress bar for a goal of more than 10, and, when the card is tall enough, the seven days of the week with each day's stars. A person whose goal is reached has a ring and a faint wash of their colour. A **Title** option on the pane shows or hides a header with "Stars" and the week. A pane with more cards than fit at a readable size is drawn larger and scaled down, like the day grid. The wall is sent the last 14 days of stars (`stars.updated`) and keeps them for when the server can't be reached. Stars are stored in SQLite, by person and day, so they stay when a person is switched off or removed from the config. See [the architecture](architecture.md) §4.8b.

## Sharing photos to the wall

A photo or a short video on a phone can go straight onto a display: pick it, choose a caption and how long it stays, and the wall shows it now. The photos and videos are kept on the server as a photo feed of their own, **Shared**, which works without a `photos` block. See [docs/share-to-wall-plan.md](share-to-wall-plan.md) for the whole design.

**Android.** Open `/remote?id=<display id>` in Chrome and install it (menu, then Install app or Add to Home Screen). The wall then appears in the phone's share sheet under the display's name: share a photo or a video from the gallery, and a sheet opens on the remote with a thumbnail of each one, a caption and how long it stays (5 minutes, 15 minutes, 1 hour or until changed; the default is `share.hold_minutes`). Nothing is sent until **Show on the wall** is tapped. With several displays, each one's remote is its own app and its own entry in the share sheet.

**Any phone, any browser.** The remote's **Share a photo** button (in the Photos from card, or a Photos card of its own when there is no photo source) opens the phone's photo picker (photos and videos) and the same sheet. It needs no installing and no HTTPS, so it works over plain `http://` on the home network.

**iPhone.** iOS doesn't offer web apps in its share sheet, so use the Share a photo button, or make a Shortcut that does the upload:

1. In Shortcuts, make a new Shortcut and name it "Share to Kitchen wall".
2. In its settings, turn on **Show in Share Sheet** and set it to accept **Images** only.
3. Add **Convert Image** (to JPEG), with the Shortcut Input as the image. This also turns HEIC photos into something the server reads.
4. Add **Get Contents of URL**. Set the URL to `https://<your server>/api/displays/kitchen/share` (use the display's id in place of `kitchen`), the method to **POST** and the Request Body to **Form**.
5. Add a **File** field named `file` and set it to the converted image. Optionally add a **Text** field `hold` (a number of minutes, or `until_changed`) and a **Text** field `caption`.
6. If `remote.pin` is set, add a header `X-Wallcal-Pin` with the PIN.

The Shortcut posts to the same route the remote uses. A Shortcut can use plain `http://` too; the HTTPS below is only for installing the remote on Android.

### HTTPS

Chrome only lets a site be installed, and so be a share target, from a secure address. Put a reverse proxy in front of the app with a certificate for the server's hostname. With [Caddy](https://caddyserver.com), which gets the certificate itself for a public name (for a name that only exists at home, use Caddy's internal CA and install its root on the phones, or a DNS challenge):

```
wall.example.home {
	reverse_proxy localhost:8080
}
```

The app's port is 8080 (`PORT`, in the image). The proxy must pass WebSockets through (`/_ws`), which `reverse_proxy` does without more setting; with nginx, add the `Upgrade` and `Connection` headers. If Home Assistant already has a proxy with a certificate in front of it, add the app there instead. Installing the display (`/display`) as an app needs the same kind of address.

### Settings and limits

- **A PIN.** Sharing is a write, so `remote.pin` guards it. Set one if guests use your Wi-Fi: anyone on the network could otherwise put a photo on the wall.
- **`share` block.** `share.enabled: false` turns the route, the Shared feed and the share target off (the remote loses its Share a photo button and the manifest loses `share_target`). `hold_minutes`, `keep_days`, `max_mb` and `max_video_seconds` are in [`config.example.yaml`](../config.example.yaml), with their defaults (5 minutes, 90 days, 2000 MB, 2 minutes).
- **Limits.** At most 20 items at once. A photo may be up to 25 MB and the photos of one share 100 MB in all. A video may be up to 200 MB and `share.max_video_seconds` long (2 minutes unless you change it), and a share with a video in it up to 250 MB in all. HEIC works only if the server's `sharp` can read it, which is why the Shortcut converts to JPEG.
- **Videos.** A shared video needs `ffmpeg` on the server, which the image has. It is turned into a silent H.264 clip as it arrives (at `photos.video.max_height`, 1080 unless you change it), which takes a while for a long one: the sheet says "Getting the video ready" meanwhile, and the wall shows the share once every item in it is ready. On the wall it plays once, in its turn, with no sound, and the share's hold is stretched to fit it. Sharing the same video again doesn't transcode it again. An animated GIF or WebP keeps moving, and loops for its turn.
- **Privacy.** Each photo is turned upright, scaled to at most 4096 px and saved again as a WebP with no metadata, so its location and camera details are stripped before it is stored. A video is stored only as its new clip, with no sound and no metadata, and a poster cut from it; the file that was uploaded is never kept. Only the date taken is kept, from the photo's EXIF or the video's creation time. Nothing records who shared it.
- **Photos from.** The remote's Photos from control gets a **Shared** choice once something has been shared, to show only those photos.
- **An older install.** A remote installed before this version has to be opened once to pick up its new manifest, and on some Android versions installed again before the wall shows up in the share sheet.

## Casting to the monitor

The M80F is a Google Cast and AirPlay 2 target itself, so YouTube, Google Photos and Immich cast to it from a phone, like to a TV. Give the monitor a name in its settings that says which wall it is. A cast plays in the monitor's own apps and costs the Pi nothing, but the monitor switches away from the Pi's HDMI input to do it, so the wall is hidden until something switches it back. [docs/casting-plan.md](casting-plan.md) has the whole design.

**Show the wall** switches it back, without changing anything else. It is a button in Home Assistant, a button on the remote, an action for the Pi's button (`show_wall` in the `button:` block) and a `show_wall` action for a trigger, and the `show_wall` MQTT topic. Showing a camera (`set_camera`) sends it too, so the camera is seen.

It works over HDMI-CEC, so it needs the Pi agent with the `cec` screen back end and Anynet+ (HDMI-CEC) turned on in the monitor's settings. The app sends `WALL` on `pi/screen/set`, and the agent sends CEC Active Source, which tells the monitor to show the Pi. The agent also does that every time it turns the screen on (`screen.cec.take_input`, on by default), so a cast is over by itself the next time the wall's screen comes back on: when the room empties, auto presence turns the screen off, and when someone comes in, the wall comes back on the Pi's input. Nothing switches back while the screen is on, because someone may be watching.

If the monitor says on the CEC bus that it switched away, the remote can say "The monitor is showing something else" with Show the wall beside it, and Home Assistant's "Showing the wall" sensor follows it. The M80F does ([H.1](hardware-findings.md#h1-the-monitor-hw-probe-screen)), but the Pi agent doesn't publish it yet, so for now the sensor is unknown. Without CEC, use the monitor's remote, or the Home Assistant route below.

### Through Home Assistant

If the monitor is in Home Assistant as a `media_player`, the app can switch it there instead, without CEC. Give the display a `monitor` block (it needs the `homeassistant` block), in `config.yaml` or on the settings page's Displays tab (Setup, on the display's card):

```yaml
displays:
  - id: kitchen
    name: Kitchen
    monitor:
      entity_id: media_player.kitchen_monitor  # the monitor in Home Assistant
      wall_source: HDMI    # the source that is the Pi, as the entity names it
      power: true          # default false
      track_input: true    # default true
```

- **Show the wall** calls `media_player.select_source` with `wall_source`. It does nothing while the monitor is off: the next time the screen comes on takes the input.
- **`power: true`** turns the monitor on and off with the wall's screen. When the screen comes on, the app turns the monitor on if it is off, waits for it (up to 20 seconds), and then selects `wall_source`. When the screen goes off, it turns the monitor off. It reads the monitor's state first and never guesses, because some Samsung sets switch power with a single key. Leave `power` off if the monitor sleeps by itself.
- **`track_input: true`** reads the entity's source (and its app name, where there is one) every 30 seconds, and as it changes over Home Assistant's WebSocket. That is how the remote says "The monitor is showing something else" and how Home Assistant's "Showing the wall" sensor follows it. Turn it off for an integration that doesn't report the real source.

With a `monitor` block the app sends no `WALL` to the Pi agent and ignores `pi/screen/input` where `track_input` is on. The settings page's Displays tab shows the monitor, its last error, and a warning when the Pi agent's `cec` back end switches its power too.

Which integration to use:

| Integration | `wall_source` | Notes |
|---|---|---|
| Samsung Smart TV (built in) | `HDMI` | It only knows TV and HDMI, so it is enough if the Pi is on the monitor's only HDMI port. Set `track_input: false`, as it shows the last source Home Assistant chose. It can turn the monitor off but can't turn it on by itself: add an automation on the entity's `samsungtv.turn_on` trigger that sends a Wake-on-LAN packet to the monitor (Wake-on-LAN or "Power on with mobile" must be on in the monitor's network settings). |
| SmartThings (built in) | `HDMI1` (the input's name) | Goes through Samsung's cloud, so the monitor must be in the SmartThings app. It reports the input someone else chose, so `track_input: true` works, and it can turn the monitor on. |
| SamsungTV Smart (community, from HACS) | the source it lists | Reports the input where SmartThings is set up with it. Several forks are maintained. |

Don't turn on both the `cec` back end and `monitor.power`: both would switch the monitor's power. The app tells the Pi agent which it is on `pi/screen/route` and the agent says its back end on `pi/screen/backend`. `doctor` and the settings page warn when they clash. With `monitor.power`, keep the agent on `black`.
