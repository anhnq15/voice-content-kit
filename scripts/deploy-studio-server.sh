#!/usr/bin/env bash
# Run as the Studio service user on anhnq-sv.
set -euo pipefail
umask 077

base="$HOME/content-studio"
repos="$HOME/repos"
service=content-studio-ui.service
unit="$HOME/.config/systemd/user/$service"
export PATH="$HOME/voice-content-kit/tools/node-v24.24.0-linux-x64/bin:$HOME/voice-content-kit/tools/uv/bin:$PATH"

exec 9>"$base/.deploy-studio.lock"
flock -n 9 || { echo "Another Studio deployment is running" >&2; exit 1; }
systemctl --user is-active --quiet "$service"
prior_dir=$(systemctl --user show "$service" -p WorkingDirectory --value)
prior=$(dirname "$prior_dir")
[[ "$prior" == "$base/releases/"* && "$prior_dir" == "$prior/content-studio-ui" ]]
prior_conf="$base/config/${prior##*/}"
[[ -f "$unit" && ! -L "$unit" ]]

for name in voice-content-kit content-studio-ui; do
  repo="$repos/$name"
  [[ $(git -C "$repo" branch --show-current) == main ]]
  [[ -z $(git -C "$repo" status --porcelain) ]]
  git -C "$repo" pull --ff-only --no-stat origin main
done
studio_sha=$(git -C "$repos/content-studio-ui" rev-parse HEAD)
kit_sha=$(git -C "$repos/voice-content-kit" rev-parse HEAD)
if python3 - "$prior/release-manifest.json" "$studio_sha" "$kit_sha" <<'PY'
import json, sys
with open(sys.argv[1]) as stream:
    repos = json.load(stream)["repos"]
sys.exit(0 if (repos["content-studio-ui"]["sha"], repos["voice-content-kit"]["sha"]) == tuple(sys.argv[2:]) else 1)
PY
then
  echo "Studio already serves ${studio_sha:0:7} with Kit ${kit_sha:0:7}"
  exit 0
fi

id="studio-${studio_sha:0:7}-${kit_sha:0:7}-$(date -u +%Y%m%dT%H%M%S)"
release="$base/releases/$id"
config="$base/config/$id"
mkdir "$config"
ops="$repos/content-studio-ui/src/ops/studio-ops.mjs"
python3 - "$prior_conf" "$config" "$release" "$studio_sha" "$kit_sha" <<'PY'
import json, sys
from pathlib import Path

prior, config, release = map(Path, sys.argv[1:4])
package = json.loads((prior / "package.json").read_text())
package.update(outputDir=str(release), releaseId=release.name)
for name, sha in zip(("content-studio-ui", "voice-content-kit"), sys.argv[4:]):
    package["repos"][name]["sha"] = sha
(config / "package.json").write_text(json.dumps(package, indent=2) + "\n")
PY
node "$ops" package "$config/package.json" >"$config/package-result.json"
npm --prefix "$release/voice-content-kit" ci --omit=dev >"$config/npm-ci.log" 2>&1
(cd "$release/ai-cli-wrapper" && uv sync --locked --no-dev --no-install-project) >"$config/uv-sync.log" 2>&1

python3 - "$prior" "$prior_conf" "$release" "$config" "$unit" <<'PY'
import json, sys
from pathlib import Path

prior, prior_conf, release, config, unit = map(Path, sys.argv[1:])

def update_paths(value):
    return value.replace(str(prior) + "/", str(release) + "/").replace(str(prior_conf) + "/", str(config) + "/")

package = json.loads((config / "package-result.json").read_text())
deployment = json.loads(update_paths((prior_conf / "deployment.json").read_text()))
deployment["releaseManifestSha256"] = package["sha256"]
(config / "deployment.json").write_text(json.dumps(deployment, ensure_ascii=False, indent=2) + "\n")
old_kit_config = Path(json.loads((prior_conf / "deployment.json").read_text())["voice"]["config"])
new_kit_config = Path(deployment["voice"]["config"])
if new_kit_config != old_kit_config:
    new_kit_config.write_text(update_paths(old_kit_config.read_text()))
current = unit.read_text()
assert str(prior) in current and str(prior_conf) in current
(config / "prior-content-studio-ui.service").write_text(current)
(config / unit.name).write_text(update_paths(current))
PY
STUDIO_RELEASE="$release" STUDIO_CONFIG="$config" node --input-type=module <<'JS'
import { pathToFileURL } from 'node:url';
const root = process.env.STUDIO_RELEASE + '/content-studio-ui/src';
const { readDeployment } = await import(pathToFileURL(root + '/ops/deployment.mjs'));
const { assertStudioSchema } = await import(pathToFileURL(root + '/ops/sqlite-recovery.mjs'));
const { MIGRATIONS } = await import(pathToFileURL(root + '/db/migrations.mjs'));
const { release, studio } = await readDeployment(process.env.STUDIO_CONFIG + '/deployment.json', { checks: 'studio' });
console.log('Verified', release.manifest.releaseId, 'schema', assertStudioSchema(studio.db, MIGRATIONS));
JS

python3 - "$config" <<'PY'
import json, sqlite3, sys
from pathlib import Path

config = Path(sys.argv[1])
deployment = json.loads((config / "deployment.json").read_text())
source = Path(deployment["studio"]["dataRoot"]) / "studio.db"
with sqlite3.connect(source.as_uri() + "?mode=ro", uri=True) as db:
    if db.execute("SELECT EXISTS(SELECT 1 FROM jobs WHERE status = 'running')").fetchone()[0]:
        sys.exit("Studio has a running job. Retry after it finishes.")
    with sqlite3.connect(config / "studio-before-deploy.db") as backup:
        db.backup(backup)
PY

install_unit() {
  install -m 0644 "$1" "$unit.next"
  mv -f "$unit.next" "$unit"
}
rollback() {
  trap - EXIT
  echo "Restoring prior Studio unit: $prior" >&2
  install_unit "$config/prior-content-studio-ui.service"
  systemctl --user daemon-reload
  systemctl --user restart "$service"
  exit 1
}

cmp -s "$config/prior-content-studio-ui.service" "$unit"
trap rollback EXIT
install_unit "$config/$service"
systemctl --user daemon-reload
systemctl --user restart "$service"
python3 - "$config/deployment.json" "$release/content-studio-ui" <<'PY'
import json, subprocess, sys, time
from pathlib import Path
from urllib.request import Request, urlopen

studio = json.loads(Path(sys.argv[1]).read_text())["studio"]
secret = next(line.partition("=")[2] for line in Path(studio["proxyEnv"]).read_text().splitlines() if line.startswith("STUDIO_PROXY_SECRET="))
base = f"http://127.0.0.1:{studio['port']}"
headers = {"X-Studio-Proxy-Secret": secret, "X-Studio-Operator": "deploy-check"}

def get(path):
    with urlopen(Request(base + path, headers=headers), timeout=15) as response:
        return json.load(response)

for _ in range(30):
    try:
        pid = int(subprocess.check_output(["systemctl", "--user", "show", "content-studio-ui.service", "-p", "MainPID", "--value"]))
        health = get("/api/health")
        if pid and Path(f"/proc/{pid}/cwd").resolve() == Path(sys.argv[2]) and health.get("ready"):
            break
    except (OSError, ValueError):
        pass
    time.sleep(1)
else:
    sys.exit("Studio health check failed for the candidate release.")
options = get("/api/content/options")
if not options.get("ok") or not options.get("data", {}).get("templates"):
    sys.exit("Studio could not load the candidate Kit templates.")
settings = options["data"].get("videoSettingsSchema") or {}
print(f"Studio ready, schema {health['schemaVersion']}, {len(options['data']['templates'])} templates")
print("Mixed A settings:", "mixedProfile" in settings.get("properties", {}))
PY
trap - EXIT
echo "Deployed $id"
