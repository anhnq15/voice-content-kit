"""Run the packaged CLI contract against the baseline wrapper on loopback."""
import argparse
import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import uvicorn
from ai_cli_wrapper.api import create_app
from ai_cli_wrapper.config import Client, Config, Provider, Workspace

ROOT = Path(__file__).resolve().parents[1]
KEY_ENV = "CONTENTKIT_M1_FIXTURE_TOKEN"


def check(binary, auth, cli, url, media_config=None):
    with tempfile.TemporaryDirectory(prefix="contentkit-m1-wrapper-") as directory:
        temp = Path(directory)
        home = temp / "provider"
        workspace = temp / "workspace"
        home.mkdir()
        workspace.mkdir()
        if binary:
            (home / ".codex").mkdir()
            isolated_auth = home / ".codex" / "auth.json"
            shutil.copyfile(auth, isolated_auth)
            isolated_auth.chmod(0o600)
        else:
            binary = temp / "fixture-provider"
            binary.write_text(
                f"#!{sys.executable}\n"
                "import json, sys\n"
                "from pathlib import Path\n"
                "sys.stdin.read()\n"
                f"text = Path({str(ROOT / 'fixtures/m0/slide/plan.json')!r}).read_text()\n"
                "print(json.dumps({'type':'item.completed','item':{'type':'agent_message','text':text}}))\n"
            )
            binary.chmod(0o700)

        os.environ[KEY_ENV] = secrets.token_urlsafe(32)
        wrapper = Config(
            providers={"codex": Provider(str(binary), home)},
            workspaces={"m1": Workspace(workspace, (), None)},
            clients={"m1": Client(KEY_ENV, frozenset({"m1"}), frozenset({"codex"}))},
        )
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
            server = uvicorn.Server(uvicorn.Config(create_app(wrapper), lifespan="off", log_level="warning"))
            thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
            thread.start()
            try:
                deadline = time.monotonic() + 5
                while not server.started:
                    if time.monotonic() >= deadline or not thread.is_alive():
                        raise RuntimeError("Wrapper failed to start on loopback")
                    time.sleep(0.01)
                data = temp / "Dữ liệu M1"
                config = data / "contentkit.yaml"

                def run(*args):
                    result = subprocess.run([str(cli), *args], cwd=temp, capture_output=True, text=True,
                                            timeout=600 if media_config else 130)
                    if result.returncode:
                        raise RuntimeError(result.stderr.strip())
                    return json.loads(result.stdout)

                starter = run("init", "--dir", str(data))["starter"]
                config.write_text(json.dumps({
                    **(media_config or {}),
                    "schemaVersion": 1,
                    "ai": {
                        "active": "wrapper",
                        "profiles": {"wrapper": {
                            "transport": "ai-cli-wrapper", "baseUrl": f"http://127.0.0.1:{port}",
                            "tokenEnv": KEY_ENV, "provider": "codex", "workspaceId": "m1", "stream": True,
                        }},
                    },
                }))
                assert run("doctor", "--config", str(config))["ok"]
                source = ("--url", url) if url else ("--text", (ROOT / "fixtures/m0/source.txt").read_text())
                start = time.monotonic()
                manifest = run("run" if media_config else "generate", "--config", str(config),
                               "--template-path", starter, *source)
                if media_config:
                    assert manifest["video"]["state"] == "completed"
                    resumed = run("resume", "--config", str(config), "--run-id", manifest["id"])
                    assert len(resumed["attempts"]) == 1 and resumed["video"]["sha256"] == manifest["video"]["sha256"]
                first_attempt = manifest["attempts"][0]
                assert manifest["state"] == "completed" and first_attempt["requestId"]
                snapshot = json.loads((data / "data" / "runs" / manifest["id"] / "source.json").read_text())
                print(json.dumps({
                    "state": manifest["state"], "requestId": first_attempt["requestId"],
                    "promptChars": first_attempt["promptChars"], "promptBytes": first_attempt["promptBytes"],
                    "seconds": round(time.monotonic() - start, 3),
                    "provider": "live codex" if auth else "codex fixture",
                    "media": manifest.get("video", {}).get("media"),
                    "source": snapshot["kind"], "finalUrl": snapshot["provenance"].get("finalUrl"),
                }))
            finally:
                server.should_exit = True
                thread.join(timeout=5)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--live-binary", type=Path)
    parser.add_argument("--auth", type=Path)
    parser.add_argument("--cli", type=Path, default=ROOT / "src/app/cli.mjs")
    parser.add_argument("--url")
    parser.add_argument("--media-config", type=Path, help="JSON with absolute runtime paths, to verify URL to MP4")
    args = parser.parse_args()
    if bool(args.live_binary) != bool(args.auth):
        parser.error("--live-binary and --auth must be supplied together")
    media_config = None
    if args.media_config:
        settings = json.loads(args.media_config.read_text())
        media_config = {key: settings[key] for key in ("tools", "tts", "captions", "render") if key in settings}
        if "tts" not in media_config:
            parser.error("--media-config requires a tts profile")
    check(args.live_binary and args.live_binary.resolve(), args.auth, args.cli.resolve(), args.url, media_config)
