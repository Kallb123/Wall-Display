# Presence recordings

Files that `--record-presence` writes go here, and `replay` reads them. The folder is mounted at `/recordings`. See "Record and replay" in [`pi-agent/README.md`](../../pi-agent/README.md#record-and-replay) for what is in a file and what replay tells you.

The agent runs as uid and gid 10001, so the folder has to be writable by it:

```sh
sudo chown 10001:10001 recordings
```

**Record.** Put the file in the `.env`, then re-create the agent:

```sh
WALLCAL_RECORD_PRESENCE=/recordings/evening.jsonl
```

```sh
docker compose up -d
```

Take the line out again when you have enough, and run `docker compose up -d` again. The file is only added to, so a restart adds a segment to the end.

**Replay.** Play it through another config, which can be in `../config`:

```sh
docker compose run --rm agent wallcal-agent replay /recordings/evening.jsonl --config /config/other.yaml
```

This folder is ignored by git, apart from this README.
