"""The LD2420's serial protocol: frames in, frames out, and nothing else.

This file is pure. Bytes go in, parsed frames come out, and command frames are built as bytes, so it is tested with
byte strings and never meets a serial port. It imports nothing from `hw_probe` (only the standard library), so that
the Pi agent's `hardware/ld2420.py` can lift it as it is (implementation plan P.2). `hw-probe ld2420` exists to check
this layout against the real sensor, and what it finds is recorded in `docs/hardware-findings.md`.

The layout is from the maker's datasheet and from ESPHome's `ld2420` component. Numbers are little-endian.

Commands and their replies share the LD2410's framing:

    FD FC FB FA   header
    nn nn         length: the bytes after it, up to the footer
    cc cc         command word (a reply carries it with 0x0100 added, then a status, 0 for success)
    ...           the command's value (a reply's data)
    04 03 02 01   footer

`CMD_ENABLE_CONFIG` (value: the protocol version, 2) must come first: the sensor ignores the rest until it has been
sent, and sends no reports while it is in configuration mode, until `CMD_END_CONFIG`. The sensor's settings are read
with `CMD_READ_ABD` (one u32 per register asked for: the gate range, the timeout and a "move" and a "still" threshold
for each gate) and its mode with `CMD_READ_SYSTEM` and `CMD_WRITE_SYSTEM` (the system parameter `PARAM_MODE`). The
command that writes the thresholds (0x0007) is deliberately not defined here: the probe, and the agent, never send it.

In energy mode the sensor streams a data frame, several times a second:

    F4 F3 F2 F1   header
    nn nn         length of the data, in bytes (35 on the firmware the layout is taken from)
    pp            presence: 0 nobody, otherwise someone
    dd dd         distance to the target, in centimetres
    ee ee  x 16   the energy of each distance gate, gate 0 first. Raw numbers (they reach the tens of thousands)
    F8 F7 F6 F5   footer

In normal mode the sensor sends text lines instead, ending with CR LF: `ON`, `OFF` and `Range 123` (centimetres).
Some firmware prints other lines too. The parser returns those as text it does not know, and tolerates them between
binary frames.
"""

import re
from dataclasses import dataclass

ACK_HEADER = bytes.fromhex("FDFCFBFA")
ACK_FOOTER = bytes.fromhex("04030201")
ENERGY_HEADER = bytes.fromhex("F4F3F2F1")
ENERGY_FOOTER = bytes.fromhex("F8F7F6F5")
_HEADERS = (ACK_HEADER, ENERGY_HEADER)
_FOOTERS = {ACK_HEADER: ACK_FOOTER, ENERGY_HEADER: ENERGY_FOOTER}
_HEADER_AT = re.compile(re.escape(ACK_HEADER) + b"|" + re.escape(ENERGY_HEADER))

# The commands the probe may send. (The one that writes the thresholds, 0x0007, is never sent.)
CMD_READ_VERSION = 0x0000
CMD_READ_ABD = 0x0008
CMD_WRITE_SYSTEM = 0x0012
CMD_READ_SYSTEM = 0x0013
CMD_END_CONFIG = 0x00FE
CMD_ENABLE_CONFIG = 0x00FF
# The protocol version that goes with `CMD_ENABLE_CONFIG`.
PROTOCOL_VERSION = 2
# A reply carries its command word with this bit added.
ACK_BIT = 0x0100
# The least a reply's data can be: the command word and the status.
MIN_ACK_BYTES = 4

# The system parameter that holds the output mode, and the modes.
PARAM_MODE = 0x0000
MODE_DEBUG = 0x00
MODE_ENERGY = 0x04
MODE_NORMAL = 0x64
MODE_NAMES = {MODE_DEBUG: "debug", MODE_ENERGY: "energy", MODE_NORMAL: "normal"}

# The registers `CMD_READ_ABD` reads: gates and a timeout, then a threshold for each gate.
REG_MIN_GATE = 0x0000
REG_MAX_GATE = 0x0001
REG_TIMEOUT = 0x0004
REG_MOVE_BASE = 0x0010
REG_STILL_BASE = 0x0020
# How many registers one command asks for. The sensor's buffer is small, so no more than this.
MAX_REGISTERS_PER_COMMAND = 16

# The sensor's distance gates.
GATES = 16
# How deep one gate is, in metres. This is an assumption (the datasheet's figure), and the probe checks it against
# the distances the sensor reports.
DEFAULT_GATE_METRES = 0.7

# What an energy frame's data holds: presence and distance, then the gates.
MIN_ENERGY_BYTES = 3
FULL_ENERGY_BYTES = MIN_ENERGY_BYTES + 2 * GATES
# The longest data a frame may claim. A real energy frame is 35 bytes, so a length far past this is noise that looks
# like a header, and waiting for it would stall the parser for no reason. This also caps the parser's buffer.
MAX_FRAME_DATA = 256
# The longest text line kept. A longer run without a line end is garbage.
MAX_TEXT_LINE = 64

_RANGE_LINE = re.compile(r"Range\s+(\d+)", re.IGNORECASE)


@dataclass(frozen=True)
class Ld2420Ack:
    """The sensor's reply to a command."""

    # The command it answers, as sent (without the 0x0100 bit a reply carries).
    command: int
    # 0 is success.
    status: int
    # What the command returns, after the status.
    data: bytes
    # The frame's whole data (the command word, the status and `data`), as received.
    raw: bytes = b""

    @property
    def ok(self) -> bool:
        return self.status == 0


@dataclass(frozen=True)
class Ld2420Energy:
    """One energy-mode frame. The distance is in centimetres, the energies are raw."""

    present: bool
    distance_cm: int
    # The energy of each gate, gate 0 first. Empty when the frame's data is too short to hold all 16.
    gates: tuple[int, ...]
    # How many bytes of data the frame carried, so a firmware with another layout shows up.
    data_length: int
    raw: bytes = b""


@dataclass(frozen=True)
class Ld2420Text:
    """One line of normal-mode text. `present` and `distance_cm` are None for a line that does not say."""

    text: str
    present: bool | None = None
    distance_cm: int | None = None
    raw: bytes = b""

    @property
    def known(self) -> bool:
        return self.present is not None or self.distance_cm is not None


@dataclass(frozen=True)
class Ld2420Unknown:
    """A frame with a good header and footer whose data is too short to be what its header says."""

    header: bytes
    raw: bytes


Ld2420Item = Ld2420Ack | Ld2420Energy | Ld2420Text | Ld2420Unknown


class Ld2420Parser:
    """Finds frames and text lines in a stream of bytes. Pure: no I/O, no clock.

    Bytes arrive in whatever pieces the serial port gives them, so a frame may be split anywhere, and the stream may
    start in the middle of one or hold garbage (a wrong baud rate, a sensor switched on mid-frame). `feed` keeps
    what it has not used yet and picks up from there. It never raises on any input.

    Between binary frames, complete lines of printable text are returned as `Ld2420Text`. A line with no end yet is
    kept until it has one. Anything else that is not in a frame is dropped.
    """

    def __init__(self) -> None:
        self._buffer = bytearray()

    def feed(self, data: bytes) -> list[Ld2420Item]:
        """Takes the next bytes and returns the items they complete, in order. Each is returned once."""
        buffer = self._buffer
        buffer += data
        items: list[Ld2420Item] = []
        while True:
            found = _HEADER_AT.search(buffer)
            if found is None:
                self._take_text(items)
                break
            if found.start() > 0:
                # Whatever is before the header: the lines that ended are text, the rest is garbage.
                items += _text_items(bytes(buffer[: found.start()]))
                del buffer[: found.start()]
            if len(buffer) < 6:
                break
            header = bytes(buffer[:4])
            length = buffer[4] | buffer[5] << 8
            if length > MAX_FRAME_DATA:
                # Not a frame's length, so this was not a header. Skip its first byte and look again: a real frame
                # may start inside it.
                del buffer[:1]
                continue
            total = 6 + length + 4
            if len(buffer) < total:
                break
            if bytes(buffer[total - 4 : total]) != _FOOTERS[header]:
                del buffer[:1]
                continue
            data_bytes = bytes(buffer[6 : 6 + length])
            del buffer[:total]
            items.append(_parse_ack(data_bytes) if header == ACK_HEADER else _parse_energy(data_bytes))
        return items

    def _take_text(self, items: list[Ld2420Item]) -> None:
        """No header in the buffer: the complete lines are text, and the end may be a line (or a header) not yet
        finished."""
        buffer = self._buffer
        end = buffer.rfind(b"\n")
        if end >= 0:
            items += _text_items(bytes(buffer[: end + 1]))
            del buffer[: end + 1]
        if len(buffer) > MAX_TEXT_LINE:
            del buffer[: len(buffer) - _partial_header_length(buffer)]


def _partial_header_length(buffer: bytearray) -> int:
    """How many bytes at the end of `buffer` could be the start of a header, longest first (0 if none)."""
    for size in range(len(ACK_HEADER) - 1, 0, -1):
        tail = bytes(buffer[-size:])
        if len(tail) == size and any(header.startswith(tail) for header in _HEADERS):
            return size
    return 0


def _text_items(chunk: bytes) -> list[Ld2420Item]:
    """The text lines that end inside `chunk` (what follows its last line end is not a line yet and is left out)."""
    items: list[Ld2420Item] = []
    for piece in chunk.split(b"\n")[:-1]:
        line = piece.strip()
        if line and len(line) <= MAX_TEXT_LINE and all(0x20 <= byte < 0x7F for byte in line):
            items.append(_parse_text(line))
    return items


def _parse_text(line: bytes) -> Ld2420Text:
    text = line.decode("ascii")
    word = text.upper()
    if word == "ON":
        return Ld2420Text(text, present=True, raw=line)
    if word == "OFF":
        return Ld2420Text(text, present=False, raw=line)
    ranged = _RANGE_LINE.fullmatch(text)
    if ranged is not None:
        return Ld2420Text(text, distance_cm=int(ranged.group(1)), raw=line)
    return Ld2420Text(text, raw=line)


def _parse_ack(data: bytes) -> Ld2420Ack | Ld2420Unknown:
    if len(data) < MIN_ACK_BYTES:
        return Ld2420Unknown(ACK_HEADER, data)
    word = data[0] | data[1] << 8
    return Ld2420Ack(command=word & ~ACK_BIT, status=data[2] | data[3] << 8, data=bytes(data[4:]), raw=data)


def _parse_energy(data: bytes) -> Ld2420Energy | Ld2420Unknown:
    """The frame's presence and distance, and its gates when all 16 fit. Whatever follows them is left alone."""
    if len(data) < MIN_ENERGY_BYTES:
        return Ld2420Unknown(ENERGY_HEADER, data)
    gates: tuple[int, ...] = ()
    if len(data) >= FULL_ENERGY_BYTES:
        gates = tuple(
            data[MIN_ENERGY_BYTES + 2 * gate] | data[MIN_ENERGY_BYTES + 2 * gate + 1] << 8 for gate in range(GATES)
        )
    return Ld2420Energy(
        present=data[0] != 0, distance_cm=data[1] | data[2] << 8, gates=gates, data_length=len(data), raw=data
    )


# --- Building commands ---


def _u16(value: int) -> bytes:
    return value.to_bytes(2, "little")


def _u32(value: int) -> bytes:
    return value.to_bytes(4, "little")


def command_frame(command: int, value: bytes = b"") -> bytes:
    """The bytes to send for a command: header, length, command word, its value, footer."""
    return ACK_HEADER + _u16(2 + len(value)) + _u16(command) + value + ACK_FOOTER


def enable_config() -> bytes:
    return command_frame(CMD_ENABLE_CONFIG, _u16(PROTOCOL_VERSION))


def end_config() -> bytes:
    return command_frame(CMD_END_CONFIG)


def read_version() -> bytes:
    return command_frame(CMD_READ_VERSION)


def set_mode(mode: int) -> bytes:
    """Writes the output mode (`MODE_ENERGY`, `MODE_NORMAL`, ...). It takes effect when configuration mode ends."""
    return command_frame(CMD_WRITE_SYSTEM, _u16(PARAM_MODE) + _u32(mode))


def read_mode() -> bytes:
    return command_frame(CMD_READ_SYSTEM, _u16(PARAM_MODE))


def read_registers(registers: list[int]) -> bytes:
    """Reads these registers (at most `MAX_REGISTERS_PER_COMMAND`). This only reads: there is no write here."""
    return command_frame(CMD_READ_ABD, b"".join(_u16(register) for register in registers))


def move_register(gate: int) -> int:
    return REG_MOVE_BASE + gate


def still_register(gate: int) -> int:
    return REG_STILL_BASE + gate


# --- Reading replies ---


def parse_protocol(ack: Ld2420Ack) -> tuple[int, int] | None:
    """The protocol version and buffer size in the reply to `CMD_ENABLE_CONFIG`, or None if it failed or is short."""
    if not ack.ok or len(ack.data) < 4:
        return None
    return ack.data[0] | ack.data[1] << 8, ack.data[2] | ack.data[3] << 8


def parse_version(ack: Ld2420Ack) -> str | None:
    """The firmware version in the reply to `CMD_READ_VERSION` (a length, then ASCII, such as `v1.5.4`), or None if
    it failed or holds no text."""
    data = ack.data
    if not ack.ok or len(data) < 2:
        return None
    length = data[0] | data[1] << 8
    text = data[2 : 2 + length].decode("ascii", errors="replace").strip("\x00 \r\n")
    return text or None


def parse_registers(ack: Ld2420Ack, registers: list[int]) -> dict[int, int]:
    """The values in the reply to `CMD_READ_ABD`, by register. Only the registers the reply is long enough to hold are
    in it, so a failed or short reply gives fewer, or none."""
    if not ack.ok:
        return {}
    values: dict[int, int] = {}
    for index, register in enumerate(registers):
        chunk = ack.data[4 * index : 4 * index + 4]
        if len(chunk) < 4:
            break
        values[register] = int.from_bytes(chunk, "little")
    return values


def parse_mode(ack: Ld2420Ack) -> int | None:
    """The mode in the reply to `CMD_READ_SYSTEM` for `PARAM_MODE`, or None if it failed or is too short."""
    if not ack.ok or len(ack.data) < 4:
        return None
    return int.from_bytes(ack.data[:4], "little")


def mode_name(mode: int) -> str:
    """ "energy (0x04)", or just the number for a mode this does not know."""
    name = MODE_NAMES.get(mode)
    return f"{name} (0x{mode:02X})" if name else f"0x{mode:02X}"
