"""Start an authenticated gateway fixture using the installed wrapper package."""

import argparse
import os
import sys
import tempfile
from pathlib import Path

import uvicorn
from ai_cli_wrapper.api import create_app
from ai_cli_wrapper.config import Client, Config, Provider, Workspace

KEY_ENV = "CONTENT_AI_TOKEN"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8893)
    parser.add_argument("plan", type=Path)
    args = parser.parse_args()
    if not os.environ.get(KEY_ENV):
        parser.error(f"Set {KEY_ENV} to a test bearer key")

    with tempfile.TemporaryDirectory(prefix="contentkit-m3-gateway-") as directory:
        root = Path(directory)
        home = root / "provider"
        workspace = root / "workspace"
        home.mkdir()
        workspace.mkdir()
        binary = root / "fixture-provider"
        binary.write_text(
            f"#!{sys.executable}\n"
            "import json, sys, time\n"
            "from pathlib import Path\n"
            "assert sys.argv[sys.argv.index('--model') + 1] == 'fixture-slide'\n"
            "assert Path.cwd().name == 'workspace'\n"
            "prompt = sys.stdin.read()\n"
            "if 'M3_BLOCK_PROVIDER' in prompt: time.sleep(15)\n"
            f"text = {args.plan.read_text(encoding='utf-8')!r}\n"
            "print(json.dumps({'type': 'item.completed', "
            "'item': {'type': 'agent_message', 'text': text}}))\n",
            encoding="utf-8",
        )
        binary.chmod(0o700)

        config = Config(
            providers={"codex": Provider(str(binary), home, model="fixture-slide")},
            workspaces={"m3": Workspace(workspace, (), None), "private": Workspace(workspace, (), None)},
            clients={"m3": Client(KEY_ENV, frozenset({"m3"}), frozenset({"codex"}))},
            timeout_seconds=3,
            max_parallel=1,
        )
        uvicorn.run(create_app(config), host=args.host, port=args.port, access_log=False)


if __name__ == "__main__":
    main()
