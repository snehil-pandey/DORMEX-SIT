# DORMEX — Institutional Request Workflows

DORMEX implements two distinct institutional request lifecycles:

## 1. Public Institution Access Request (Pre-Onboarding)
- **Entry Points**: `/request-access` or `/institution-request` -> `POST /api/v1/institution-requests` (rate-limited: 10 requests / 15 min per IP).
- **Outputs**: Unique `requestRef` (e.g. `DORMEX-REQ-2026-0001`) and one-time verification `accessCode` (`DXR-...`), stored server-side exclusively as a SHA-256 hash (`accessCodeHash`).
- **Status Tracking**: `/request-status` -> `GET /api/v1/institution-requests/:requestId?accessCode=...` (constant-time hash verification, rate-limited).
- **Provisioning**: Platform Developer reviews in `/devographics` (`UNDER_REVIEW`, `APPROVED`, `REJECTED`) and provisions the institution via `POST /api/v1/developer/institutions`, activating `/<slug>/login` and linking the request to the new tenant.

## 2. Institutional Platform Change Request (Post-Onboarding)
- **Entry Point**: `/<slug>/support/requests` -> `POST /api/v1/institutions/:institutionId/platform-requests` (restricted to authenticated Staff / Chief Warden of that institution).
- **Categories**: `BUG_REPORT`, `FEATURE_REQUEST`, `CONFIGURATION_CHANGE`, `MODULE_ACTIVATION`, `INTEGRATION_REQUEST`, `SECURITY_ISSUE`, `DATA_EXPORT_MIGRATION`, `UI_UX_IMPROVEMENT`.
- **Database-First Persistence**: Requests are persisted atomically to the repository *before* attempting GitHub synchronization so no institutional request is ever lost if GitHub is unconfigured or unreachable.
- **Lifecycle**:
  `SUBMITTED -> ISSUE_CREATED -> UNDER_REVIEW -> ACCEPTED / NEEDS_INFORMATION / REJECTED -> IN_PROGRESS -> RESOLVED -> CLOSED`
- **Visibility Separation**:
  - Institutional users see only their own tenant's requests, status timeline, public platform replies, and GitHub issue links only if explicitly marked `isPubliclyVisible === true`.
  - Internal developer notes (`internalDeveloperNotes`) are stripped server-side before returning any institutional response.
