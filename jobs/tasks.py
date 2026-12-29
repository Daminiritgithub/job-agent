"""Runs one step of the agent and records the result."""

import sys
from collections.abc import Callable
from datetime import datetime, timezone

from .api import Api, ApiError


def run_task(api: Api, kind: str, work: Callable[[], dict]) -> int:
    key = f"{kind}:{datetime.now(timezone.utc):%Y-%m-%dT%H:%M:%S}"
    start = api.post("/tasks/start", {"runKey": key, "kind": kind})
    if not start["claimed"]:
        print(f"Skipped {kind}: {start['reason']}.")
        return 0
    result, error = {}, None
    try:
        result = work()
    except (ApiError, ValueError) as problem:
        error = str(problem)
    api.post("/tasks/finish", {"runKey": key, "ok": error is None, "result": result, "error": error})
    print(f"{kind}: {error or dict(result) or 'nothing new'}", file=sys.stderr if error else sys.stdout)
    return 1 if error else 0


def load_context(api: Api) -> dict:
    context = api.post("/matching/context", {})
    if not context["facts"]:
        raise ValueError("Confirm your profile first. Only confirmed facts are used.")
    if not context["preferences"]:
        raise ValueError("Your job preferences are missing. The README explains how to add them.")
    return context
