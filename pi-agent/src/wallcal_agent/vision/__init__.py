"""The camera's side of presence: the `wallcal-vision` service and the protocol it speaks with the agent.

`wallcal-vision` is a separate, sandboxed service (no network, a capped share of the CPU, access to the camera device
and nothing else) that reads a USB webcam and reduces every frame to a few numbers: how much moved, and, now and
then, how many people are in view. It talks to the agent over a Unix socket that the agent listens on, so the agent
keeps the only MQTT connection. See docs/presence-sensing-plan.md section 4.

Person detection is `detector` (an ONNX model the user supplies, run with onnxruntime or OpenCV) and `gate` (when it
runs: at once when motion starts, now and then while it goes on, and to see whether someone is still there while the
agent's fused presence is on). It is optional: without a model the camera reports motion only, and says why.

Only `protocol` is imported by the agent itself, and it needs nothing but the standard library. The rest of this
package (`motion`, `capture`, `detector`, `service`) needs numpy and OpenCV, which come with the `[vision]` extra
(`install.sh --vision`, which also installs onnxruntime for the person detector), and is imported only by the service.
`gate` needs nothing. Importing this package imports nothing.
"""
