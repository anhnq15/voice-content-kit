"""Measure the pinned wrapper using public fixture data and an isolated workspace."""
import asyncio
import json
import os
import secrets
import shutil
import stat
import sys
import tempfile
import time
from pathlib import Path
from unittest.mock import patch

import httpx
from ai_cli_wrapper.api import create_app
from ai_cli_wrapper.config import Client, Config, Provider, Workspace

OUTPUT = Path(".scratch/m0")
ROOT = Path(__file__).resolve().parents[1]
KEY_ENV = "M0_FIXTURE_CALLER_TOKEN"


async def request(app, request_body, token=None):
    started = time.perf_counter()
    request_bytes = json.dumps(request_body).encode()
    response = {"status": None, "events": {}, "responseBytes": 0}
    chunks = []

    request_pending = True

    async def receive():
        nonlocal request_pending
        if request_pending:
            request_pending = False
            return {"type": "http.request", "body": request_bytes, "more_body": False}
        await asyncio.Future()

    async def send(message):
        if message["type"] == "http.response.start":
            response["status"] = message["status"]
            return
        raw = message.get("body", b"")
        chunks.append(raw)
        response["responseBytes"] += len(raw)
        if message.get("more_body") and raw.startswith(b"event: "):
            label, data = raw.decode().splitlines()[:2]
            response["events"].setdefault(label[7:], round(time.perf_counter() - started, 4))
            if label == "event: error":
                response["errorCode"] = json.loads(data[6:])["code"]

    headers = [(b"content-type", b"application/json")]
    if token:
        headers.append((b"authorization", ("Bearer " + token).encode()))
    await app({
        "type": "http", "http_version": "1.1", "asgi": {"spec_version": "2.4"},
        "method": "POST", "scheme": "http", "path": "/v1/runs",
        "query_string": b"", "headers": headers, "server": ("fixture", 80),
        "client": ("fixture", 1),
    }, receive, send)
    response["totalSeconds"] = round(time.perf_counter() - started, 4)
    return response, b"".join(chunks)


def body(prompt, *, provider="demo", stream=True):
    return {"workspace_id": "demo" if provider == "demo" else "m0",
            "provider": provider, "prompt": prompt, "stream": stream}


async def run_fixture(prompt):
    demo = create_app(Config())
    report = {}
    for name in ("slidePrompt", "legacySlide", "framePlan", "frameHtml"):
        payload = (OUTPUT / (name + ".txt")).read_text()
        report[name], _ = await request(demo, body(payload))
    assert list(report["slidePrompt"]["events"]) == ["run.started", "text.delta", "run.completed"]
    assert report["legacySlide"]["status"] == report["framePlan"]["status"] == 422
    assert report["frameHtml"]["status"] == 200
    for size, expected in ((12000, 200), (12001, 422)):
        response, _ = await request(demo, body("ệ" * size, stream=False))
        assert response["status"] == expected
    report["boundaryCodePoints"] = {"12000": 200, "12001": 422}

    with tempfile.TemporaryDirectory(prefix="contentkit-m0-wrapper-") as directory:
        workspace = Path(directory)
        token = secrets.token_urlsafe(32)
        provider = workspace / "provider"
        home = workspace / "state"
        home.mkdir()
        provider.write_text(
            f"#!{sys.executable}\n"
            "import json, sys, time\n"
            "oversize = sys.stdin.read().endswith('M0_OUTPUT_LIMIT')\n"
            "if not oversize: time.sleep(1.4)\n"
            "text = 'x' * 2_000_001 if oversize else 'fixture'\n"
            "print(json.dumps({'type':'item.completed','item':{'type':'agent_message','text':text}}))\n"
        )
        provider.chmod(stat.S_IRUSR | stat.S_IWUSR | stat.S_IXUSR)
        config = Config(
            providers={"codex": Provider(str(provider), home)},
            workspaces={"m0": Workspace(workspace, (), None)},
            clients={"m0": Client(KEY_ENV, frozenset({"m0"}), frozenset({"codex"}))},
            timeout_seconds=1, max_parallel=1,
        )
        app = create_app(config)
        with patch.dict(os.environ, {KEY_ENV: token}):
            pending = asyncio.create_task(request(app, body(prompt, provider="codex"), token))
            await asyncio.sleep(0.1)
            report["busyJSON"], _ = await request(app, body(prompt, provider="codex", stream=False), token)
            report["busySSE"], _ = await request(app, body(prompt, provider="codex"), token)
            report["timeoutSSE"], _ = await pending
            report["timeoutJSON"], _ = await request(app, body(prompt, provider="codex", stream=False), token)
            report["outputLimit"], _ = await request(app, body("M0_OUTPUT_LIMIT", provider="codex"), token)
        assert report["busyJSON"]["status"] == 429
        assert report["busySSE"]["errorCode"] == "busy"
        assert report["timeoutSSE"]["errorCode"] == "timeout"
        assert report["timeoutJSON"]["status"] == 504
        assert report["outputLimit"]["errorCode"] == "output_limit"
    return report


async def run_live(prompt, binary, auth_file):
    with tempfile.TemporaryDirectory(prefix="contentkit-m0-live-") as directory:
        temp = Path(directory)
        home = temp / "provider"
        workspace = temp / "workspace"
        (home / ".codex").mkdir(parents=True)
        workspace.mkdir()
        isolated_auth = home / ".codex" / "auth.json"
        shutil.copyfile(auth_file, isolated_auth)
        isolated_auth.chmod(0o600)
        token = secrets.token_urlsafe(32)
        config = Config(
            providers={"codex": Provider(str(binary.resolve()), home)},
            workspaces={"m0": Workspace(workspace, (), None)},
            clients={"m0": Client(KEY_ENV, frozenset({"m0"}), frozenset({"codex"}))},
        )
        with patch.dict(os.environ, {KEY_ENV: token}):
            app = create_app(config)
            # Use the isolated ASGI client for authenticated provider dispatch.
            catalog_transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=catalog_transport, base_url="http://m0") as client:
                result = await client.get("/v1/catalog", headers={"Authorization": "Bearer " + token})
                assert result.status_code == 200 and any(
                    item["workspace_id"] == "m0" and item["provider"] == "codex"
                    for item in result.json()["entries"])
            report, events = await request(app, body(prompt, provider="codex"), token)
        if "run.completed" not in report["events"]:
            print(json.dumps(report, ensure_ascii=False, indent=2))
            return 1
        text = "".join(json.loads(event.splitlines()[1][6:])["text"]
                       for event in events.decode().split("\n\n") if event.startswith("event: text.delta\n"))
        (OUTPUT / "live-slide.txt").write_text(text)
        report["completionBytes"] = len(text.encode())
        print(json.dumps(report, ensure_ascii=False, indent=2))
        (OUTPUT / "live-wrapper.json").write_text(json.dumps(report, indent=2) + "\n")
        return 0


if __name__ == "__main__":
    os.chdir(ROOT)
    prompt = (OUTPUT / "slidePrompt.txt").read_text()
    if len(sys.argv) == 4 and sys.argv[1] == "--live":
        raise SystemExit(asyncio.run(run_live(prompt, Path(sys.argv[2]), Path(sys.argv[3]))))
    measurements = asyncio.run(run_fixture(prompt))
    (OUTPUT / "wrapper-fixture.json").write_text(json.dumps(measurements, indent=2) + "\n")
    print(json.dumps(measurements, indent=2))
