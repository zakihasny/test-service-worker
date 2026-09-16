# Resume checkpoint

## Current state

GitHub delivery checkpoint (2026-09-16): user authorized commit and push to https://github.com/zakihasny/test-service-worker. Remote was reachable and empty during preflight; target branch main. Re-ran source checks and 39 unit/HTTP tests successfully; integration remains skipped. This checkpoint records pre-push verification. Confirm completed delivery from `git log -1`, `git status -sb`, and matching local HEAD / remote refs/heads/main; do not reinitialize the repository. ZIP, node_modules and actual .env files must stay excluded. No NEO deployment is authorized by this delivery request.

Packaging follow-up (2026-09-16): user requested employeeassetoperation-localfile.zip for NEO App Web Service Local File. Added scripts/package-local.ps1 and docs/LOCAL_FILE.md; README/skills updated. Packaging runs source checks and tests, excludes credentials/dependencies/Git metadata, and verifies every decompressed entry hash. Confirm archive result and current build notes before reuse; Docker/live NEO verification remains pending. No deployment authorized by this ZIP request.

Packaging result: SUCCESS, 45 entries, 65,770 bytes. Source checks and all 39 unit/HTTP tests passed during packaging; every decompressed file hash matched its selected source snapshot. SHA-256: 71AD2A1386B1941AF187DDC07A1BE5ED5509CF7987987CD6FF85991F74197E62. This final verification note was added after the archive snapshot; rebuild with the documented script if runtime source changes. Existing archive remains ignored by Git. No container build, upload, deployment or push was performed.

Checkpoint 04 (2026-09-16): local baseline implemented and verified with 39 passing unit/HTTP tests, syntax/static/UI-reference/document-link checks and production dependency audit. Source, Docker/Compose, environment example, migration, dashboard, role-separated runtime, operations/deployment/testing docs and CI workflow are present. Standalone Git initialized on main, no commits and no remote. Live PostgreSQL/NATS, browser visual QA, container build and NEO runtime validation NOT yet run. No GitHub push or NEO App deployment performed.

## Intended deliverable

Web dashboard/API + transactional outbox; standalone JetStream worker; PostgreSQL 16 migrations; finite Cron trigger; local Docker Compose; security/reliability tests; deployment instructions for NEO App.

## Next steps

1. Read project instructions and inspect git status/log/remote. Commit and push to the specified GitHub repository are now authorized for this delivery; do not recreate or reinitialize this repository.
2. Run `pnpm check` and `pnpm test` after any changes. `pnpm build` is static validation, not a compiled bundle.
3. Obtain Docker or user-approved isolated PostgreSQL 16/NATS test services. Follow docs/TESTING.md; integration must use a fresh operations_test database. The test never deletes existing schema or fixtures. Do not use sibling .env files.
4. With Docker available, copy/fill .env.example locally (never commit), then follow README startup order: db/queue → build → migration → queue setup → web/worker → finite Cron. Finish the acceptance checklist in docs/TESTING.md, including browser UI and ingress checks when authorized/available.
5. GitHub destination is now explicitly zakihasny/test-service-worker, main. Review staged files and secret exclusions; push normally without force and verify remote HEAD. Future unrelated changes/deployments need a new user request. Never infer a remote from sibling repositories.

## Last executed verification (2026-09-16)

- `pnpm check`: PASS — JS syntax, static references, unique HTML IDs, referenced UI IDs and local Markdown links.
- `pnpm build`: PASS — same checks; no frontend compilation needed.
- `pnpm test`: PASS — 39 tests, 0 failures, 0 skipped.
- `pnpm test:integration`: SKIPPED — 1 test, 0 executed because RUN_INTEGRATION was not enabled and no isolated services were supplied. This is NOT an integration pass.
- `pnpm audit --prod --audit-level high`: PASS — registry returned No known vulnerabilities found. Network sandbox initially blocked this read-only check; completed with approved network access. This does not certify overall security.
- Git: independent root, branch main, no remote/commit; .env/.env.production/node_modules ignored, .env.example included. No actual .env or production secrets created.
- Docker/Compose build, CI workflow execution, browser visual testing and NEO deployment: NOT RUN.

## Important implemented decisions

- Queue commands cannot expire automatically or evict old messages at capacity; failed publishes remain pending in DB.
- API/Cron secrets must differ; sample placeholders are rejected. Token is memory-only; logout clears rendered private data and obsolete-token responses are rejected.
- /healthz is liveness and /health/ready is DB/NATS connectivity, not proof Worker is consuming or all queue permissions are valid.
- Database SQL behavior is covered by an opt-in live suite but locally only scripted adapter tests have executed. No claim of production readiness.

## Environment notes

- Node.js is on PATH; npm is not. pnpm executable: C:\Users\ahmad_zaki\.cache\codex-runtimes\codex-primary-runtime\dependencies\bin\fallback\pnpm.cmd.
- Git executable: C:\Program Files\Git\cmd\git.exe.
- Docker was not found on PATH or its usual Program Files path. Live integration requires Docker or explicitly provided isolated PostgreSQL 16 and NATS JetStream test services.
- No .env has been created. Do not reuse credentials or databases from sibling applications.

## Resume instructions

Read AGENTS.md and skills.md first, inspect local Git status and DEVELOPMENT_LOG.md. Do not recreate finished files or overwrite user edits. Never use sibling repo .env files or their databases for tests. Use isolated Compose services or explicitly supplied test URLs. Update this checkpoint after every milestone.
