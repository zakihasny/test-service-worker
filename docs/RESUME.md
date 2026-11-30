# Resume checkpoint

## Current state on `redisdb` (2026-11-30)

The Redis branch starts fresh with standalone Redis 7.2.x and an isolated JetStream namespace. Set `REDIS_URL`, `REDIS_KEY_PREFIX` and `QUEUE_NAMESPACE`, then initialize with `pnpm migrate` and `pnpm queue:setup`. See [the runtime configuration](NEO_APP.md) and [the test guide](TESTING.md).

Redis key schema `001` stores inventory, job history, alerts, reports and the durable outbox. Job and inventory writes use atomic scripts. The outbox uses expiring claims and publishes with stable NATS message IDs. Startup validates the Redis server version and schema checksum.

Verification on 2026-11-30: source checks and 48 unit tests passed. Three live integration tests passed with Redis 7.2.17 and NATS JetStream 2.12.11 in disposable WSL fixtures. Separate process smoke tests exercised the Web, Worker and Cron entry points. An ACL denial left no partial job or outbox, and Redis restart preserved schema, inventory, completed and queued jobs, and pending outbox.

GitHub delivery targets [redisdb](https://github.com/zakihasny/test-service-worker/tree/redisdb). Use the remote revision and workflow results for delivery verification. The WSL tests used native Redis/NATS services. Container build verification runs in GitHub Actions. NEO deployment and Local File ZIP generation are separate operations.

## Archived PostgreSQL checkpoints from `main`

### NEO adaptation delivery (2026-09-16)

User now explicitly requested pushing the local code to https://github.com/zakihasny/test-service-worker. Existing branch main tracks origin/main; both were verified at `375829ead354b54f5ad774c7fa228ee56b5d2477` during preflight. This checkpoint is prepared for the adaptation commit before push: verify actual completion through git log/status and matching local HEAD / remote refs/heads/main. Do not recreate the repository, force push, or infer authorization for cloud redeployment. Subsequent unrelated pushes still need a user request.

Implemented locally: APP_ROLE dispatcher (web default / worker); opt-in RUN_MIGRATIONS_ON_START and QUEUE_AUTO_SETUP (strict booleans, default false); migration → schema validation → Queue setup before service startup; bootstrap race re-read/compatibility checks; authenticated Cron POST without body; sanitized actionable startup hints. Explicit CLI entrypoints and separate Web/Worker architecture remain intact. No business data/schema definition changes or automatic seed added.

Inspected available MCP tools and dashboard creation forms without submitting resources or saving service changes. Account identities differ and were deliberately not used as a blocker. Worker supports command, env, Queue binding and managed resources; Cron HTTP supports URL/method/headers but no body. See NEO_COMPATIBILITY.md for evidence and limitations; NEO_APP.md for exact fields/variables and deployment order.

Final post-change checks and 54 unit/HTTP tests PASS (15 new tests), including the rerun after documentation/integration test edits. Integration command completed with one SKIP, no live tests executed. Git diff --check passed. Docker/live PostgreSQL/NATS, cloud migration/bootstrap, real Cron runner and deployment remain unverified. Existing runtime observation 28P01 still requires a valid DATABASE_URL binding/credential; code cannot fix it.

Delivery preflight reran pnpm check, pnpm test (54 passed) and pnpm test:integration (one skip). Read-only GitHub verification succeeded with approved network access after the sandbox connection attempt failed. Also previously verified the actual pg parser offline with synthetic credentials: postgres:// and postgresql:// both select user neo-app, host database, port 5432, database app, including URL-encoded password decoding; no real DB connection was made.

The existing employeeassetoperation-localfile.zip is an older 45-entry snapshot and was NOT regenerated. It does not contain these code changes. No .env or real credentials were created, copied into files or committed.

### Historical checkpoints (superseded by current state above)

GitHub delivery checkpoint (2026-09-16): user authorized commit and push to https://github.com/zakihasny/test-service-worker. Remote was reachable and empty during preflight; target branch main. Re-ran source checks and 39 unit/HTTP tests successfully; integration remains skipped. This checkpoint records pre-push verification. Confirm completed delivery from `git log -1`, `git status -sb`, and matching local HEAD / remote refs/heads/main; do not reinitialize the repository. ZIP, node_modules and actual .env files must stay excluded. No NEO deployment is authorized by this delivery request.

Packaging follow-up (2026-09-16): user requested employeeassetoperation-localfile.zip for NEO App Web Service Local File. Added scripts/package-local.ps1 and docs/LOCAL_FILE.md; README/skills updated. Packaging runs source checks and tests, excludes credentials/dependencies/Git metadata, and verifies every decompressed entry hash. Confirm archive result and current build notes before reuse; Docker/live NEO verification remains pending. No deployment authorized by this ZIP request.

Packaging result: SUCCESS, 45 entries, 65,770 bytes. Source checks and all 39 unit/HTTP tests passed during packaging; every decompressed file hash matched its selected source snapshot. SHA-256: 71AD2A1386B1941AF187DDC07A1BE5ED5509CF7987987CD6FF85991F74197E62. This final verification note was added after the archive snapshot; rebuild with the documented script if runtime source changes. Existing archive remains ignored by Git. No container build, upload, deployment or push was performed.

Checkpoint 04 (2026-09-16): local baseline implemented and verified with 39 passing unit/HTTP tests, syntax/static/UI-reference/document-link checks and production dependency audit. Source, Docker/Compose, environment example, migration, dashboard, role-separated runtime, operations/deployment/testing docs and CI workflow are present. Standalone Git initialized on main, no commits and no remote. Live PostgreSQL/NATS, browser visual QA, container build and NEO runtime validation NOT yet run. No GitHub push or NEO App deployment performed.

### Intended deliverable

Web dashboard/API + transactional outbox; standalone JetStream worker; PostgreSQL 16 migrations; finite Cron trigger; local Docker Compose; security/reliability tests; deployment instructions for NEO App.

### Next steps

1. Read project instructions and inspect git status/log/remote. Finish/verify this user-authorized adaptation delivery on main if pending; matching local/remote hashes and a clean worktree are the completion evidence. Do not repeat a completed push or make unrelated changes. ZIP rebuilding and cloud redeployment are not included.
2. Run `pnpm check` and `pnpm test` after any changes. `pnpm build` is static validation, not a compiled bundle.
3. Obtain Docker or user-approved isolated PostgreSQL 16/NATS test services. Follow docs/TESTING.md; integration must use a fresh operations_test database. The test never deletes existing schema or fixtures. Do not use sibling .env files.
4. With Docker available, copy/fill .env.example locally (never commit), then follow README startup order: db/queue → build → migration → queue setup → web/worker → finite Cron. Finish the acceptance checklist in docs/TESTING.md, including browser UI and ingress checks when authorized/available.
5. When the user requests delivery, target zakihasny/test-service-worker with the branch they authorize. Run tests, review changes/secret exclusions, commit/push without force and verify remote HEAD. Rebuild Local File ZIP separately if requested. Platform updates must use code containing this change, not the old image/ZIP.

### Last executed verification (2026-09-16)

- `pnpm check`: PASS — JS syntax, static references, unique HTML IDs, referenced UI IDs and local Markdown links.
- `pnpm build`: baseline PASS; script is identical to the current passing `pnpm check`. Not separately rerun during adaptation; no frontend compilation needed.
- `pnpm test`: final adaptation run PASS — 54 tests, 0 failures, 0 skipped.
- `pnpm test:integration`: SKIPPED — 1 test, 0 executed because RUN_INTEGRATION was not enabled and no isolated services were supplied. This is NOT an integration pass.
- `pnpm audit --prod --audit-level high`: baseline PASS — registry returned No known vulnerabilities found. Not rerun during adaptation; dependency versions and lockfile are unchanged. This does not certify overall security.
- Git delivery preflight: independent root, branch main, origin zakihasny/test-service-worker, baseline commit 375829e on both local/remote; adaptation commit/push follows this checkpoint. .env/.env.production/node_modules/ZIP ignored, .env.example included. No actual .env or production secrets created.
- Docker/Compose build, CI workflow execution, browser visual testing and NEO deployment: NOT RUN.
- `git diff --check`: PASS. Browser configuration-form inspection was performed; application visual/end-to-end testing was not.

### Important implemented decisions

- Queue commands cannot expire automatically or evict old messages at capacity; failed publishes remain pending in DB.
- API/Cron secrets must differ; sample placeholders are rejected. Token is memory-only; logout clears rendered private data and obsolete-token responses are rejected.
- /healthz is liveness and /health/ready is DB/NATS connectivity, not proof Worker is consuming or all queue permissions are valid.
- Database SQL behavior is covered by an opt-in live suite but locally only scripted adapter tests have executed. No claim of production readiness.

### Environment notes

- Node.js is on PATH; npm is not. pnpm executable: C:\Users\ahmad_zaki\.cache\codex-runtimes\codex-primary-runtime\dependencies\bin\fallback\pnpm.cmd.
- Git executable: C:\Program Files\Git\cmd\git.exe.
- Docker was not found on PATH or its usual Program Files path. Live integration requires Docker or explicitly provided isolated PostgreSQL 16 and NATS JetStream test services.
- No .env has been created. Do not reuse credentials or databases from sibling applications.

### Resume instructions

Read AGENTS.md and skills.md first, inspect local Git status and DEVELOPMENT_LOG.md. Do not recreate finished files or overwrite user edits. Never use sibling repo .env files or their databases for tests. Use isolated Compose services or explicitly supplied test URLs. Update this checkpoint after every milestone.
