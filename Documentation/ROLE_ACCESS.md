# Role access: pages, actions and API scope

This table is the contract for the signed-in app (`/app/*`) and the API. The
server enforces it; the UI only mirrors it. Anything not listed is denied.

Roles: **Administrator** (Admin), **Lab Assistant** (Asst), **Lab Incharge**
(Inc), and **No Roles** (an account that has no access yet). There is no
Students role.

"My labs" means the labs where the user has an assignment that is active
today (`LabAssignment` with no start date or a start date ≤ today, and no end
date or an end date ≥ today). An Assistant or Incharge with no active
assignment sees empty lists. Records outside the user's scope return **404**
(the API does not confirm that they exist); actions the role may never take
return **403**.

## Pages

| Page (route) | Admin | Lab Assistant | Lab Incharge | No Roles |
|---|---|---|---|---|
| Home (`/app`) | **Attention**: labs needing attention, stale and unassigned work, accounts waiting for access, money pending and spent this month | **Work queue**: open faults by urgency, pending requests, offline machines, all in my labs | **My labs**: health of each lab, progress of what I reported | **Waiting for access** screen |
| Layout (`/app/layout`, `/app/layout/:id`) | Whole estate. Create, move, rename, delete, copy/paste, undo/redo, quick build, network view, QR sheet, lab assignments | Lands in my labs. Create, move, rename, delete **devices** inside my labs (admins are notified; devices with fault or request history can only be deleted by an Administrator); copy/paste, undo/redo, quick build of devices, network view, QR sheet | Lands in my labs. View only, network view, QR sheet | — |
| Machine (`/app/system/:itemId`) | Any machine: live metrics, history, uptime, sign-in and app history, remote actions and their log, reset agent, faults, requests, status change, QR | Machines in my labs: same as Admin, except reset agent; actions need permission | Machines in my labs: status, current health summary, open faults, report an issue, QR | — |
| Issues (`/app/issues`), Faults tab | All. Delete | My labs + my own reports. Report, change status/risk, resolve | My own reports. Report (my labs), edit (description of at least 10 characters) / delete while unresolved; rate the fix (1–5) or file a complaint once resolved | — |
| Issues, Resources needed tab (raised by incharges for lab machines) | All. Fulfil/deny with cost and quantity, delete | My labs. Fulfil/deny, or forward to the administrators | My own. Raise (my labs), edit/delete while pending | — |
| Requests (`/app/requests`), Equipment for staff tab (laptop, desktop, component for official use) | All, with a count per status. Export one list (PDF/CSV), change status of one or many with a note, delete | My own. Raise, edit/withdraw while pending | My own. Raise, edit/withdraw while pending | — |
| Requests, Lab resources tab (forwarded, or raised by assistants) | All. Fulfil/deny with cost and quantity, delete | My labs + my own. Raise; the decision is the administrators' | — | — |
| Maintenance (`/app/maintenance`) | All scheduled checks. Schedule, edit, pause/resume, delete | Checks in my labs. Log the current period's check (today) | Checks in my labs, view only | — |
| Machines list (`/app/machines`) | All monitored machines, offline first. Run remote actions, action log | Machines in my labs, offline first. Run remote actions if permitted, action log | — | — |
| Reports (`/app/reports`) | Estate trends, PC status, replacement cost, budget, staff activity, task sheets, maintenance summary, Lab Assistant performance leaderboard, PDF/CSV | My task sheet, maintenance summary for my labs, my own performance score and rank | — | — |
| People (`/app/people`) | Create account (role + optional lab assignments in one step), change role, allow an assistant to run remote actions, assign/revoke labs, delete account (not the last Administrator; a superuser only by a superuser), lab coverage (current and upcoming holders) | — | — | — |
| Settings (`/app/settings`) | Monitoring thresholds, sign-in/app history and its retention, remote actions switch, assignment limits | — | — | — |
| Profile (`/app/profile`) | Own account (the last Administrator cannot delete it) | Own account | Own account | Own account |
| Notifications (header) | Own. Broadcast to everyone | Own | Own | — |
| Scan QR (nav) | Opens any machine | Opens machines in my labs | Opens machines in my labs | — |

Old routes redirect: `/app/dashboard` → `/app`, `/app/faults` → `/app/issues`, `/app/resources` → `/app/requests`,
`/app/monitoring` → `/app/machines`, `/app/users` → `/app/people`,
`/app/admin` → `/app/settings`. Any page a role may not open redirects to `/app`.

## API

All endpoints require a signed-in account unless marked public. "Scoped"
means filtered to my labs (Admin: everything).

| Endpoint | Admin | Asst | Inc | No Roles |
|---|---|---|---|---|
| `auth/login`, `auth/forgot-password*`, `csrf`, `contact` | public | public | public | public |
| `auth/me`, `auth/logout`, `profile/update`, `profile/delete` | yes | yes | yes | yes |
| `auth/register`, `auth/signup-otp`, `auth/signup-verify` | **removed** (404) | | | |
| `home/` (role-specific home payload) | admin view | work queue (scoped) | lab health (scoped) | 403 |
| `dashboard/metrics/` | **removed**: replaced by `home/` | | | |
| `notifications/` GET/DELETE, `notifications/:id`, `mark-read-all` | own | own | own | 403 |
| `notifications/` POST (broadcast) | yes | 403 | 403 | 403 |
| `layout/view/` (one-call layout page payload) | all | my rooms and their devices | my rooms and their devices | 403 |
| `layout/items/` GET, `items/:id` GET, `breadcrumb/:id` | all | scoped; breadcrumb starts at my room | scoped; breadcrumb starts at my room | 403 |
| `layout/items/` POST, `items/bulk/` POST | yes | devices inside my rooms | 403 | 403 |
| `layout/items/:id` PATCH/DELETE | yes | devices inside my rooms (DELETE: 403 if they have fault/request history) | 403 | 403 |
| `layout/items/impact/?ids=` | yes | devices inside my rooms | 403 | 403 |
| `layout/systems/` | all (no 100-row cap) | scoped | scoped | 403 |
| `layout/systems/lookup/?code=` (QR) | any | scoped (404 otherwise) | scoped | 403 |
| `layout/systems/:id` GET | yes | scoped | scoped | 403 |
| `layout/systems/:id` PATCH (status) | yes | scoped | 403 | 403 |
| `layout/labs/`, `labs/:id` GET | all | scoped, no user e-mails | scoped, no user e-mails | 403 |
| `layout/labs/:id` PATCH (lab details; staff fields removed) | yes | 403 | 403 | 403 |
| `faults/` GET | all | my labs + own | own | 403 |
| `faults/` POST | 403 | scoped system | scoped system | 403 |
| `faults/:id` GET | yes | my labs + own | own | 403 |
| `faults/:id` PATCH | 403 | status/risk, scoped | own, description/type, unresolved | 403 |
| `faults/:id` DELETE | yes | 403 | own, unresolved | 403 |
| `faults/:id/feedback/` PUT (rate fix / complaint) | 403 | 403 | own, resolved, not own fix | 403 |
| `resources/` GET | all | my labs + own | own | 403 |
| `resources/` POST | 403 | scoped system | scoped system | 403 |
| `resources/:id` GET | yes | my labs + own | own | 403 |
| `resources/:id` PATCH | status/cost/qty | status/cost/qty, scoped, not forwarded | own, name/description/qty/cost, pending | 403 |
| `resources/:id` DELETE | yes | 403 | own, pending | 403 |
| `resources/:id/forward/` POST | 403 | pending, scoped | 403 | 403 |
| `equipment/` GET | all | own | own | 403 |
| `equipment/` POST | 403 | yes (no lab needed) | yes (no lab needed) | 403 |
| `equipment/:id` GET | yes | own | own | 403 |
| `equipment/:id` PATCH | 403 | own, pending | own, pending | 403 |
| `equipment/:id` DELETE | yes | own, pending | own, pending | 403 |
| `equipment/status/` POST (one or many with their costs, all or nothing) | yes | 403 | 403 | 403 |
| `monitoring/` (fleet list) | all | scoped | 403 | 403 |
| `monitoring/?item_id=` (latest snapshot) | yes | scoped | scoped, without process list and logged-in users | 403 |
| `monitoring/history`, `uptime`, `analytics/*` | yes | scoped | 403 | 403 |
| `monitoring/config/` | yes | 403 | 403 | 403 |
| `monitoring/activity/` (sign-ins and apps) | yes | scoped | 403 | 403 |
| `monitoring/agent-reset/` POST | yes | 403 | 403 | 403 |
| `remote-actions/` GET (log) | all | scoped | 403 | 403 |
| `remote-actions/` POST (403 for everyone while switched off) | yes | scoped, with permission | 403 | 403 |
| `reports/`, `reports/details/` | yes | scoped (asked-for lab must be mine) | 403 | 403 |
| `reports/maintenance-summary/` | yes | own work or one of my labs | 403 | 403 |
| `maintenance/plans/` GET | all | scoped | scoped | 403 |
| `maintenance/plans/` POST, `plans/:id` PATCH/DELETE | yes | 403 | 403 | 403 |
| `maintenance/plans/:id/complete/` POST | 403 | scoped | 403 | 403 |
| `reports/staff-performance/` | every assistant | own row only (with rank) | 403 | 403 |
| `reports/replacement-costs/`, `reports/pc-status/` | yes | 403 | 403 | 403 |
| `admin/staff-activity/`, `admin/budget-summary/` | yes | 403 | 403 | 403 |
| `admin/task-sheet/` | any user | self only | 403 | 403 |
| `users/`, `users/create/`, `users/:id`, `privileges/stats/` | yes | 403 | 403 | 403 |
| `privileges/assignments/` GET | all | own active | own active | 403 |
| `privileges/assignments/` POST, `:id` DELETE | yes | 403 | 403 | 403 |
| `privileges/config/` | yes | 403 | 403 | 403 |
| `/api/system-status/` (legacy telemetry dump) | yes | 403 | 403 | 403 |
| `/api/agent/*` downloads | yes (or agent token) | yes (or agent token) | 403 | 403 |
| `/api/ingest/`, `/api/offline/`, `/api/agent/commands/*` | the computer's own token (shared token only for telemetry from computers not enrolled) | | | |
| `/api/agent/update/` | an enrolled computer's own token only | | | |
| `/api/agent/enroll/` | enrolment token only | | | |

## Decisions and their reasons

- **Admins do not report faults, raise requests or change fault status.** This
  was already the rule (admins decide; assistants do the work). What an admin
  acts on for stale or unassigned work is staffing: the home page links each
  item to the lab's assignments. A lab with no active assistant has nobody who
  can progress its faults, so it is listed as unassigned work.
- **Incharges see their own reports, not every fault in their labs.** Their
  home page shows per-lab counts (open, stale, offline machines), which is
  enough to escalate; the detailed queue belongs to the assistant.
- **Issues go to the assistant, requests go to the administrators.** Incharges
  report what is broken or needed on lab machines as issues. An assistant who
  cannot supply something forwards it, and an assistant's own request is
  forwarded from the start; from then on only an administrator decides.
- **Equipment requests are separate from lab resources.** They belong to a
  person, not a machine, and wait for the management: Pending → Sent to
  management → Approved or Rejected → Issued. A rejection needs a reason.
- **Every request has a unit cost, 0 if nobody enters one.** The requester may
  give an approximate cost; whoever supplies it can replace it with the final
  one. The budget counts it as expected while the request is open, as spent
  once it is Fulfilled or Issued, and not at all when it is refused.
- **Incharges no longer have the Monitoring page or telemetry history.**
  Their machine page keeps current health and the report actions they use
  when scanning a QR code. Process lists and logged-in user names are removed
  from what they receive.
- **Remote actions need three things**: the switch in Settings, permission on the
  assistant's account, and the computer being in one of their labs. Actions are a
  fixed list, never free-form commands, and every one is logged with who ran it.
- **Sign-in and app history is personal data.** It is off by default, hidden from
  incharges, and deleted after the number of days set in Settings.
- **Assistants edit devices only.** Before, the "assigned subtree" included the
  floor and building above an assigned room, so an assistant could rename or
  force-delete a building and every lab in it. Rooms, floors and buildings are
  now admin-only.
- **Lab staff changes go through assignments only.** `instructor_ids` and
  `assistant_ids` on lab PATCH let an assistant reassign staff; they are gone.
- **Students accounts become No Roles** (migration `login_manager.0003`). Their
  faults and requests stay and remain visible to admins and to the assistants
  of the affected labs.
