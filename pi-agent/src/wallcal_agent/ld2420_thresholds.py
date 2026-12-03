"""Per-gate arrive and stay thresholds for the LD2420 radar, worked out from an empty room.

The LD2420 reports how much energy it sees in each of its 16 distance gates. The agent decides "someone is there" by
comparing those energies with two thresholds per gate (presence plan §3.4): a strong reading ("arrive") is needed to
see someone, and a weaker one ("stay") keeps them seen, so someone sitting still does not flicker out. The right
numbers depend on the room, so they are taken from a few minutes of an empty room: each gate's highest energy there is
the noise, and the thresholds sit above it.

This is the maths only, in plain functions with no imports, so it is shared by `hw-probe ld2420` (which runs on the
Pi's apt packages alone) and `wallcal-agent calibrate ld2420`, and is tested with made-up energies.
"""

import math
from collections.abc import Iterable, Sequence

# The suggested thresholds: "stay" is the empty-room peak times the margin, and "arrive" is this much above "stay".
DEFAULT_MARGIN = 1.25
ARRIVE_RATIO = 1.5
# The sensor's energies and the config's thresholds are 16-bit numbers (config.LD2420_MAX_THRESHOLD).
MAX_THRESHOLD = 65535


def peak_gates(frames: Iterable[Sequence[int]]) -> list[int]:
    """The highest energy each gate reached in these frames, gate 0 first. Frames without gates are ignored."""
    peaks: list[int] = []
    for gates in frames:
        for gate, energy in enumerate(gates):
            if gate >= len(peaks):
                peaks.append(energy)
            elif energy > peaks[gate]:
                peaks[gate] = energy
    return peaks


def percentile_gates(frames: Sequence[Sequence[int]], percent: float) -> list[int]:
    """The `percent`th percentile of each gate's energy (nearest rank), gate 0 first."""
    width = max((len(gates) for gates in frames), default=0)
    result = []
    for gate in range(width):
        values = sorted(gates[gate] for gates in frames if len(gates) > gate)
        rank = max(math.ceil(percent / 100 * len(values)) - 1, 0)
        result.append(values[min(rank, len(values) - 1)])
    return result


def _round_up_2sf(value: float) -> int:
    """The next whole number up, then up to two significant figures: 15432 becomes 16000, 87 stays 87."""
    whole = max(math.ceil(value - 1e-9), 1)
    if whole < 100:
        return whole
    step = 10 ** (len(str(whole)) - 2)
    return -(-whole // step) * step


def suggest_thresholds(baseline_peaks: Sequence[int], margin: float = DEFAULT_MARGIN) -> tuple[list[int], list[int]]:
    """Per-gate (arrive, stay) thresholds from each gate's highest energy in an empty room.

    - stay is the empty-room peak times `margin`, rounded up to two significant figures, and at least one above the
      peak, so an empty room never holds a gate on (a gate that read 0 gets 1).
    - arrive is 1.5 times stay, rounded up the same way, and always above stay. The gap is the hysteresis that keeps
      someone sitting still from flickering out: they arrive on a strong reading and stay on a weaker one.
    - Both are capped at 65535, the most the sensor can report and the config accepts. A gate whose empty-room peak is
      that high ends up with arrive and stay both at 65535 (see `deaf_gates`).

    The sensor's own thresholds are not used: the agent applies these instead of them (plan §3.4), and they are
    chosen from this room's noise, not from the factory settings.
    """
    stay = [max(_round_up_2sf(peak * margin), peak + 1) for peak in baseline_peaks]
    arrive = [max(_round_up_2sf(level * ARRIVE_RATIO), level + 1) for level in stay]
    return [min(level, MAX_THRESHOLD) for level in arrive], [min(level, MAX_THRESHOLD) for level in stay]


def deaf_gates(arrive: Sequence[int]) -> list[int]:
    """The gates whose arrive threshold is 65535. No energy is above that (a gate counts only above its threshold), so
    such a gate can never make someone arrive: the empty room was as loud there as the sensor can report."""
    return [gate for gate, level in enumerate(arrive) if level >= MAX_THRESHOLD]


def thresholds_block(arrive: Sequence[int], stay: Sequence[int], indent: int = 6) -> str:
    """The YAML to paste under an `ld2420_uart` input in `presence.inputs`, each line indented by `indent` spaces."""
    pad = " " * indent
    lines = [
        "thresholds:",
        f"  arrive: [{', '.join(str(level) for level in arrive)}]",
        f"  stay:   [{', '.join(str(level) for level in stay)}]",
    ]
    return "\n".join(pad + line for line in lines)
