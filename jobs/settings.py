"""Finds the app's address and signing key."""

import os
import sys
from pathlib import Path

from .api import Api


def connect() -> Api | None:
    """Uses environment variables, or worker/.dev.vars when running on your own computer."""
    values = {}
    local = Path(__file__).parents[1] / "worker" / ".dev.vars"
    if "AGENT_KEY" not in os.environ and local.exists():
        for line in local.read_text(encoding="utf-8").splitlines():
            name, separator, value = line.partition("=")
            if separator and not name.startswith("#"):
                values[name.strip()] = value.strip()
    values |= os.environ
    if not values.get("AGENT_KEY") or not values.get("APP_ORIGIN"):
        print("Set AGENT_KEY and APP_ORIGIN first. The README explains how.", file=sys.stderr)
        return None
    return Api(values["APP_ORIGIN"], values["AGENT_KEY"])
