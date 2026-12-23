"""Minimal ingest client for Agent Run Console. Standard library only.

    console = RunConsole("http://127.0.0.1:18790", token)
    with console.run("my-agent") as run:
        run.step("model_call", "plan", model="my-model", tokens_in=120, tokens_out=40)

Step fields are sent as given; the server redacts secret-looking values, but do not rely on it.
"""
from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone

_CAMEL = {"parent": "parentId", "tokens_in": "tokensIn", "tokens_out": "tokensOut",
          "duration_ms": "durationMs", "started_at": "startedAt"}


class ConsoleError(Exception):
    pass


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class RunConsole:
    def __init__(self, url: str, ingest_token: str, timeout: float = 10.0) -> None:
        self.url, self.token, self.timeout = url.rstrip("/"), ingest_token, timeout

    def post(self, path: str, body: dict, key: str | None = None) -> dict:
        """POST with up to three attempts. The same idempotency key makes a retry safe."""
        headers = {"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"}
        if key:
            headers["Idempotency-Key"] = key
        request = urllib.request.Request(self.url + path, json.dumps(body).encode(), headers)
        for attempt in range(3):
            try:
                with urllib.request.urlopen(request, timeout=self.timeout) as response:
                    return json.load(response)
            except urllib.error.HTTPError as err:
                if err.code < 500 or attempt == 2:
                    raise ConsoleError(f"{path}: HTTP {err.code} {err.read().decode(errors='replace')}") from None
            except OSError as err:
                if attempt == 2:
                    raise ConsoleError(f"{path}: {err}") from None
            time.sleep(0.5 * (attempt + 1))
        raise AssertionError("unreachable")

    def run(self, agent_name: str, *, started_at: str | None = None, metadata: dict | None = None) -> "Run":
        body = {"agentName": agent_name}
        if started_at:
            body["startedAt"] = started_at
        if metadata:
            body["metadata"] = metadata
        return Run(self, self.post("/v1/runs", body, uuid.uuid4().hex)["id"])


class Run:
    def __init__(self, console: RunConsole, run_id: str) -> None:
        self.console, self.id, self.ended = console, run_id, False

    def step(self, type: str, name: str, **fields) -> str:
        """Records one step and returns its id, usable as `parent` of later steps."""
        step = self.make_step(type, name, **fields)
        self.steps([step])
        return step["id"]

    @staticmethod
    def make_step(type: str, name: str, **fields) -> dict:
        step = {"id": fields.pop("id", None) or uuid.uuid4().hex, "type": type, "name": name}
        step.update({_CAMEL.get(k, k): v for k, v in fields.items() if v is not None})
        return step

    def steps(self, steps: list[dict]) -> dict:
        return self.console.post(f"/v1/runs/{self.id}/steps", {"steps": steps}, uuid.uuid4().hex)

    def end(self, status: str = "succeeded", *, error: str | None = None, ended_at: str | None = None) -> None:
        body = {"status": status}
        if error:
            body["error"] = error
        if ended_at:
            body["endedAt"] = ended_at
        self.console.post(f"/v1/runs/{self.id}/end", body)
        self.ended = True

    def __enter__(self) -> "Run":
        return self

    def __exit__(self, exc_type, exc, traceback) -> None:
        if not self.ended:
            self.end("failed" if exc_type else "succeeded", error=f"{exc_type.__name__}: {exc}" if exc_type else None)
