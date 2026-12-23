# Wall Display

**A calendar for the whole family, on a screen on your wall, running on your own server.**

It shows everyone's events together, turns into a photo frame when nobody needs the calendar, and can be controlled from any phone in the house. It is like the smart calendars you can buy, but there is no subscription, and your calendars and photos stay at home.

![The wall in the kitchen: a photo with the time and weather, the family's week beside it, and a row of tiles from Home Assistant](docs/images/family-board.webp)

<sub>The family in these pictures is made up, and so are their photos.</sub>

## See what's on

Each person has a colour, so you can tell at a glance whose event it is. The wall reads the calendars you already use, from any service that gives you a calendar link (Google, Apple and Outlook all do), and can work out who an event is for from its title. The weather sits next to each day.

| | |
|:---:|:---:|
| ![The month, with today's events and the next few days listed at the side](docs/images/month.webp)<br>**Month** | ![The week in the dark theme, with each event as a coloured block](docs/images/week-dark.webp)<br>**Week**, in the dark theme |
| ![Today and tomorrow side by side](docs/images/agenda.webp)<br>**Agenda** | ![The week split into mornings, afternoons and evenings](docs/images/day-parts.webp)<br>**Day parts**, in the classic style |

## Enjoy your photos

Show photos and videos from [Immich](https://immich.app), a folder, or Unsplash, with as much or as little on top as you like: the time, the date, the forecast, what's next.

![A photo of a lake filling the screen, with the time, today's forecast and the next event in the corners](docs/images/photo-frame.webp)

## Control it from your phone

Open the remote on any phone. There is no app store and no account: add it to your home screen and it works like an app. Change what's on the wall, send it a message, give out stars, or share a photo from your camera roll.

<p align="center">
  <img src="docs/images/remote.webp" width="30%" alt="The remote, with a button for each layout">
  <img src="docs/images/remote-stars.webp" width="30%" alt="Giving stars to each child from the remote">
  <img src="docs/images/remote-share.webp" width="30%" alt="Sharing two photos to the wall, with a caption">
</p>

| | |
|:---:|:---:|
| ![A message across the bottom of the wall saying Leaving in ten minutes!](docs/images/message.webp)<br>**Messages** the whole house can see | ![Star charts for three children under the next five days](docs/images/stars.webp)<br>**Star charts**, with a goal for each child |

## Celebrate the big days

On birthdays and holidays the wall dresses up. It comes with scenes for birthdays, Christmas, Easter, fireworks and New Year, and you can add your own days and artwork.

![The wall on Isla's birthday, with bunting, balloons and a cake](docs/images/birthday.webp)

## Make it yours

Build your own layouts by choosing what to show and how big each part is. Then set a schedule, such as the agenda at breakfast, photos during the day, and the screen off at night. Themes, fonts and colours are yours to choose, and everything is set up in the browser.

| | |
|:---:|:---:|
| ![The layouts editor, with a photo, the week and tiles arranged on the wall](docs/images/settings-layouts.webp)<br>**Layouts** | ![The schedules editor, showing what the wall does through the week](docs/images/settings-schedules.webp)<br>**Schedules** |

Hang the screen either way up. Every layout has a portrait version too.

<p align="center">
  <img src="docs/images/portrait.webp" width="38%" alt="The same layout on a portrait screen, with the photo above the week">
  &nbsp;&nbsp;
  <img src="docs/images/christmas.webp" width="38%" alt="December on a portrait screen, decorated for Christmas">
</p>

## And more

- **Works with [Home Assistant](https://www.home-assistant.io).** Show the washing machine, the bins or the solar panels as tiles, see kitchen timers count down, and bring up the doorbell camera when someone rings. The wall appears in Home Assistant by itself, ready for your automations.
- **Knows when you're there.** Add a presence sensor or a webcam and the screen turns on when someone walks in and off when the room is empty. With a light sensor, it dims with the room.
- **Keeps going.** If the server or the Wi-Fi goes down, the wall carries on showing what it last knew.
- **Stays private.** It runs on your home network, and a PIN stops guests changing things.
- **One wall or several.** Each screen can have its own look, layout and schedule.

## What you need

- **Something to run it on** that is always on and has Docker, such as a home server or a NAS.
- **A screen.** For a proper wall display, that's a monitor with a Raspberry Pi 4 or 5 behind it. To try it out, any browser will do, and an old tablet works too.

Home Assistant and the sensors are optional.

## Try it

With Docker installed, this starts the app with one person and one display:

```sh
git clone https://github.com/Kallb123/Wall-Display.git
cd Wall-Display
mkdir config data
cat > config/config.yaml <<'YAML'
timezone: Europe/London
people:
  - { id: me, name: Me, colour: "#C67139" }
displays:
  - { id: kitchen, name: Kitchen }
YAML
sudo chown 1000:1000 data
docker compose up -d
```

Then open <http://localhost:8080/settings> to add your calendars, and <http://localhost:8080/display> to see your wall. The remote is at <http://localhost:8080/remote>.

[**Getting started**](docs/getting-started.md) takes you through the rest, including the Raspberry Pi.

## Documentation

**Setting up and using it**

- [Getting started](docs/getting-started.md): the server, the settings page, the Raspberry Pi and its sensors
- [Using the wall](docs/using-the-wall.md): layouts, star charts, sharing photos and casting
- [Home Assistant](docs/home-assistant.md): connecting it, tiles, cameras and example automations
- [Raspberry Pi kiosk](kiosk/README.md) and [Pi agent](pi-agent/README.md): the two parts that run on the Pi

**The technical detail**

- [Configuration](docs/configuration.md): every setting, the config file and MQTT
- [Pages and API](docs/api.md): everything the server answers
- [Architecture](docs/architecture.md): how it all fits together
- [Development](docs/development.md): running it from source, the tests and versions
- [Changelog](calendar-app/CHANGELOG.md)
- Plans and notes: [implementation](docs/implementation-plan.md), [presence sensing](docs/presence-sensing-plan.md), [videos](docs/photo-video-plan.md), [the Pi in Docker](docs/pi-docker-plan.md), [casting](docs/casting-plan.md), [sharing](docs/share-to-wall-plan.md), [schedules](docs/schedules-plan.md), [hardware findings](docs/hardware-findings.md)
