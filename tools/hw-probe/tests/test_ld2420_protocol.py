import pytest

from hw_probe import ld2420_protocol as proto
from hw_probe.ld2420_protocol import (
    GATES,
    Ld2420Ack,
    Ld2420Energy,
    Ld2420Parser,
    Ld2420Text,
    Ld2420Unknown,
)


def u16(value: int) -> bytes:
    return value.to_bytes(2, "little")


def u32(value: int) -> bytes:
    return value.to_bytes(4, "little")


def energy_data(
    present: int = 1, distance: int = 210, gates: tuple[int, ...] = tuple(range(100, 100 + GATES))
) -> bytes:
    return bytes((present,)) + u16(distance) + b"".join(u16(gate) for gate in gates)


def energy_frame(data: bytes | None = None) -> bytes:
    data = energy_data() if data is None else data
    return proto.ENERGY_HEADER + u16(len(data)) + data + proto.ENERGY_FOOTER


def ack_frame(command: int, status: int = 0, data: bytes = b"") -> bytes:
    body = u16(command | 0x0100) + u16(status) + data
    return proto.ACK_HEADER + u16(len(body)) + body + proto.ACK_FOOTER


def feed_all(data: bytes, chunk: int | None = None) -> list:
    parser = Ld2420Parser()
    if chunk is None:
        return parser.feed(data)
    items: list = []
    for index in range(0, len(data), chunk):
        items += parser.feed(data[index : index + chunk])
    return items


# --- Energy frames ---


def test_an_energy_frame_gives_presence_distance_and_every_gate():
    (item,) = feed_all(energy_frame())
    assert item == Ld2420Energy(True, 210, tuple(range(100, 116)), 35, energy_data())
    assert item.data_length == 35


def test_energies_are_raw_sixteen_bit_numbers():
    (item,) = feed_all(energy_frame(energy_data(0, 0, (65535, 0x1234) + (0,) * 14)))
    assert not item.present
    assert item.gates[:2] == (65535, 0x1234)


def test_a_short_energy_frame_keeps_presence_and_distance_but_no_gates():
    (item,) = feed_all(energy_frame(bytes((1,)) + u16(150) + b"\x01\x02"))
    assert (item.present, item.distance_cm, item.gates, item.data_length) == (True, 150, (), 5)


def test_a_longer_energy_frame_takes_the_gates_and_records_the_length():
    data = energy_data() + b"\xaa\xbb\xcc"
    (item,) = feed_all(energy_frame(data))
    assert item.gates == tuple(range(100, 116))
    assert item.data_length == 38
    assert item.raw == data


def test_an_energy_frame_with_too_little_data_is_unknown():
    (item,) = feed_all(energy_frame(b"\x01\x02"))
    assert item == Ld2420Unknown(proto.ENERGY_HEADER, b"\x01\x02")


# --- Command replies ---


def test_a_reply_has_its_command_status_and_data():
    (item,) = feed_all(ack_frame(proto.CMD_READ_SYSTEM, 0, u32(4)))
    assert item == Ld2420Ack(proto.CMD_READ_SYSTEM, 0, u32(4), u16(0x0113) + u16(0) + u32(4))
    assert item.ok


def test_a_reply_with_a_status_is_not_ok():
    (item,) = feed_all(ack_frame(proto.CMD_WRITE_SYSTEM, 1))
    assert not item.ok
    assert item.command == proto.CMD_WRITE_SYSTEM


def test_a_reply_too_short_for_a_command_and_status_is_unknown():
    frame = proto.ACK_HEADER + u16(2) + u16(0x01FF) + proto.ACK_FOOTER
    (item,) = feed_all(frame)
    assert item == Ld2420Unknown(proto.ACK_HEADER, u16(0x01FF))


# --- Text ---


def test_text_lines_say_who_and_where():
    items = feed_all(b"ON\r\nRange 123\r\nOFF\r\n")
    assert [(item.text, item.present, item.distance_cm) for item in items] == [
        ("ON", True, None),
        ("Range 123", None, 123),
        ("OFF", False, None),
    ]
    assert all(item.known for item in items)
    assert items[0].raw == b"ON"


def test_a_line_the_parser_does_not_know_is_kept_as_unknown_text():
    (item,) = feed_all(b"mmwave ready\r\n")
    assert item == Ld2420Text("mmwave ready", raw=b"mmwave ready")
    assert not item.known


def test_a_line_waits_for_its_end():
    parser = Ld2420Parser()
    assert parser.feed(b"Ran") == []
    assert parser.feed(b"ge 4") == []
    assert parser.feed(b"5\r") == []
    assert [item.distance_cm for item in parser.feed(b"\n")] == [45]


def test_binary_garbage_between_lines_is_dropped():
    items = feed_all(b"\x80\x81\x82\n" + b"ON\r\n" + b"\x00\x01\x02\r\n")
    assert [item.text for item in items] == ["ON"]


def test_a_line_that_is_too_long_is_dropped():
    assert feed_all(b"A" * (proto.MAX_TEXT_LINE + 1) + b"\r\n") == []


def test_text_and_binary_frames_can_be_mixed():
    stream = b"ON\r\n" + energy_frame() + b"Range 99\r\n" + ack_frame(proto.CMD_END_CONFIG) + b"OFF\r\n"
    items = feed_all(stream)
    assert [type(item) for item in items] == [Ld2420Text, Ld2420Energy, Ld2420Text, Ld2420Ack, Ld2420Text]


def test_text_just_before_a_header_without_its_line_end_is_dropped():
    items = feed_all(b"ON" + energy_frame())
    assert [type(item) for item in items] == [Ld2420Energy]


# --- Streams: splits, garbage, bad lengths ---


@pytest.mark.parametrize("chunk", [1, 2, 3, 5, 7, 11])
def test_frames_are_found_however_the_stream_is_split(chunk):
    stream = energy_frame() + b"ON\r\n" + ack_frame(proto.CMD_READ_VERSION, 0, u16(2) + b"v1") + energy_frame()
    whole = feed_all(stream)
    assert len(whole) == 4
    assert feed_all(stream, chunk) == whole


def test_two_frames_in_one_read_come_out_in_order():
    first, second = feed_all(energy_frame(energy_data(1, 100)) + energy_frame(energy_data(0, 200)))
    assert (first.distance_cm, second.distance_cm) == (100, 200)


def test_garbage_before_a_frame_is_skipped():
    items = feed_all(b"\x13\x37\xf4\xf3" + energy_frame())
    assert [type(item) for item in items] == [Ld2420Energy]


def test_a_partial_header_at_the_end_is_kept_for_the_next_read():
    parser = Ld2420Parser()
    frame = energy_frame()
    assert parser.feed(b"\x99\x99" + frame[:2]) == []
    assert len(parser.feed(frame[2:])) == 1


def test_a_header_with_an_oversize_length_is_not_a_frame():
    bogus = proto.ENERGY_HEADER + u16(proto.MAX_FRAME_DATA + 1)
    items = feed_all(bogus + energy_frame())
    assert [type(item) for item in items] == [Ld2420Energy]


def test_a_frame_without_its_footer_is_skipped_and_the_next_one_found():
    broken = energy_frame()[:-1] + b"\x00"
    items = feed_all(broken + energy_frame(energy_data(1, 77)))
    assert [item.distance_cm for item in items] == [77]


def test_a_frame_inside_something_that_looked_like_a_longer_one_is_not_lost():
    # The false header claims 100 bytes, so the parser waits for them; once they are in and the footer is not where
    # it should be, only the header's first byte is dropped and the real frames inside it are found.
    bogus = proto.ENERGY_HEADER + u16(100)
    items = feed_all(bogus + energy_frame() * 3)
    assert [type(item) for item in items] == [Ld2420Energy] * 3


def test_the_buffer_does_not_grow_without_end_on_garbage():
    parser = Ld2420Parser()
    for _ in range(100):
        assert parser.feed(b"\x55" * 200) == []
    assert len(parser._buffer) < proto.MAX_TEXT_LINE + 4


def test_the_parser_never_raises_on_any_byte_string():
    import random

    generator = random.Random(1)
    parser = Ld2420Parser()
    for _ in range(300):
        parser.feed(
            bytes(
                generator.choice([0xF4, 0xF3, 0xF2, 0xF1, 0xFD, 0xFC, 0xFB, 0xFA, 0, 1, 10, 13, 65]) for _ in range(40)
            )
        )


# --- Building commands ---


def test_a_command_frame_has_a_header_length_command_value_and_footer():
    assert proto.command_frame(0x00FF, b"\x02\x00") == bytes.fromhex("FDFCFBFA 0400 FF00 0200 04030201")
    assert proto.command_frame(0x00FE) == bytes.fromhex("FDFCFBFA 0200 FE00 04030201")


def test_the_helpers_build_the_commands():
    assert proto.enable_config() == bytes.fromhex("FDFCFBFA 0400 FF00 0200 04030201")
    assert proto.end_config() == bytes.fromhex("FDFCFBFA 0200 FE00 04030201")
    assert proto.read_version() == bytes.fromhex("FDFCFBFA 0200 0000 04030201")
    assert proto.read_mode() == bytes.fromhex("FDFCFBFA 0400 1300 0000 04030201")
    assert proto.set_mode(proto.MODE_ENERGY) == bytes.fromhex("FDFCFBFA 0800 1200 0000 04000000 04030201")
    assert proto.set_mode(proto.MODE_NORMAL) == bytes.fromhex("FDFCFBFA 0800 1200 0000 64000000 04030201")
    assert proto.read_registers([0, 1, 4]) == bytes.fromhex("FDFCFBFA 0800 0800 0000 0100 0400 04030201")


def test_a_frame_the_parser_reads_is_a_reply_to_the_command_that_made_it():
    # Command frames and replies share their framing, so a command frame reads back as a reply.
    (item,) = feed_all(proto.set_mode(proto.MODE_ENERGY))
    assert item.command == proto.CMD_WRITE_SYSTEM


def test_the_command_that_writes_thresholds_does_not_exist_here():
    assert 0x0007 not in {value for name, value in vars(proto).items() if name.startswith("CMD_")}


def test_register_numbers():
    assert proto.move_register(0) == 0x10
    assert proto.move_register(15) == 0x1F
    assert proto.still_register(0) == 0x20
    assert proto.still_register(15) == 0x2F


# --- Reading replies ---


def ack(command: int, data: bytes = b"", status: int = 0) -> Ld2420Ack:
    return Ld2420Ack(command, status, data)


def test_the_version_is_the_text_after_its_length():
    assert proto.parse_version(ack(proto.CMD_READ_VERSION, u16(6) + b"v1.5.4")) == "v1.5.4"
    assert proto.parse_version(ack(proto.CMD_READ_VERSION, u16(8) + b"v1.5.4\x00\x00")) == "v1.5.4"


def test_a_failed_or_empty_version_is_none():
    assert proto.parse_version(ack(proto.CMD_READ_VERSION, u16(6) + b"v1.5.4", status=1)) is None
    assert proto.parse_version(ack(proto.CMD_READ_VERSION, b"")) is None
    assert proto.parse_version(ack(proto.CMD_READ_VERSION, u16(0))) is None


def test_registers_are_a_number_each_in_the_order_asked():
    reply = ack(proto.CMD_READ_ABD, u32(0) + u32(15) + u32(5))
    assert proto.parse_registers(reply, [0, 1, 4]) == {0: 0, 1: 15, 4: 5}


def test_a_short_reply_gives_only_the_registers_it_holds():
    reply = ack(proto.CMD_READ_ABD, u32(7) + u32(8) + b"\x01\x02")
    assert proto.parse_registers(reply, [0x10, 0x11, 0x12]) == {0x10: 7, 0x11: 8}
    assert proto.parse_registers(ack(proto.CMD_READ_ABD, u32(7), status=1), [0x10]) == {}


def test_the_mode_is_a_number_and_has_a_name():
    assert proto.parse_mode(ack(proto.CMD_READ_SYSTEM, u32(4))) == 4
    assert proto.parse_mode(ack(proto.CMD_READ_SYSTEM, u32(0x64))) == 0x64
    assert proto.parse_mode(ack(proto.CMD_READ_SYSTEM, b"\x01")) is None
    assert proto.parse_mode(ack(proto.CMD_READ_SYSTEM, u32(4), status=2)) is None
    assert proto.mode_name(4) == "energy (0x04)"
    assert proto.mode_name(0x64) == "normal (0x64)"
    assert proto.mode_name(0x07) == "0x07"


def test_the_enable_reply_holds_the_protocol_version_and_buffer_size():
    assert proto.parse_protocol(ack(proto.CMD_ENABLE_CONFIG, u16(2) + u16(256))) == (2, 256)
    assert proto.parse_protocol(ack(proto.CMD_ENABLE_CONFIG, u16(2))) is None
    assert proto.parse_protocol(ack(proto.CMD_ENABLE_CONFIG, u16(2) + u16(256), status=1)) is None


def test_the_protocol_module_imports_nothing_from_the_probe():
    import ast
    from pathlib import Path

    tree = ast.parse(Path(proto.__file__).read_text())
    imported = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported += [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            imported.append(("." * node.level) + (node.module or ""))
    assert sorted(imported) == ["dataclasses", "re"]


# --- The agent's copy ---


def test_the_agents_parser_is_a_verbatim_lift_of_this_one() -> None:
    # The agent's hardware/ld2420.py lifts this file, and nothing else keeps the two together. They must give equal
    # results for the same bytes, and share every constant and command.
    from wallcal_agent.hardware import ld2420 as agent

    for name in (
        "ACK_HEADER",
        "ACK_FOOTER",
        "ENERGY_HEADER",
        "ENERGY_FOOTER",
        "CMD_READ_VERSION",
        "CMD_READ_ABD",
        "CMD_WRITE_SYSTEM",
        "CMD_READ_SYSTEM",
        "CMD_END_CONFIG",
        "CMD_ENABLE_CONFIG",
        "PROTOCOL_VERSION",
        "ACK_BIT",
        "PARAM_MODE",
        "MODE_DEBUG",
        "MODE_ENERGY",
        "MODE_NORMAL",
        "GATES",
        "DEFAULT_GATE_METRES",
        "MAX_FRAME_DATA",
        "MAX_TEXT_LINE",
    ):
        assert getattr(agent, name) == getattr(proto, name), name
    assert agent.GATE_METRES == proto.DEFAULT_GATE_METRES
    assert agent.enable_config() == proto.enable_config()
    assert agent.end_config() == proto.end_config()
    assert agent.read_version() == proto.read_version()
    assert agent.set_mode(proto.MODE_ENERGY) == proto.set_mode(proto.MODE_ENERGY)

    streams = [
        energy_frame() + ack_frame(proto.CMD_ENABLE_CONFIG, 0, u16(2) + u16(64)) + b"ON\r\nRange 120\r\nhello\r\n",
        b"\x00\xff" + proto.ENERGY_HEADER + b"\xff\xff" + energy_frame(energy_data(0, 5)),
        energy_frame(bytes((1,)) + u16(90)) + ack_frame(proto.CMD_READ_VERSION, 0, u16(6) + b"v1.5.4"),
        b"x" * 300 + proto.ACK_HEADER[:3],
    ]
    for stream in streams:
        for chunk in (None, 1, 7):
            ours, theirs = Ld2420Parser(), agent.Ld2420Parser()
            if chunk is None:
                pieces = [stream]
            else:
                pieces = [stream[index : index + chunk] for index in range(0, len(stream), chunk)]
            assert [_as_tuple(i) for p in pieces for i in theirs.feed(p)] == [
                _as_tuple(i) for p in pieces for i in ours.feed(p)
            ]


def _as_tuple(item: object) -> tuple:
    """An item's type name and fields, so an item of the agent's class and one of the probe's can be compared."""
    return (type(item).__name__, *vars(item).values())
