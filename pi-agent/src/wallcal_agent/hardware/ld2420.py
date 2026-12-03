"""The LD2420 read over its serial port: presence, the distance to the person and how strong each distance gate is.

The LD2420's OT1 pin is a yes or no from the sensor's own thresholds, which the Pi can't see. Over UART, in the sensor's
energy mode, it streams a frame several times a second with whether it sees someone, how far away, and the energy in
each of its 16 distance gates. With those the agent can draw its own zone (`min_m` to `max_m`), use its own "arrive" and
"stay" thresholds, and know the distance. See docs/presence-sensing-plan.md, section 3.

This file has three parts. The first is the protocol: `Ld2420Parser` and the functions that build commands and read
replies. They are pure (bytes in, items out), so they are tested with byte strings and never meet a serial port. They
are lifted as they are from `tools/hw-probe/hw_probe/ld2420_protocol.py`, which `hw-probe ld2420` uses to check the
layout against the real sensor, and a test in that tool keeps the two copies equal. The second is `Ld2420Zone`: also
pure, it turns one frame into "someone is here, how sure, how far". The third is `Ld2420Uart`, which owns the port and
one reader thread, talks to the sensor to put it in energy mode and feeds the parser. It uses pyserial.

The agent sends the sensor four commands: enable configuration, read the version, write the output mode (energy) and end
configuration. It never writes the sensor's thresholds (that command is not defined here), so the sensor's own settings
are left as they are.

The text below is the protocol, as the probe's file describes it.

The layout is from the maker's datasheet and from ESPHome's `ld2420` component. Numbers are little-endian.

Commands and their replies share the LD2410's framing:

    FD FC FB FA   header
    nn nn         length: the bytes after it, up to the footer
    cc cc         command word (a reply carries it with 0x0100 added, then a status, 0 for success)
    ...           the command's value (a reply's data)
    04 03 02 01   footer

`CMD_ENABLE_CONFIG` (value: the protocol version, 2) must come first: the sensor ignores the rest until it has been
sent, and sends no reports while it is in configuration mode, until `CMD_END_CONFIG`.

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

import logging
import re
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Any

from ..fusion import Evidence
from . import PresenceError

logger = logging.getLogger(__name__)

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


# --- The zone: one frame in, one reading out ---

# How deep one gate is, in metres: the protocol's assumption, under the name the zone and the config use.
GATE_METRES = DEFAULT_GATE_METRES
# How far the sensor sees: all its gates.
RANGE_METRES = GATES * GATE_METRES

# The maker's factory thresholds, as ESPHome's ld2420 component lists them, per gate (gate 0 first). The sensor calls
# them "move" and "still"; here they are the level that makes someone arrive and the lower level that keeps them. They
# are used when the config gives none, so the sensor is no worse than it is out of the box.
FACTORY_ARRIVE = (60000, 30000, 400, 250, 250, 250, 250, 250, 250, 250, 250, 250, 250, 250, 250, 250)
FACTORY_STAY = (40000, 20000, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 200)
# The baud rates tried when the config says `auto`, most likely first (the LD2420 leaves the factory at 115200).
BAUD_CANDIDATES = (115200, 256000, 57600, 230400, 460800, 9600)

# When a threshold is 0, any energy at all is well over it, but a ratio can't be taken. This counts as "twice".
_ZERO_THRESHOLD_RATIO = 2.0


@dataclass(frozen=True)
class Reading:
    """What the zone makes of one frame."""

    present: bool
    # 0 to 1: how sure the zone is of `present`.
    confidence: float
    # The distance to the person, in metres, when there is one and it is inside the zone.
    distance_m: float | None


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def gate_in_zone(gate: int, min_m: float, max_m: float) -> bool:
    """Whether a gate counts for the zone `[min_m, max_m]`: any of the gate's slice of distance overlaps it."""
    return gate * GATE_METRES <= max_m and (gate + 1) * GATE_METRES > min_m


class Ld2420Zone:
    """Decides from a frame whether someone is in the part of the room that counts. Pure: no I/O, no clock.

    A gate is a slice of distance in front of the sensor. Gate g covers `[g * 0.7, (g + 1) * 0.7)` metres, and it counts
    when any of that overlaps `[min_m, max_m]`, so a person at the edge of the zone is still seen by the gate they
    stand in. Only counted gates are looked at, so the far end of a hall, or the room behind a stud wall, can't wake the
    screen.

    With gate energies (a full energy frame) the zone uses two levels per gate, like a thermostat. While nobody is
    there, someone arrives when a counted gate is strictly above its `arrive` level. While someone is there, they stay
    as long as a counted gate is strictly above its lower `stay` level, so a person sitting still, who gives less
    energy than one walking in, isn't lost. The confidence says how far past (or under) the level in use the strongest
    gate was: a gate at twice its level, or more, is as sure as it gets, and one right at it is half sure.

    Without gate energies (a frame too short to hold them, or the text lines of normal mode) there are no levels to
    apply, so the sensor's own yes or no stands, except that it is not believed when the distance it last gave is
    outside the zone. `reset()` forgets everything, for a sensor that has been opened again.
    """

    def __init__(self, min_m: float, max_m: float, arrive: Sequence[int], stay: Sequence[int]) -> None:
        self._min_m = min_m
        self._max_m = max_m
        self._arrive = tuple(arrive)
        self._stay = tuple(stay)
        self._counted = tuple(gate for gate in range(GATES) if gate_in_zone(gate, min_m, max_m))
        self.reset()

    def reset(self) -> None:
        """Forgets what it has seen: that someone is there, the last distance, and the sensor's last ON or OFF."""
        self._present = False
        self._distance_m: float | None = None
        self._flag: bool | None = None

    def from_energy(self, frame: Ld2420Energy) -> Reading:
        """The reading for one energy frame."""
        self._distance_m = frame.distance_cm / 100
        if len(frame.gates) != GATES:
            present = self._flag_in_zone(frame.present)
            return Reading(present, 1.0, self._distance_for(present, frame.present))
        levels = self._stay if self._present else self._arrive
        ratio = 0.0
        over = False
        for gate in self._counted:
            energy, level = frame.gates[gate], levels[gate]
            over = over or energy > level
            if level > 0:
                ratio = max(ratio, energy / level)
            elif energy > 0:
                ratio = max(ratio, _ZERO_THRESHOLD_RATIO)
        self._present = over
        confidence = _clamp(ratio / 2 if over else 1 - ratio / 2, 0.5, 1.0)
        return Reading(over, confidence, self._distance_for(over, frame.present))

    def from_text(self, line: Ld2420Text) -> Reading | None:
        """The reading for one line of normal-mode text. None for a line that says nothing (or a distance before the
        sensor has said ON or OFF: a distance alone isn't a reading)."""
        if line.present is not None:
            self._flag = line.present
        if line.distance_cm is not None:
            self._distance_m = line.distance_cm / 100
        if line.present is None and line.distance_cm is None:
            return None
        if self._flag is None:
            return None
        present = self._flag_in_zone(self._flag)
        return Reading(present, 1.0, self._distance_for(present, self._flag))

    def _in_zone(self, distance_m: float) -> bool:
        return self._min_m <= distance_m <= self._max_m

    def _flag_in_zone(self, flag: bool) -> bool:
        """The sensor's own yes or no, but no when the last distance it gave is outside the zone."""
        if not flag:
            return False
        return self._distance_m is None or self._in_zone(self._distance_m)

    def _distance_for(self, present: bool, flag: bool) -> float | None:
        if present and flag and self._distance_m is not None and self._in_zone(self._distance_m):
            return self._distance_m
        return None


# --- The port and its reader thread ---

# How long one read waits for a byte, and so how often the reader thread looks at the clock and at `stop()`.
READ_TIMEOUT = 1.0
READ_SIZE = 256
# How long to wait before opening the port again after it failed.
RETRY_SECONDS = 5.0
# Frames come several times a second, so ten seconds with none means the wiring is wrong or the sensor has stopped.
SILENCE_SECONDS = 10.0
# How long to wait for the sensor to say anything after the first command at one baud rate, before trying the next.
BAUD_WAIT_SECONDS = 0.6
# How long to wait for the answer to one setup command, before sending it once more.
ACK_SECONDS = 0.5
# How long `stop()` waits for the reader thread: a read that has just begun, plus a little.
STOP_TIMEOUT = READ_TIMEOUT + 2.0
# How much of the library's own message goes into the error, so a log line stays one line.
MAX_ERROR_TEXT = 200


def _default_port(device: str, baud: int, timeout: float) -> Any:
    """A real serial port. pyserial is imported here, so everything else works without it."""
    import serial

    return serial.Serial(device, baud, timeout=timeout)


# Opens a port: (device, baud, read timeout in seconds). What it returns has `read(size) -> bytes`, `write(data)` and
# `close()`.
PortFactory = Callable[[str, int, float], Any]


class _Stopped(Exception):
    """Raised inside the reader thread to leave whatever it is doing when `stop()` has been called."""


class _NotHeard(Exception):
    """Setup heard nothing from the sensor at any baud rate. The message is the log line."""


class Ld2420Uart:
    """The LD2420 on a serial port, read by one thread. It is an `EvidenceInput`: it says what it sees, with how sure it
    is and how far away, and leaves the debouncing to the fusion.

    `start` opens the port at the first baud rate to try (the one given, or 115200 for `auto`), so a port that isn't
    there is an error at once. Everything else, including all the talking to the sensor, happens on the thread, so
    starting never holds up the agent.

    Every time the port is opened the thread sets the sensor up. For each baud rate to try (just one when it is given)
    it sends "enable configuration" and listens: an answer, an energy frame or a known text line means the sensor is
    there at that rate. If it is, and it answered, the thread reads its version, writes energy mode and ends
    configuration. A sensor that never answers (an old firmware, or one already streaming) is still read if it sends
    frames; if the sensor refuses energy mode the thread warns once and goes on, with the text lines it then sends.
    If it is heard at no baud rate, that is a failure like a lost port: one warning, then it waits and starts again.

    The thread then calls `on_evidence` for every energy frame and every line of text that says something. If the port
    fails, or setup does, it warns once, closes the port and opens it again after `retry` seconds, for as long as it
    runs. If the port is open but no frame arrives for `silence` seconds it warns once. In both cases it reports the
    input as unhealthy (once) so the fusion leaves it out: a dead sensor must never read as an empty room. The first
    frame after is healthy again.

    The agent does not put the sensor back in normal mode when it stops.

    `on_frame`, when given, is called on the reader thread with every energy frame and the time it was read (the same
    clock stamp as the evidence), before the zone sees it: for `wallcal-agent calibrate`, which needs the raw gate
    energies. An error in it is logged and the thread carries on.

    `port_factory`, the times and `clock` are there for tests: a fake port, and times short enough to wait for.
    """

    def __init__(
        self,
        device: str,
        baud: int | None,
        zone: Ld2420Zone,
        *,
        on_frame: Callable[[Ld2420Energy, float], None] | None = None,
        port_factory: PortFactory = _default_port,
        retry: float = RETRY_SECONDS,
        silence: float = SILENCE_SECONDS,
        ack_timeout: float = ACK_SECONDS,
        baud_wait: float = BAUD_WAIT_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._device = device
        self._bauds = BAUD_CANDIDATES if baud is None else (baud,)
        self._zone = zone
        self._on_frame = on_frame
        self._port_factory = port_factory
        self._retry = retry
        self._silence = silence
        self._ack_timeout = ack_timeout
        self._baud_wait = baud_wait
        self._clock = clock
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        # Used by the reader thread only, once it runs.
        self._port: Any = None
        self._on_evidence: Callable[[Evidence], None] = lambda evidence: None
        self._healthy = True
        self._backlog: list[Ld2420Item] = []

    def start(self, on_evidence: Callable[[Evidence], None]) -> None:
        """Opens the port and starts reading. Raises PresenceError if the port can't be opened: not there, no
        permission (the service user needs the `dialout` group), in use, or pyserial missing."""
        self.stop()
        self._port = self._open(self._bauds[0])
        self._on_evidence = on_evidence
        self._healthy = True
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, args=(self._stop,), name="wallcal-ld2420", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        """Stops the thread and lets go of the port. Safe to call twice, or before `start`."""
        thread, self._thread = self._thread, None
        self._stop.set()
        if thread is None:
            return
        thread.join(timeout=STOP_TIMEOUT)
        if thread.is_alive():
            logger.debug("The LD2420 reader is still reading; not waiting for it")

    def _open(self, baud: int) -> Any:
        try:
            return self._port_factory(self._device, baud, READ_TIMEOUT)
        except Exception as error:
            raise PresenceError(_short(error)) from None

    def _drop_port(self) -> None:
        port, self._port = self._port, None
        _close_port(port)

    def _report(self, evidence: Evidence) -> None:
        try:
            self._on_evidence(evidence)
        except Exception:
            logger.exception("The LD2420 evidence handler failed")

    def _report_frame(self, frame: Ld2420Energy, at: float) -> None:
        if self._on_frame is None:
            return
        try:
            self._on_frame(frame, at)
        except Exception:
            logger.exception("The LD2420 frame handler failed")

    def _go_unhealthy(self) -> None:
        """Says once that the sensor can't be relied on, until it next sends a frame."""
        if self._healthy:
            self._healthy = False
            self._report(Evidence(present=None, confidence=0.0, healthy=False, at=self._clock()))

    def _run(self, stop: threading.Event) -> None:
        """The reader thread. `self._port` is the one `start` opened; it is None between a failure and the next open."""
        # The last failure message, so a failure that goes on and on is a warning once and then debug lines.
        failure: str | None = None
        try:
            while not stop.is_set():
                try:
                    parser = self._set_up(stop)
                    if failure is not None:
                        logger.info("Reading the LD2420 on %s again", self._device)
                        failure = None
                    self._zone.reset()
                    self._read(parser, stop)
                except _Stopped:
                    return
                except Exception as error:
                    if isinstance(error, PresenceError):
                        text = f"Could not open {self._device}: {error}"
                    elif isinstance(error, _NotHeard):
                        text = str(error)
                    else:
                        text = f"Lost the LD2420 on {self._device}: {_short(error)}"
                    failure = self._note_failure(failure, text)
                    self._drop_port()
                    self._go_unhealthy()
                    if stop.wait(self._retry):
                        return
        finally:
            self._drop_port()

    def _set_up(self, stop: threading.Event) -> Ld2420Parser:
        """Opens the port (unless `start` already has) and finds the sensor and puts it in energy mode. Returns the
        parser that has been reading the port. Raises `_NotHeard` if the sensor answers at no baud rate, `PresenceError`
        if the port can't be opened, `_Stopped` if the agent stops meanwhile, and whatever the port raises."""
        for baud in self._bauds:
            if self._port is None:
                self._port = self._open(baud)
            parser = Ld2420Parser()
            self._backlog = []
            heard, acked = self._hear(parser, stop)
            if heard:
                if acked:
                    self._configure(parser, baud, stop)
                    # What it sent before taking energy mode (the ON and OFF lines of normal mode, which is how it
                    # leaves the factory) is out of date, and would read as text-only firmware.
                    self._backlog = []
                else:
                    logger.info(
                        "LD2420 on %s at %d baud did not answer commands; reading what it sends", self._device, baud
                    )
                return parser
            self._drop_port()
        rates = ", ".join(str(baud) for baud in self._bauds)
        raise _NotHeard(f"The LD2420 on {self._device} did not answer at {rates} baud")

    def _hear(self, parser: Ld2420Parser, stop: threading.Event) -> tuple[bool, bool]:
        """Sends "enable configuration" (twice at most) and listens after each. Returns (the sensor was heard, it
        answered). Heard is an answer, an energy frame or a known line of text."""
        heard = False
        for _ in range(2):
            self._port.write(enable_config())
            deadline = time.monotonic() + self._baud_wait
            while time.monotonic() < deadline:
                for item in self._read_items(parser, stop):
                    if isinstance(item, Ld2420Ack) and item.command == CMD_ENABLE_CONFIG:
                        return True, item.ok
                    heard = heard or _is_data(item)
        return heard, False

    def _configure(self, parser: Ld2420Parser, baud: int, stop: threading.Event) -> None:
        """Reads the version, writes energy mode and ends configuration. Never raises for a sensor that doesn't answer:
        it says so, once, and setup carries on."""
        version_ack = self._command(parser, read_version(), CMD_READ_VERSION, stop)
        version = parse_version(version_ack) if version_ack is not None else None
        mode_ack = self._command(parser, set_mode(MODE_ENERGY), CMD_WRITE_SYSTEM, stop)
        # Configuration mode must end whatever happened above, or the sensor stays silent.
        end_ack = self._command(parser, end_config(), CMD_END_CONFIG, stop)
        if mode_ack is None or not mode_ack.ok or end_ack is None or not end_ack.ok:
            logger.warning(
                "The LD2420 on %s did not accept energy mode, so it may send text lines instead: the zone then "
                "applies to the distance only",
                self._device,
            )
        logger.info(
            "LD2420 on %s at %d baud, firmware %s", self._device, baud, version if version is not None else "unknown"
        )

    def _command(self, parser: Ld2420Parser, frame: bytes, command: int, stop: threading.Event) -> Ld2420Ack | None:
        """Sends one command and waits `ack_timeout` for its reply, and once more after sending it again. None if it
        never came."""
        for _ in range(2):
            self._port.write(frame)
            deadline = time.monotonic() + self._ack_timeout
            while time.monotonic() < deadline:
                for item in self._read_items(parser, stop):
                    if isinstance(item, Ld2420Ack) and item.command == command:
                        return item
        return None

    def _read_items(self, parser: Ld2420Parser, stop: threading.Event, keep: bool = True) -> list[Ld2420Item]:
        """The items in the next read. With `keep` (during setup) the frames and text among them are also put aside in
        `self._backlog`, for `_read` to report first: a sensor that is already streaming doesn't lose what it sent while
        it was being set up."""
        if stop.is_set():
            raise _Stopped
        items = parser.feed(self._port.read(READ_SIZE))
        if keep:
            self._backlog += [item for item in items if _is_data(item)]
        return items

    def _read(self, parser: Ld2420Parser, stop: threading.Event) -> None:
        """Reads frames until the port fails (it raises) or the agent stops (`_Stopped`)."""
        last_data = self._clock()
        silent = False
        energy_seen = False
        text_warned = False
        items, self._backlog = self._backlog, []
        while True:
            for item in items:
                reading: Reading | None
                if isinstance(item, Ld2420Energy):
                    energy_seen = True
                    last_data = self._clock()
                    self._report_frame(item, last_data)
                    reading = self._zone.from_energy(item)
                elif isinstance(item, Ld2420Text) and item.known:
                    if item.present is not None and not energy_seen and not text_warned:
                        text_warned = True
                        logger.warning(
                            "The LD2420 on %s sends text, not energy frames: no gate energies, so the thresholds are "
                            "not used and the zone applies to the distance only",
                            self._device,
                        )
                    last_data = self._clock()
                    reading = self._zone.from_text(item)
                else:
                    continue
                if silent:
                    logger.info("Frames are coming from the LD2420 again")
                    silent = False
                if reading is not None:
                    self._healthy = True
                    self._report(Evidence(reading.present, reading.confidence, True, reading.distance_m, at=last_data))
            if not silent and self._clock() - last_data >= self._silence:
                silent = True
                logger.warning(
                    "No frames from the LD2420 on %s for %g s; check the wiring", self._device, self._silence
                )
                self._go_unhealthy()
            items = self._read_items(parser, stop, keep=False)

    def _note_failure(self, previous: str | None, text: str) -> str:
        """Warns about a failure, but not the same one again: a cable that stays out would fill the journal."""
        if text == previous:
            logger.debug("%s", text)
        else:
            logger.warning("%s; trying again in %g s", text, self._retry)
        return text


def _is_data(item: Ld2420Item) -> bool:
    """Whether an item is something the sensor says by itself: an energy frame, or a line of text it knows."""
    return isinstance(item, Ld2420Energy) or (isinstance(item, Ld2420Text) and item.known)


def _close_port(port: Any) -> None:
    if port is None:
        return
    try:
        port.close()
    except Exception as error:
        logger.debug("Could not close the serial port cleanly: %s", _short(error))


def _short(error: Exception) -> str:
    """What went wrong, on one line: the library's message when it has one, otherwise the kind of error."""
    text = " ".join(str(error).split())
    if text == "":
        return type(error).__name__
    return text if len(text) <= MAX_ERROR_TEXT else text[:MAX_ERROR_TEXT] + "..."
