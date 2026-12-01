"""Placeholder: replaced by the real probe."""

import argparse

from .context import Context
from .report import Section


def add_arguments(parser: argparse.ArgumentParser) -> None:
    pass


def run(args: argparse.Namespace, ctx: Context) -> Section:
    return Section("camera probe")
