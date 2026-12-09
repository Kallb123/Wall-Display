# Person detection model

Put the model here as `person.onnx` to turn on person detection. Without it the camera does motion only, which is fine for a start and the right choice on a Pi 4.

The folder is mounted at `/models`, read-only, in both the agent and the vision containers: the vision service loads the file, and `wallcal-agent doctor` checks that it is there. If `person.model` in `config/agent.yaml` isn't set, the file is `/models/person.onnx`. If you do set it, it has to be under `/models/`, because the containers see nothing else.

How to get a model, and what size and format it needs, is in [`pi-agent/README.md`](../../pi-agent/README.md#camera). The files are only read, so any owner will do, as long as the vision service (uid 10002) can read them: `chmod 0644 person.onnx`.

Moving over from the systemd install? Copy the file across:

```sh
cp /var/lib/wallcal-agent/models/person.onnx models/
```

Then `docker compose --profile camera up -d`, or set `COMPOSE_PROFILES=camera` in `.env`. This folder is ignored by git, apart from this README.
