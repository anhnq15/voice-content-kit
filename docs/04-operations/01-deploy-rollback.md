---
title: Deploy and roll back on the Studio machine
type: how-to
audience: [ops]
sources:
  - scripts/deploy-studio-server.sh
last_verified: 2027-01-01
---

# Deploy and roll back on the Studio machine

`scripts/deploy-studio-server.sh` updates a machine that already runs Content Studio to the latest commit on `main` of Studio and Voice Kit. The script is not for setting up a new machine. A new machine first needs [Ubuntu and the kit installed](../01-setup/06-ubuntu-server.md), then the first Studio release built according to the docs of the `content-studio-ui` repo.

## Prerequisites

- Log in with the account that runs the `content-studio-ui.service` service in `systemctl --user` mode, with the service active.
- `~/repos/voice-content-kit` and `~/repos/content-studio-ui` are on the `main` branch, with no uncommitted changes.
- The running build is in `~/content-studio/releases/` and has a configuration of the same name in `~/content-studio/config/`.
- Node 24.24.0 and uv are in `~/voice-content-kit/tools/`.
- Studio has no running job.

The script takes the new commits of Studio and Voice Kit. The Gateway and Publisher commits stay as listed in `package.json` in the previous build's configuration.

## Deploy

1. Push the commits you want to deploy to `main` in both repos.
2. Run the script on the Studio machine.

   ```bash
   bash ~/repos/voice-content-kit/scripts/deploy-studio-server.sh
   ```

3. Check the last line. `Deployed studio-<SHA Studio>-<SHA kit>-<UTC timestamp>` means the new build is running. `Studio already serves …` means there are no new commits.

The script packages the new build, installs dependencies, checks the DB schema, and backs up the DB. It then switches the systemd unit, restarts the service, and waits for the API to report ready and return the template list.

## Roll back

If an error occurs after the unit has been switched, the script restores the old unit and restarts the previous build on its own. It prints `Restoring prior Studio unit` and exits with code 1.

### Finish or abandon open runs first

Before you roll the kit back, finish or abandon every open run, draft, and series made by the newer kit. An older kit may refuse the saved template or plan of such a run, so `resume` and `render` fail. The kit from before the content lineup (`edbff42`) refuses all of them, also those made without a new option. `status`, `history`, and dedup still work, and finished videos are not affected.

1. Stop the schedules in Studio so no new run starts.
2. Let open runs finish, and render the approved drafts you still need.
3. Finish open series, or start them again after the rollback. A series made with the `content` duration policy cannot continue on that older kit.
4. Abandon the rest. After the rollback, create the video again with `--rerender` if its source is still reserved.

### Switch the version

To roll back after a deploy has finished, use the old unit saved in the new build's configuration directory. Replace `ID` with the name in the `Deployed` line.

```bash
config="$HOME/content-studio/config/ID"
install -m 0644 "$config/prior-content-studio-ui.service" \
  "$HOME/.config/systemd/user/content-studio-ui.service"
systemctl --user daemon-reload
systemctl --user restart content-studio-ui.service
systemctl --user status content-studio-ui.service
```

The commands above change only the program version. The DB copy taken before the deploy is `studio-before-deploy.db` in the same directory. Restoring this DB loses data created after the deploy, so reconcile jobs and the publishing schedule first. If the Voice Kit history DB has moved to a newer schema, the old kit build reports `unsupported_schema_version`.

## Troubleshooting

| Message | Resolution |
|---|---|
| `Another Studio deployment is running` | Wait for the other deployment to finish. |
| `Studio has a running job. Retry after it finishes.` | Wait for the job to finish, then run again. The service has not been changed. |
| The script stops immediately without printing anything | Check that the service is running, both repos are on `main`, and there are no uncommitted changes. |
| `Studio health check failed for the candidate release.` | The script has restored the previous build. See `journalctl --user -u content-studio-ui.service`. |
| Dependency installation errors | See `npm-ci.log` or `uv-sync.log` in the new build's configuration directory. |
