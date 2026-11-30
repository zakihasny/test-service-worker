# Development log

## 2026-09-15 — checkpoint 01: independent project

- Confirmed target folder did not exist; sibling projects retained unchanged.
- Selected Node.js 22+, PostgreSQL 16, pg and NATS JetStream libraries pinned to known versions.
- Created project manifest, AGENTS.md, skills.md and durable resumption notes.
- Deployment and GitHub push remain out of scope until explicitly requested.
- Implementation and validation in progress; no claim of live integration yet.

## 2026-09-15 — checkpoint 02: source baseline

- Added migration 001 for inventory, jobs, outbox, events, license alerts and report results.
- Implemented atomic job/outbox creation, persisted payload processing, generation-aware retries, ACK after commit and explicit failed-job publication.
- Added separate Web, Worker, finite Cron and queue-bootstrap entry points.
- Added authenticated JSON API, health endpoints and responsive inventory/job dashboard with four input forms.
- API token stays in browser memory; Cron has a separate secret. Configuration fails closed when credentials are missing.
- Installed pinned dependencies with pnpm, with lifecycle scripts disabled; generated lockfile.
- Remaining: executable tests, local container configuration, documentation and Git initialization. No live dependencies or deployment started.

## 2026-09-16 — checkpoint 03: tests, local runtime and hardening

- Resumed by reading AGENTS.md, skills.md and checkpoints; verified previous Docker/Compose/environment/README patch was saved despite an interrupted tool response.
- Added validation, HTTP, Cron, processor, transaction/outbox, repository and migration tests. Initial result: syntax OK, 36 tests passed.
- Added opt-in real PostgreSQL 16/NATS integration suite with strict isolated-database guard; no destructive fixture cleanup. Added a prepared GitHub Actions verification workflow.
- Added NEO App role/variable matrix, deployment order, TLS/ingress caveats, queue quotas, operations guide, testing and acceptance checklist.
- Hardened command stream retention (no expiry, reject new when full), existing-resource compatibility checks, distinct API/Cron secrets, placeholder rejection, NATS port validation and stale-session response handling.
- Added pool-level query/statement timeouts and awaited active worker tasks before final resource cleanup.
- Updated skills.md for these concrete contracts and AGENTS.md to use the pinned pnpm workflow.
- Docker remains unavailable; no live DB/Queue integration, browser visual QA, container build or cloud deployment claimed. Final rerun and Git preparation pending.

## 2026-09-16 — checkpoint 04: local verification complete

- Final unit/HTTP run: 39 passed, zero failed/skipped; added queue bootstrap compatibility/retention and publisher routing tests.
- Syntax/build checks passed, including static asset references, unique HTML IDs, literal UI selectors and relative documentation links.
- Integration command ran in safe default mode: one test skipped, none executed. Docker and isolated DB/Queue services were unavailable; container/CI/browser/NEO acceptance is explicitly pending.
- Production dependency security audit completed against npm registry: No known vulnerabilities found. Initial network sandbox denial was retried with approved network access; no source or application credentials submitted.
- Initialized an independent Git repository at this folder with main branch, no remote and no commit/push. Verified .env and node_modules ignored while .env.example remains deliverable. No real .env created.
- Updated skills.md and RESUME.md with implemented decisions, verification evidence, pending acceptance work and exact continuation instructions. No changes or deployments to sibling applications were made.

## 2026-09-16 — checkpoint 05: Local File packaging

- User requested employeeassetoperation-localfile.zip in this project folder for Web Service Local File upload.
- Added a repeatable PowerShell packaging script with explicit input allowlist, link/path/secret-file guards, preflight checks/tests, ZIP root layout and decompressed-entry SHA-256 comparison. Prior archive replacements require -Replace and preserve a timestamped backup.
- Added docs/LOCAL_FILE.md with Dockerfile build settings, port 80, health endpoints, required secrets and explicit migration/Queue bootstrap/separate Worker prerequisites. Updated README and skills.md.
- No business runtime/startup changes. Archive creation and integrity verification are local only; Docker build and actual NEO App deployment remain unverified.
- Packaging completed: 45 entries, 65,770 bytes; source checks and 39 unit/HTTP tests passed. Every decompressed entry matched its source SHA-256. Archive SHA-256: 71AD2A1386B1941AF187DDC07A1BE5ED5509CF7987987CD6FF85991F74197E62. Final result recorded after the archive snapshot; no source runtime changes followed packaging.

## 2026-09-16 — checkpoint 06: authorized GitHub delivery

- User explicitly requested commit and push to https://github.com/zakihasny/test-service-worker.
- Read project instructions and verified the remote is reachable with no existing refs. Selected local main for the initial push; no remote history is overwritten.
- Re-ran source checks and all 39 unit/HTTP tests successfully; integration remains skipped because isolated services were not configured.
- Updated skills.md, README and resume guidance for the authorized GitHub target. Only source/config examples/tests/docs are intended for the commit; local ZIP, node_modules and .env remain ignored.
- This is the pre-push checkpoint. Git commit history plus matching local/remote main hashes are the delivery evidence; verify them after push. No NEO deployment or runtime behavior change is included.

## 2026-09-16 — checkpoint 07: NEO MCP/browser compatibility inspection

- Confirmed the previous baseline push at 375829ead354b54f5ad774c7fa228ee56b5d2477 and a clean worktree before local adaptation. Current request authorizes local changes only, not another push/deploy.
- Read available MCP schemas and successfully listed projects/services. MCP exposes Web/static deployment, command/env/port/build options but no dedicated Worker/Cron/one-off or resource-binding tools in this connection. Ignored account mismatch as a blocker per user request; did not conflate browser resources with MCP resources.
- Inspected browser forms for Web Dockerfile source, Worker, Queue and both Cron run modes. No resource creation/deployment submitted and no existing service configuration saved. Cron HTTP has no body field; Worker has Start command, Queue binding, concurrency, variables and managed resource attachment.
- Recorded constraints/evidence in docs/NEO_COMPATIBILITY.md. Existing DB authentication failure 28P01 and any ingress/platform credential issues cannot be repaired by source-only changes.

## 2026-09-16 — checkpoint 08: local runtime adaptation

- Added fixed APP_ROLE=web|worker dispatcher for pnpm start / Docker CMD. Explicit Web/Worker/Cron/bootstrap commands remain supported; no combined background worker or public Worker listener.
- Added strict opt-in startup migration and Queue bootstrap, default false. Schema validation remains mandatory. Initializer requires DDL/Queue management privileges; recommended sequence is one initializer, then disable flags and reduce runtime permissions.
- Hardened Queue create races by re-reading and validating resources after create errors. Incompatible resources are rejected without update/delete; original create errors survive if re-read fails.
- Added empty POST support only on authenticated Cron routes. Nonempty JSON, request limit, CSRF, separate tokens, allowed kinds and UTC-day idempotency remain enforced. Ordinary job submission still requires JSON.
- Added sanitized startup hints without raw Error.message or connection strings. 28P01 continues to fail closed; there is no credential fallback or automatic password change.
- Updated env examples, deployment/local-file/operations/testing instructions, README and skills contract. Initial checks and 54 unit/HTTP tests passed; extended the opt-in live suite to cover startup bootstrap and bodyless Cron. Final verification pending. Docker/live cloud tests are not claimed. Existing ZIP was not rebuilt; no commit/push/deployment performed.

## 2026-09-16 — checkpoint 09: adaptation verification complete

- Final pnpm check PASS (syntax, assets, UI references, Markdown links); pnpm test PASS (54 tests, 0 failures/skips). The 15 added tests cover startup/config/dispatcher/diagnostics, bodyless Cron security and bootstrap races.
- pnpm test:integration ran and SKIPPED its one live test because no opt-in isolated dependencies were supplied. No Docker container, actual NEO bootstrap, scheduler request or end-to-end job was executed.
- git diff --check PASS; reviewed runtime diff and the pinned NATS library create behavior. No dependencies, lockfile, migration SQL or sibling repos changed. The library's consumer add defaults to create, not update.
- Changes remain uncommitted on main over 375829e, ready for user review. No push, deployment, resource modification, credential file or ZIP replacement. Updated RESUME.md with this final evidence and exact remaining steps.

## 2026-09-16 — checkpoint 10: authorized adaptation push

- User requested pushing the local source to zakihasny/test-service-worker. Confirmed branch main, matching origin URL and local/remote baseline 375829ead354b54f5ad774c7fa228ee56b5d2477. No competing remote commit was observed; use a normal non-force push.
- Re-ran pnpm check (PASS), pnpm test (54 PASS) and pnpm test:integration (one SKIP, no live integration). Reviewed the runtime diff and secret/dependency/archive exclusions. No code behavior changes were added during delivery preparation.
- Recorded the prior offline pg parser confirmation: synthetic postgres:// / postgresql:// URLs correctly select neo-app at database:5432/app and decode URL-encoded credentials. This was not a real database connection or production authentication test.
- Updated README/resume for the requested delivery. This note is included in the pre-push commit; actual completion must be verified using commit history, clean status and matching local/remote main hashes after push. No direct redeploy command or ZIP rebuild is included; any configured external auto-deploy is platform-controlled.

## 2026-11-30 — MySQL 8.0 branch

- Branched from `d96cc3e` for the requested `mysqldb` delivery. Ported PostgreSQL schema and repository behavior to InnoDB, retained `DATABASE_URL`, and defaulted the queue namespace to `operations_mysql`.
- Added restartable DDL with a database-scoped lock and checksum, MySQL error handling and verified TLS options. Kept atomic job/outbox transactions and parallel relay claims. Updated Compose, CI, configuration examples and operating instructions.
- Verified 56 unit tests and three live integration cases on MySQL 8.0.46 and JetStream 2.12.11. Also verified the Web/Worker/Cron entry points over trusted MySQL TLS and that jobs, inventory and outbox state survived a MySQL restart. The container build runs in GitHub Actions.
