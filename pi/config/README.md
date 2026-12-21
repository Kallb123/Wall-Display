# Agent config

An optional `agent.yaml` goes here. It is mounted read-only at `/config/agent.yaml`, where the agent looks for it. The `.env` is enough for most Pis, and the agent's tuning (timings, ranges, the camera's settings and mask, the fallback) is changed from the app, in the display's Pi agent panel on the settings page's Displays tab. So you only need the file for the wiring and hardware the `.env` doesn't cover: pins, presence inputs, the LD2420's zones, the light sensor's chip, the screen back end's settings.

The format is the same as `/etc/wallcal-agent/config.yaml` on a systemd install. [`pi-agent/config.example.yaml`](../../pi-agent/config.example.yaml) is the starting point, and [`pi-agent/README.md`](../../pi-agent/README.md) explains each key. A variable set in the `.env` wins over the file, and an empty one is ignored.

The agent in the container runs as uid and gid 10001, so it has to be able to read the file. It may hold the MQTT password, so don't make it readable by everyone:

```sh
sudo chgrp 10001 agent.yaml && chmod 0640 agent.yaml
```

The agent reads the file when it starts, so restart it after a change: `docker compose restart agent`. This folder is ignored by git, apart from this README.
