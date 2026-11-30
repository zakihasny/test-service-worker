# Employee - Asset Operations: project contract

This is project-specific development guidance, not a globally installed Codex skill.

## Scope and ownership

Independent Node.js 22+ application for NEO App. Never edit or depend on sibling repositories at runtime. Inspired by the existing FE-neo-app command processing and web-with-db asset domain, but uses its own schema and entrypoints. On 2026-09-16 the user explicitly authorized committing and pushing this application to https://github.com/zakihasny/test-service-worker. The target repository was empty at preflight; use main for the initial delivery. This does not authorize cloud deployment, unrelated repositories, force pushes, real credentials in source, or external notification integration. Future pushes still require an applicable user request.

## Architecture

- Web: static same-origin UI and authenticated API; accepts jobs atomically with an outbox, relays outbox to NATS; does NOT consume business commands.
- Worker: durable JetStream pull consumer, transactional business handlers, job idempotency, bounded business retries, failed-job history and dead-letter outbox. No public HTTP listener.
- Storage: standalone Redis 7.2.x, initialized with `pnpm migrate`. Both the Redis key prefix and JetStream namespace default to `operations_redis`. Start with a fresh Redis instance configured with AOF, `appendfsync always`, and `noeviction`.
- NEO Queue: two durable file-backed streams (commands and dead letters); namespace configurable. Same durable consumer shared by replicas. Credentials require bootstrap management privileges only for queue setup, not ordinary startup.
- Cron: finite authenticated HTTP trigger, UTC-day idempotency, no direct DB or queue access.
- Migration and queue bootstrap default to explicit one-off commands before application startup. Platforms without that UI can opt in using RUN_MIGRATIONS_ON_START=true and QUEUE_AUTO_SETUP=true on an initializer Web (or Worker). Both default false and require exact true/false strings. Run migration, assert schema, then bootstrap before starting application work; fail startup on any error. Recommend one initializer, then turn both flags off and reduce runtime privileges.
- Shared node src/start.js / pnpm start selects APP_ROLE=web (default) or worker from a fixed allowlist; explicit role commands remain valid. Never interpret arbitrary environment values as executable commands.
- Standalone queue bootstrap requires NATS_URL and optionally QUEUE_NAMESPACE. The finite Cron CLI requires only WEB_BASE_URL and its dedicated secret. Bootstrap rejects incompatible resources rather than silently changing existing streams; concurrent creation re-reads and validates the resource without overwriting it.
- NEO Cron HTTP mode has URL, method and header fields but no body field in the inspected dashboard. Authenticated empty POST is supported only on /api/cron/license.scan and /api/cron/report.generate, with server UTC date and stable daily keys. Nonempty bodies must remain bounded JSON objects; ordinary job creation still requires JSON. Never replace POST with an unauthenticated or side-effecting GET.

## Product scope

Manage sites, employees, assigned devices, licenses. Submit create jobs, inspect job results/failures and retry terminal failures. Scheduled license checks create dashboard alerts; scheduled inventory reports store JSON summaries in Redis. Email, CSV upload/export, object storage, SSO, multi-tenancy, salary and seating management are NOT implemented features.

## Reliability requirements

Write each job, command outbox entry and queued event in one Redis script. Check status and generation when committing business changes. ACK after durable completion or failure. If Redis is unavailable, NAK for redelivery. Persist business retry attempts and atomically write terminal failures and dead-letter outbox entries. Publish waits for PubAck and uses generation-aware message IDs. Another Web replica can reclaim expired outbox leases. Graceful shutdown drains active work. Initialize empty storage without seeding.

Commands use WorkQueue retention, 100 MiB default limit, no max-age expiry, and discard-new on capacity exhaustion; failed publishes stay pending in DB. Dead letters have a separate 100 MiB / seven-day rolling stream. Consumer broker redelivery is unlimited; the bounded business attempt count lives in DB. Web owns delivery of both command and failure outboxes. Every replica shares the same durable within one environment. Staging and production need separate DBs and queue namespaces. Redis connection and command deadlines are bounded. License scans page their reads and check the append-only index revision before writing alerts.

GET /healthz is process liveness; GET /health/ready checks DB and NATS connectivity only, not Worker processing or full stream permissions. A completed synthetic job is required for end-to-end health verification. Do not promise a port or TLS ingress change can be enforced by application code alone.

## Security and design

Fail closed without API_TOKEN (minimum 32 characters) and CRON_SHARED_SECRET (minimum 32 characters) on Web. Browser bearer token stays in memory only, never localStorage, HTML, or logs. This is a single-operator MVP, not a full identity platform. Use HTTPS in production and a private connection for DB/Queue; do not bypass TLS validation. Separate API and Cron credentials; require explicit request authorization, validate inputs, pass Redis script arguments as data, limit body size and listing sizes, use a strict CSP and same-origin browser mutations. Log identifiers and safe error codes, not payloads or credentials. BGN palette, readable typography, responsive tables/forms, native controls and accessible feedback. No automatic third-party assets or telemetry.

Reject example placeholders and equal API/Cron secrets. NATS URL supports token or user/password, URL-encoded credentials, explicit nats/tls, IPv6 and matching multi-host credentials. Logout clears private rendered data and token; stale responses from an earlier token must not restore data. Keep CI-only synthetic credentials unmistakably test-only. No real secrets in fixture output.

## Testing and implementation boundaries

Use pinned pnpm and pnpm-lock.yaml; do not add npm/yarn lockfiles. Run pnpm check, pnpm test and pnpm test:integration after relevant changes. Unit tests use scripted DB/queue adapters; do not claim them as live integrations. Integration is opt-in with RUN_INTEGRATION=1, TEST_REDIS_URL and TEST_NATS_URL, disposable loopback endpoints, Redis database 15, and unique test prefixes and queue namespaces. Tests must never reset/delete existing application data. Preserve test fixtures for explicit operator review/cleanup. CI workflow is a prepared verification path, not a proven result until executed.

Current inventory scope is list/create only with capped lists (200 inventory items, 100 jobs); edit/delete, search/pagination, long-running bulk jobs and production HA remain separate work. Docker/Compose files are prepared for local development. Do not conflate static UI assets with a deployable backend. Repository stays local with no commit/push/deploy until requested.

## Delivery and continuation

For a user-requested NEO App Local File ZIP, use scripts/package-local.ps1. Package the allowlisted source with Dockerfile/package.json/lockfile at archive root, not a containing project folder. Never include actual .env, .git, node_modules, keys, logs or other ZIPs. Keep prior artifacts as timestamped backups only when rebuilding with -Replace. Run checks/tests and verify every decompressed entry against its source hash. This is a Dockerfile source bundle, not a prebuilt image or proof of live deployability; document DB migration, queue bootstrap, runtime variables and separate Worker prerequisites. Packaging alone does not authorize deployment or push.

All source, migrations, tests, Docker and Compose definitions, env examples and documentation belong here. Keep a standalone Git repository and lockfile. Do not commit .env or data volumes. Before stopping, update `docs/RESUME.md` with exact completed work, tests, blockers, and next commands; append to `docs/DEVELOPMENT_LOG.md`. Never describe unexecuted live integration or platform deployment as verified.
