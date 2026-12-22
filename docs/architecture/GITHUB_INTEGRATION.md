# DORMEX — GitHub Integration & Synchronization Architecture

## 1. Security & Redaction Policy
Before any institutional platform request is formatted for GitHub (`src/domain/githubIntegration.ts`):
- **Automatic Redaction (`redactSensitiveTextForGitHub`)**: Strips email addresses, phone numbers, Bearer tokens, JWTs, `ghp_`/`github_pat_` tokens, API keys, and cookie headers.
- **Security Issue Restriction**: Any request with `category === 'SECURITY_ISSUE'` is **never** automatically published to GitHub. Its sync record is marked `RESTRICTED_LOCAL_ONLY` and kept exclusively inside the platform database for private review in `/devographics`.
- **Zero Client Secrets & Dynamic App Tokens**: GitHub credentials (`GITHUB_REPOSITORY`, `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_WEBHOOK_SECRET`) are read strictly on the server via `process.env`, exchanged dynamically for short-lived installation access tokens, and never bundled into frontend code. See `/docs/architecture/ENVIRONMENT_CONFIGURATION.md` for the single authoritative environment-variable reference.

## 2. Structured Issue Payload Format
Generated issues use title format:
`[Institution Request] [Category] Short description`

And populate all structured engineering sections: Request Reference, Institution Name/Slug/ID, Requesting Role, Category, Priority, Impact & Urgency, Summary, Problem Statement, Desired Outcome, Business Justification, Affected Modules, Affected Roles, Expected Behavior, Constraints, Reproduction Steps, Sanitized Error Info, Acceptance Criteria, Attachment Metadata, Correlation ID, Submission Timestamp, and Labels (`institution-request`, `category:<cat>`, `priority:<pri>`, `tenant:<slug>`).

## 3. Idempotent Sync & Graceful Degradation
- Database persistence executes first (`SUBMITTED`).
- If GitHub environment variables are absent, the sync record is stored cleanly as `PENDING_SYNC` with a clear configuration explanation—never fabricating a fake issue URL or number.
- If a request already holds a `SYNCED` GitHub issue, subsequent retry calls (`POST /api/v1/developer/requests/:requestId/sync-github`) return the existing issue without creating duplicates.

## 4. Signed Webhook Receiver (`POST /api/v1/webhooks/github`)
- Captures exact raw HTTP request bytes (`rawBodyBuffer`) inside `express.json({ verify })`.
- Validates `X-Hub-Signature-256` against `GITHUB_WEBHOOK_SECRET` using HMAC-SHA256 + `crypto.timingSafeEqual`. Returns `401` on invalid signatures and `503` when `GITHUB_WEBHOOK_SECRET` is unconfigured.
- Deduplicates deliveries by `X-GitHub-Delivery` header in `githubWebhookEvents` so retried GitHub webhooks are strictly idempotent.
- Synchronizes `issues` (`closed` -> `RESOLVED`, `reopened` -> `IN_PROGRESS`) and Pull Request URLs onto the linked `PlatformChangeRequest`.
