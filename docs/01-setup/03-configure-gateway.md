---
title: Configure the gateway for Voice Content Kit
type: how-to
audience: [dev, ops]
sources:
  - src/config/index.mjs
  - src/adapters/ai.mjs
  - src/app/cli.mjs
last_verified: 2026-12-29
---

# Configure the gateway for Voice Content Kit

## Gateway on the same machine

```sh
tar -xzf ai-cli-wrapper-kit-0.1.0.tar.gz
cd ai-cli-wrapper-kit-0.1.0
./kit.sh setup --workspace /path/to/dedicated/workspace --workspace-id content-generation --provider codex
./kit.sh login codex
./kit.sh doctor
./kit.sh serve
```

Install the Codex CLI on the gateway host before the login step, or pass `--install-clis` to setup. `./kit.sh serve --demo` checks the initial connection. To run `generate`, use a provider and model that can return JSON matching the template schema. To pin a model, select it on the gateway host through `providers.codex.model` in the wrapper configuration. Put the value from `./kit.sh caller-key` into the secret store or environment variable of the process that calls the CLI.

From a data directory other than the install directory, run `contentkit init --dir ./my-content`. In the config, set `workspaceId: content-generation`, `provider: codex`, and `tokenEnv: CONTENT_AI_TOKEN`, and use `baseUrl: http://127.0.0.1:8893`. Then run:

```sh
contentkit doctor --config ./my-content/contentkit.yaml
contentkit generate --config ./my-content/contentkit.yaml \
  --template my-editorial --topic 'Tên miền ví dụ dùng để làm gì?'
```

## Agent permission for Studio generation

Studio passes `CONTENTKIT_AGENT_WORKSPACE=content-generation`. To enable command execution for trusted generation jobs on an isolated worker, add `allow_agent = true` to the existing `[workspaces.content-generation]` table in Gateway TOML and restart the Gateway. This grants the CLI the OS permissions of the service account. The setting is off by default. The Voice Kit adapter checks the workspace ID and the boolean capability before sending `policy: "agent"`. The setting leaves trend research and its evidence-only fallback unchanged.

## Gateway over TLS

Keep the wrapper on loopback on the gateway host. Run a reverse proxy next to the wrapper, with DNS and a TLS certificate that the video host trusts. The nginx configuration below replaces the `/gateway/` prefix before forwarding to the wrapper. Keep the trailing slash in `proxy_pass` and turn off buffering so that the CLI receives SSE event by event. [ngx_http_proxy_module documentation](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)

```nginx
server {
    listen 443 ssl;
    server_name gateway.example.internal;
    ssl_certificate /path/to/fullchain.pem;
    ssl_certificate_key /path/to/key.pem;

    location /gateway/ {
        proxy_pass http://127.0.0.1:8893/;
        proxy_http_version 1.1;
        proxy_buffering off;
        proxy_read_timeout 135s;
    }
}
```

On the video host, change `baseUrl` to `https://gateway.example.internal/gateway` and set `timeoutSeconds: 150` if the wrapper uses `[service].timeout_seconds = 120`. Set the provider timeout lower than the proxy timeout and the CLI's whole-request limit. `proxy_read_timeout` measures the silence between two successive reads. If you use an internal CA, supply the CA PEM through `NODE_EXTRA_CA_CERTS` before starting the CLI. Keep the bearer key in the secret configuration of both processes; the YAML file records only the variable name. Input file data is read on the video host and sent as prompt content to the workspace on the gateway.

The wrapper uses `[service].max_parallel` to limit concurrent runs. JSON responses report no free slot as HTTP 429 and a provider timeout as HTTP 504. SSE reports them through an `error` event with code `busy` or `timeout`. The CLI commits a plan only after it receives the complete response according to the protocol, even when SSE already sent `run.started`. After a lost response, check the manifest and handle the `dispatch_unknown` state with the `resume` procedure.

## Choose a gateway

```yaml
schemaVersion: 1
ai:
  active: wrapper
  profiles:
    wrapper:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      workspaceId: content-generation
      provider: codex
      tokenEnv: CONTENT_AI_TOKEN
      timeoutSeconds: 120
      stream: true
    legacy:
      transport: chat-completions
      baseUrl: http://127.0.0.1:8889/gateway
      model: codex
      tokenEnv: LEGACY_AI_TOKEN
      projectRef: content-generation
generation:
  maxPromptChars: 12000
  repairAttempts: 1
```

Change the endpoint in `baseUrl`. Change the protocol through `ai.active`. Two variables override the configuration at run time: `CONTENTKIT_AI_BASE_URL` and `CONTENTKIT_AI_PROFILE`. A run keeps the selected profile and reads the token from the named variable when it sends. To have a fallback Gateway, declare the order in `ai.order`. Set `ai.strategy: round-robin` if you want each new run to start with a different profile. The [contentkit.yaml reference](08-config-reference.md#generate-content-and-choose-a-gateway) lists the errors that allow switching profiles. You can enable Firecrawl for public URLs with `source.firecrawl.tokenEnv`. The reader uses HTML or RSS when Firecrawl fails.

## Read public pages that need JavaScript

`contentkit collect --url` prefers HTML that already has content. When the HTML is thin or requires JavaScript, you can enable the Chromium Reader on Linux in the configuration file.

```yaml
source:
  chromium:
    enabled: true
    browserBin: /opt/contentkit-reader/chrome-linux/chrome
```

The host needs Bubblewrap at `/usr/bin/bwrap`, permission to create user namespaces, and a Chromium binary installed under `/usr/lib/` or `/opt/contentkit-reader/`. The default path is `/usr/lib/chromium/chromium`. Keep `/opt/contentkit-reader/` for the Chromium installation only.

The Reader takes the S03 host lock before it opens Chromium. Each read uses a temporary profile in its own namespace. The Chromium process has no outbound network route. Voice Kit forwards only GET requests whose DNS and destination address have been checked against the V03 policy. Pages that require login, pages that still lack content after rendering, and environments without a sandbox continue through RSS or `needs_review`. Check the `reader` and `provenance.attempts` fields in the snapshot to see which read path was used. The flag is off by default.

Run `node --test tests/v07-chromium-reader.test.mjs` to check the fixtures. On Linux, set `V07_LINUX_BROWSER_BIN` to the installed Chromium path to also run the case with real Chromium and Bubblewrap.

## Choose an account within a provider

With a Gateway that supports account selection (task G04 of `ai-cli-wrapper`, not included in wrapper version `14696b4` of release 0.1.0), set `accountPolicy` in an `ai-cli-wrapper` profile.

```yaml
accountPolicy:
  strategy: round-robin
  accountIds: [codex-one, codex-two]
```

`fixed` uses exactly one account. `priority` selects in order. `round-robin` changes the starting account for new calls. The Gateway manages profiles, authentication, and the conditions for accepting a call. Voice Kit still decides failover between profiles once a result is confirmed.

`contentkit ai-profiles --json` reports Studio's ability to accept configuration and the default workspace when the active profile uses `ai-cli-wrapper`. Studio sends a per-call selection through `generate`, `run`, or `regenerate-draft`, for example `--ai-account-policy '{"provider":"antigravity","workspaceId":"content-generation","model":"gemini-3-flash-preview"}'`. Voice Kit uses the URL and token of the active connection. Without `strategy` and `accountIds`, the Gateway picks the default account. Older policies with `profileId` still work. A call keeps its selected configuration during reconciliation. `status --json` returns `gatewayAccountId` if the Gateway has identified the account.

With Studio's per-account policy, `--ai-account-policy` accepts `workspaceId`, `strategy`, and `targets`. Each target has an `accountId`, a `provider`, and an optional `model`. Studio sends exactly one target for `default` and for a call already selected by `round-robin`. With `priority`, Voice Kit tries the targets in order and moves on when the error is confirmed as eligible. A lost response or a timeout after dispatch continues to reconcile the old attempt. Each call sends `account_id` to the Gateway.

## Research workspace for trend analysis

`contentkit trends analyze` needs a separate workspace on the Gateway, because the agent there is allowed to read the web. This workspace contains only the skill and the evidence bundle, with no source code, configuration, or secrets. The Gateway must be a version with the `research` policy (task G07 of `ai-cli-wrapper`). The steps below apply when Voice Kit and the Gateway run on the same machine, because `install-skill` and `collect --research-workspace` write directly into the workspace directory.

1. On the Gateway host, create an empty directory, for example `./trend-research`.
2. In the Gateway's TOML configuration, declare the workspace and add `research` to the `workspaces` of the client that calls it, then restart the Gateway. Only the `claude` and `codex` providers can search the web.

```toml
[service]
timeout_seconds = 900

[workspaces.research]
path = "./trend-research"
allow_research = true
```

3. Next to `contentkit.yaml`, create `research.yaml`. Because the two files are in the same directory, they share the data in `data/`. Set the Gateway's `timeout_seconds` to at least 900 seconds, up to 1800, because a research call runs for a long time. The `timeoutSeconds` of the profile on the Voice Kit side must be equal to or greater than that value, so leave a margin of a few dozen seconds. When you pass `--ai-account-policy` by `provider` or `targets`, the command takes `timeoutSeconds` from the active profile in the config file.

```yaml
schemaVersion: 1
ai:
  active: research
  profiles:
    research:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      workspaceId: research
      provider: claude
      tokenEnv: CONTENT_AI_TOKEN
      timeoutSeconds: 960
trends:
  research: preferred
  recoveryPollSeconds: 15
```

A `research` call can lose its HTTP response before the Gateway finishes. In that case `trends analyze` queries `GET /v1/attempts/{id}` every `trends.recoveryPollSeconds` seconds (default 15) until the call ends or `timeoutSeconds` has passed since it was sent. The token must have the `attempts:read` permission. If the deadline passes and the result is still unknown, the command returns `reconcile_pending`, and calling it again with the same `--request-id` does not open a new call. If the Gateway returns 404 `ai.reconcile.lookupPollAttempts` times in a row, the command stops querying early because the Gateway holds no call.

4. Copy the skill into the workspace, then check it with `doctor`.

```sh
contentkit trends install-skill --config ./research.yaml --workspace ./trend-research
contentkit doctor --config ./research.yaml
```

Add `--research-workspace ./trend-research` to `trends analyze` so that the command checks the workspace before it calls the Gateway. The command requires the `evidence/<evidenceId>.json` file and both skill copies to match Voice Kit; if any is missing, it returns `trend_research_workspace_not_ready`.

`install-skill` copies the same version into `.claude/skills/trend-research/` for claude and `.agents/skills/trend-research/` for codex and antigravity, along with a `.digest` file. After you upgrade Voice Kit, the `trend-skill` item in `doctor` reports `unavailable` if the copy in the workspace is out of date. For that reason, run `contentkit trends install-skill` again after every Voice Kit upgrade.

Every `ai-cli-wrapper` profile in the `ai.order` of this file must point to the research workspace, because the command can fail over to any profile in that list. With `--ai-account-policy`, the `workspaceId` in the policy must also be the research workspace. If it points to another workspace, the command returns `trend_research_not_allowed` or the agent does not see the evidence bundle.

The `CONTENTKIT_AI_PROFILE=research` variable can also select this profile from `contentkit.yaml`, but then the command does not fail over to another profile.
