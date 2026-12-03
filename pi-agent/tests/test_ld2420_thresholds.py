import textwrap

import pytest
import yaml

from wallcal_agent import config, ld2420_thresholds
from wallcal_agent.ld2420_thresholds import (
    MAX_THRESHOLD,
    deaf_gates,
    peak_gates,
    percentile_gates,
    suggest_thresholds,
    thresholds_block,
)


def test_the_cap_is_what_the_config_accepts() -> None:
    assert MAX_THRESHOLD == config.LD2420_MAX_THRESHOLD
    assert ld2420_thresholds.DEFAULT_MARGIN == 1.25


def test_peaks_and_percentiles_per_gate() -> None:
    frames = [(1, 50, 3), (9, 20, 3), ()]
    assert peak_gates(frames) == [9, 50, 3]
    assert peak_gates([]) == []
    assert peak_gates(iter([(4,), (7,)])) == [7]
    spikes = [(1 if i != 7 else 1000,) for i in range(20)]
    assert peak_gates(spikes) == [1000]
    assert percentile_gates(spikes, 95) == [1]
    assert percentile_gates(spikes, 100) == [1000]
    assert percentile_gates([], 95) == []


@pytest.mark.parametrize(
    ("peaks", "margin", "arrive", "stay"),
    [
        ([0], 1.25, [2], [1]),
        ([10], 1.25, [20], [13]),
        ([80], 1.25, [150], [100]),
        ([12345], 1.25, [24000], [16000]),
        ([20000], 1.25, [38000], [25000]),
        ([40000], 1.25, [65535], [50000]),
        ([52000], 1.25, [65535], [65000]),
        ([52428], 1.25, [65535], [65535]),
        ([52429], 1.25, [65535], [65535]),
        ([60000], 1.25, [65535], [65535]),
        ([65535], 1.25, [65535], [65535]),
        ([100], 1.0, [160], [101]),
        ([1000, 0, 5], 1.5, [2300, 2, 12], [1500, 1, 8]),
    ],
)
def test_suggested_thresholds(peaks, margin, arrive, stay) -> None:
    assert suggest_thresholds(peaks, margin) == (arrive, stay)


def test_a_suggested_threshold_is_above_the_peak_and_never_above_the_cap() -> None:
    peaks = [*range(0, 300), 999, 1000, 4999, 5000, 12345, 40000, 52428, 52429, 60000, 65534, 65535]
    for margin in (1.0, 1.25, 2.0):
        arrive, stay = suggest_thresholds(peaks, margin)
        for peak, low, high in zip(peaks, stay, arrive, strict=True):
            assert low <= high <= MAX_THRESHOLD
            if high < MAX_THRESHOLD:
                assert high > low > peak


def test_no_peaks_give_no_thresholds() -> None:
    assert suggest_thresholds([]) == ([], [])


def test_deaf_gates_are_the_ones_that_can_never_arrive() -> None:
    assert deaf_gates([20, 65535, 300, 65535]) == [1, 3]
    assert deaf_gates([20, 65534]) == []
    assert deaf_gates([]) == []
    assert deaf_gates(suggest_thresholds([100, 65535, 60000])[0]) == [1, 2]


def test_the_block_is_the_yaml_to_paste() -> None:
    assert thresholds_block([60, 55], [40, 35]) == (
        "      thresholds:\n        arrive: [60, 55]\n        stay:   [40, 35]"
    )
    assert thresholds_block([1], [1], indent=0) == "thresholds:\n  arrive: [1]\n  stay:   [1]"
    assert thresholds_block([1], [1], indent=2).splitlines()[0] == "  thresholds:"


def test_the_block_parses_as_yaml() -> None:
    block = thresholds_block([60, 55, 9], [40, 35, 8])
    assert yaml.safe_load(textwrap.dedent(block)) == {"thresholds": {"arrive": [60, 55, 9], "stay": [40, 35, 8]}}


@pytest.mark.parametrize("peaks", [[100] * 16, [100] * 15 + [65535], [65535] * 16, [0] * 16])
def test_the_config_accepts_a_pasted_block(peaks) -> None:
    arrive, stay = suggest_thresholds(peaks)
    text = (
        "display_id: hallway\n"
        "mqtt:\n"
        "  host: broker.test\n"
        "presence:\n"
        "  inputs:\n"
        "    - id: radar\n"
        "      type: ld2420_uart\n" + thresholds_block(arrive, stay, indent=6) + "\n"
    )
    parsed = config.parse_config(yaml.safe_load(text))

    radar = parsed.presence.inputs[0].ld2420
    assert radar.arrive == tuple(arrive)
    assert radar.stay == tuple(stay)
