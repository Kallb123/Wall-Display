"""The camera's side of presence: the `wallcal-vision` service and the protocol it speaks with the agent.

`wallcal-vision` is a separate, sandboxed service (no network, a capped share of the CPU, access to the camera device
and nothing else) that reads a USB webcam and reduces every frame to a few numbers. It talks to the agent over a Unix
socket that the agent listens on, so the agent keeps the only MQTT connection. See docs/presence-sensing-plan.md
section 4.

Only `protocol` is imported by the agent itself, and it needs nothing but the standard library. The rest of this
package (`motion`, `capture`, `service`) needs numpy and OpenCV, which come with the `[vision]` extra
(`install.sh --vision`), and is imported only by the service. Importing this package imports nothing.
"""
