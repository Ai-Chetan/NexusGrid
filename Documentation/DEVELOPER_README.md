# NexusGrid Developer README

This repository contains a Django REST backend and a React + Vite frontend for the NexusGrid lab operations platform.

## Architecture Overview

- Backend: Django, Django REST Framework, session authentication, and CORS support.
- Frontend: React, TypeScript, Vite, React Router, TanStack Query, Zustand, Tailwind CSS.
- Core apps:
  - `login_manager` for the custom user model and roles.
  - `system_layout` for buildings, floors, rooms, systems, labs, assignments, and config.
  - `monitoring` for telemetry ingest, health state, and current snapshots.
  - `faults` for fault reports.
  - `resources` for resource requests.
  - `api_v1` for the public API surface.

## Prerequisites

- Python 3.13 with virtual environment support (CI-tested).
- Node.js 22 and npm for the frontend.
- PostgreSQL for production (the layout ancestor CTEs are Postgres-shaped); SQLite via `DATABASE_URL` works for local checks/tests.
- Optional Redis for cache/session improvements (without it, an in-process LocMem cache is used per worker).

## Local Setup

### Backend

1. Create and activate a Python virtual environment.
2. Install dependencies with `pip install -r requirements.txt` (add `-r requirements-dev.txt` for dev tools such as `django-extensions` and `pip-audit`).
3. Set the required environment variables.
4. Run migrations with `python manage.py migrate`.
5. Create a superuser with `python manage.py createsuperuser`.
6. Start the backend with `python manage.py runserver`.

### Frontend

1. Change into the frontend directory.
2. Install dependencies with `npm ci` (exact lockfile install).
3. Start the dev server with `npm run dev`.
4. Build for production with `npm run build`.

## Required Environment Variables

The backend reads configuration from `.env`.

- `SECRET_KEY`
- `DEBUG`
- `DATABASE_URL`
- `ALLOWED_HOSTS`
- `CORS_ALLOWED_ORIGINS`
- `CSRF_TRUSTED_ORIGINS`
- `USE_REDIS` if Redis is available
- `REDIS_HOST` and `REDIS_PORT` if Redis is used
- `NEXUSGRID_AGENT_TOKEN` — enrolment token (`X-Agent-Token`). Installers use it once per computer to get that computer's own token; agent endpoints fail closed when unset
- `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USE_TLS`, `EMAIL_HOST_USER`, `EMAIL_HOST_PASSWORD`, `DEFAULT_FROM_EMAIL` — OTP/contact mail
- `CONTACT_FORM_ENABLED` — set to `true` (with mail configured) to enable the landing contact form
- `TIME_ZONE` — the labs' time zone, used to cut days for "on today", daily uptime and reports (default `Asia/Kolkata`)
- `DJANGO_LOG_LEVEL` — logging verbosity

See `NexusGrid/.env.example` for the full annotated list.

Important notes:

- `SECRET_KEY` has no default and must be set.
- `DATABASE_URL` is required because the settings build the default database from it.
- When the frontend is hosted separately, cross-site session auth requires the configured CORS and CSRF origins to match the deployment URLs. Production defaults are exact origins only — wildcard origin regexes are opt-in via `CORS_ALLOWED_ORIGIN_REGEXES`.
- `ALLOWED_HOSTS` defaults to exact production hosts when `DEBUG=false` (localhost is only added when `DEBUG=true`).
- Agent endpoints fail closed (503) until `NEXUSGRID_AGENT_TOKEN` is set on the server.

## Build And Deployment

The repository includes a `build.sh` script for Unix-like deployment environments. It:

- Installs Python dependencies from `requirements.txt`.
- Runs `python manage.py migrate --noinput`.
- Runs `python manage.py collectstatic --noinput`.

The `Procfile` starts Gunicorn with explicit workers/threads/timeout bound to `$PORT`. The optional `render.yaml` blueprint defines the web service plus two cron jobs: `mark_hosts_offline` every 5 minutes and `cleanup_old_logs` daily (retention/offline detection no longer depend on request-path sweeps).

For Windows or manual deployment, run the same steps directly.

## Key API Areas

The main API prefix is `api/v1/`.

- Auth: login, logout, forgot password, me (returns the user and their active labs). There is no signup: administrators create accounts with `users/create/`, optionally with lab assignments in the same request.
- Contact: `POST contact/` (public, throttled; requires `CONTACT_FORM_ENABLED=true` and mail settings).
- Home: `home/` returns one role-specific payload (admin attention view, assistant work queue, incharge lab health).
- Layout: `layout/view/` (one call per level), items, `items/bulk/` (atomic quick build/paste and staged saves), `items/impact/?ids=` (what a delete would remove, for the confirmation dialog), breadcrumbs, systems (complete list, plus `systems/lookup/` for QR codes), labs. Device names are host names and must be unique ignoring letter case (migration 0014 refuses to run while case-only duplicates exist; rename them first).
- Faults: list and detail views.
- Resources: list (`?queue=issues` or `?queue=admin`), detail, and `resources/:id/forward/`.
- Equipment: list (with per-status counts), detail, and `equipment/status/` for one or many requests.
- Reports: reports, maintenance summary, replacement costs, PC status.
- Admin: staff activity, task sheet, budget summary.
- Monitoring: current monitoring view, history, uptime, analytics, config, sign-in/app activity, agent reset.
- Remote actions: `remote-actions/` (log, and run one action on `system_ids` or a whole `lab_id`).
- Users: user list, create, detail, privileges stats, privileges config and assignment changes are Administrator only; lab staff can read their own active assignments.
- Profile: update (current-password verified; usernames, e-mails and passwords go through the same checks as account creation, including Django's password validators) and delete account (current password required). Closing an account ends the person's lab assignments; if they have any history (faults, ratings, requests, maintenance checks, remote actions) the account is deactivated and anonymised instead of deleted, so that history stays. The last active Administrator cannot be removed or demoted, and only a superuser can change a superuser.
- Access rules live in `api_v1/access.py`: every view declares the roles it serves (undeclared = closed) and narrows querysets through `Scope` (assigned labs; out-of-scope ids return 404). The full role × endpoint table is in `ROLE_ACCESS.md`; `api_v1/tests/test_access.py` tests it.

The monitoring ingest API lives under `api/` and serves the remote agent. `api/agent/package.zip` returns the whole installer folder (Machines page and machine page: **Download agent**). Ingest, offline-signal and agent/installer downloads require the `X-Agent-Token` enrolment token (or an Administrator / Lab Assistant session for downloads). `api/system-status/` is Administrator only.

## Monitoring Agent

The agent code is in `monitoring/script.py`. `monitoring/launcher.py` starts it and keeps it up to date.

- It collects system telemetry with `psutil`.
- It includes CPU, memory, disk, network, process, uptime, and GPU data when available.
- It runs as SYSTEM on Windows (scheduled task `NexusGridMonitoring`, plus `NexusGridOffline` at shutdown) and as root on Linux (systemd service `nexusgrid-monitoring`), from a folder only administrators can change (`C:\Program Files\NexusGrid`, `/opt/nexusgrid`).
- Each computer enrols once with `NEXUSGRID_AGENT_TOKEN` (`/api/agent/enroll/`) and gets its own token, kept in `agent.json`, readable only by SYSTEM/root. The server stores its SHA-256. An enrolled computer is accepted only with its own token; computers not yet enrolled can still send telemetry with the shared one.
- If a computer was reinstalled or its token leaked, an Administrator uses **Reset agent** on the machine page, then the installer is run again.
- Windows install: copy the whole `monitoring` folder to the computer and run `install_monitoring.bat` as administrator (needs Python installed for all users). Linux: `sudo bash install_monitoring.sh`. Installing again repairs the agent and keeps its token. `stop_monitoring.bat` removes it on Windows.
- Both installers check the pinned SHA-256 of `script.py` and `launcher.py`. `sign_agent.py` writes the pins; tests fail if they are out of date.
- It reports once a minute. A lock file allows one reporting loop per install folder.

### Releasing an agent update

1. Change and test `monitoring/script.py`.
2. On your own computer, from `NexusGrid/`: `python monitoring/sign_agent.py` (needs `requirements-dev.txt`). It asks for the key's passphrase, raises `VERSION`, writes `script.py.sig` and updates the pins.
3. Commit, push and deploy. Computers that are on pick it up within about an hour.

How it stays safe:

- The signing key is created on the first run in `~/.nexusgrid/agent-signing-key.pem`, protected by a passphrase. It must never be on the server or in Git. Back it up: if it is lost, the only way to update is a new installer on every computer. If it and the passphrase are stolen, whoever has them controls every lab computer.
- Each computer checks the signature against `PUBLIC_KEY` in its own `launcher.py`, and accepts only a higher `VERSION`. Control of the server or the repository is not enough to change what runs there.
- A new version must get a report accepted. If it keeps stopping, or cannot report while the server is reachable, the previous one is put back and that version is not tried again there. Fix the problem and sign a new version.
- `launcher.py` never updates itself. A change to it, or an agent that needs a new Python package, means running the installer again.
- The Machines page shows where an update is waiting or failed.

### Activity and remote actions

Both are off until an Administrator switches them on in Settings (`MonitoringConfig.track_activity`, `remote_actions_enabled`).

- Activity: the agent sends who is signed in and which programs they run with each report; `monitoring/activity.py` turns that into start/end rows (`MachineActivity`), accurate to about a minute. `cleanup_old_logs` deletes rows older than `activity_retention_days`.
- Actions are a fixed list: message, lock, log off, restart, shut down, clear temporary files. There is no free-form command, and none should be added. `monitoring/remote.py` queues a `RemoteCommand`; the agent asks for work every 15 seconds, each command is handed out once and expires after 5 minutes.
- The agent takes actions only over `https://` (or from this computer, for development). Log off, restart and shut down warn for 60 seconds first when someone is signed in.
- Clear temporary files runs with the signed-in user's own rights, skips files newer than a day and never follows links.

## Data Model Highlights

- `login_manager.User` is the custom auth model with role support.
- `system_layout.LayoutItem` stores the hierarchical lab layout tree.
- `system_layout.Lab` stores room-level lab metadata.
- `system_layout.System` links assets to layout items and lab context.
- `system_layout.LabAssignment` stores incharge and assistant assignments.
- `system_layout.PrivilegesConfig` stores assignment limits.
- `system_layout.MonitoringConfig` stores monitoring thresholds and retention.
- `monitoring.SystemInfo` stores historical telemetry snapshots.
- `monitoring.SystemCurrent` stores the latest known state for each host.
- `monitoring.AgentCredential` stores the hash of each computer's token.
- `monitoring.MachineActivity` stores sign-in and app history.
- `monitoring.RemoteCommand` is the log of remote actions: who, what, where and the result.
- `faults.FaultReport` stores issue reports and resolution details.
- `resources.ResourceRequest` stores request and provisioning workflow data; `forwarded_at` means the decision is with the administrators.
- `resources.EquipmentRequest` stores equipment staff want for their own official use.
- `api_v1.Notification` stores user notifications and system/admin alerts.

## Frontend Routes

- Public: landing, login (with forgot password).
- Signed-in app (`/app`): home, layout, machine detail, issues, requests, machines (Administrator/Lab Assistant), reports (Administrator/Lab Assistant), people & access (Administrator), settings (Administrator), profile. No Roles accounts see a waiting-for-access screen and their profile only.
- Role-gated routes are enforced in the client router, and the backend independently enforces roles and lab assignments on every endpoint.

## Development Notes

- The backend is session-authenticated by default.
- Most API responses are JSON-only.
- `api_v1` is the main integration surface for the React app.
- `monitoring` includes the ingest and status endpoints used by remote hosts.
- Many list views rely on query annotations, prefetching, and cached queries, so preserve those patterns when extending endpoints.
- Regression tests live in `api_v1/tests.py` (`python manage.py test api_v1`); CI (`.github/workflows/ci.yml`) runs Django checks, migration-drift check, backend tests, and frontend typecheck/lint/build on every push/PR.
- `seed_dummy_data` is destructive by design: it **empties every table** (all but `django_migrations`, `django_content_type`, `auth_permission`) and seeds a year of demo data: accounts for every role (including ChetanAdmin, ChetanIncharge and ChetanAssistant), two buildings with ten labs, faults with fixes, Incharge ratings and complaints, resource and equipment requests, scheduled maintenance, monitoring snapshots and notifications. It requires `--confirm` plus the `SEED_DEMO_PASSWORD` environment variable, which becomes every account's password. Never run it against a real database.
  ```
  SEED_DEMO_PASSWORD=... python manage.py seed_dummy_data --confirm
  ```

## Suggested Workflow For Changes

1. Update the model or serializer first.
2. Adjust the view logic and permission checks.
3. Update frontend API calls and route-level UI.
4. Run migrations if the data model changed.
5. Rebuild the frontend and verify the changed screens.

## Useful Commands

- `python manage.py runserver`
- `python manage.py migrate`
- `python manage.py createsuperuser`
- `python manage.py collectstatic --noinput`
- `python manage.py test api_v1`
- `python manage.py makemigrations --check --dry-run`
- `python manage.py mark_hosts_offline` / `python manage.py cleanup_old_logs`
- `npm run dev` from `frontend/`
- `npm run build` from `frontend/`
- `npx tsc --noEmit` and `npm run lint` from `frontend/`

## Notes For Future Contributors

- Keep the role model and API permissions aligned.
- Preserve the layout hierarchy rules when adding new item types.
- Preserve the telemetry ingest shape unless the agent and dashboard are updated together.
- Use the same session-based auth and CSRF flow expected by the current frontend.