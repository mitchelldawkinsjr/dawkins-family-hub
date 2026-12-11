# SEOS activation

**Current runtime: SEOS V2** (control plane `http://82.25.91.63:8788`, console `http://82.25.91.63:8042`). Wired with `npm run repo:wire:v2 -- mitchelldawkinsjr/dawkins-family-hub` from the SEOS repo; epics #1 and #8 carry `seos:managed`. V1 epic progression is off (`SEOS_EPIC_ENABLED=false`); the V1 notes below are kept for rollback.

## SEOS V1 (inactive)
Canonical v1 template copied; Self-hosted VPS runner `vps-dawkins-family-hub` (labels `self-hosted, dawkins-family-hub`, /opt/actions-runner-dawkins-family-hub). Epics #1 (V1, workstreams #2–#7) and #8 (V2, workstreams #9–#15) run in parallel: `SEOS_EPIC_HUB=1,8`. Add Cursor cloud agent access to this repository and configure secrets with authenticated gh CLI (never commit keys).
```sh
R=mitchelldawkinsjr/dawkins-family-hub
gh secret set CURSOR_API_KEY -R "$R"
gh secret set OPENAI_API_KEY -R "$R"
gh variable set SEOS_EPIC_HUB -b 1,8 -R "$R"
gh variable set SEOS_EPIC_LIMIT -b 1 -R "$R"
gh variable set SEOS_EPIC_AUTO_ACCEPT -b true -R "$R"
gh variable set SEOS_EPIC_AUTO_MERGE -b false -R "$R"
gh variable set SEOS_EPIC_APPLY -b true -R "$R"
gh variable set SEOS_EPIC_ENABLED -b true -R "$R"
gh workflow run epic-progression.yml -R "$R"
```
Cursor is the configured implementation provider. OpenAI key is needed for standalone issue specs; epic children already carry specs. Human reviews and merges remain required. Do not enable automatic merge without protected main and independent approval policy. Bootstrap CI only checks context composition and Node tests; feature coverage must be added during WS1. Generate and commit npm lockfile during WS1 and restore npm ci. Verify workflow logs and issue labels after activation. Hardware validation is a separate owner gate.
