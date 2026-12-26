# DORMEX — College Administrator Guide

This guide explains how an authorized university or college operates on DORMEX using the platform's implemented routes, security boundaries, and APIs.

---

## 1. How to Join DORMEX

1. Submit an institutional onboarding request at **`/request-access`** (or `/institution-request`) with your institution name, preferred URL slug, contact email, and expected capacity.
2. Track your request at **`/request-status`** using the reference ID returned on submission.
3. A verified **Platform Owner** reviews the request in **`/dev/approvals`** and creates the institution in **`/dev/institutions`** using the lifecycle:
   `DRAFT → SUBMITTED → UNDER_REVIEW → APPROVED → PROVISIONING (10-step) → ACTIVE`.
4. Creating an institution **never** populates students, staff, or demo data automatically.

---

## 2. How the Institution Administrator Account Is Provisioned

- After approval, the Platform Owner runs the 10-step provisioning workflow or uses **Invite Institutional Administrator** in **`/dev/institutions`** (`POST /api/v1/developer/control-plane/institutions/:institutionId/invite-admin`).
- Accounts are strictly assigned `accountCategory: OFFICE_PERSONNEL` within your institution's unique `tenantId`.
- Sign in at **`/i/<your-slug>/login`**. Your role, tenant boundary, and workspace destination are resolved strictly by the server.

---

## 3. Configure Departments and Academic Years

- Sign in as `INSTITUTION_OWNER`, `INSTITUTION_ADMIN`, or `CHIEF_WARDEN`.
- Open **`/app/chief-warden/structure`** to configure campus units, departments, and reporting hierarchies.
- Academic structure APIs enforce tenant isolation:
  - `POST /api/config/academic-structure`
  - `POST /api/config/identifier-profiles` (configure your student registration ID/USN format)
  - `POST /api/config/field-definitions`

---

## 4. Configure Hostels and Accommodation

- Open **`/app/chief-warden/floor-plans`** (or **`/app/hostel-office/buildings`** for proposals).
- Building and floor-plan changes progress through versioned revisions (`DRAFT → VALIDATING → SUBMITTED → UNDER_REVIEW → APPROVED → PUBLISHED`).
- Reducing room capacity below occupied beds or deleting occupied rooms/seats is blocked (`409`) unless an authorized reassignment is attached.

---

## 5. Prepare Student and Staff Data

- Download standardized CSV templates from:
  `GET /api/v1/institutions/:institutionId/import-templates`
- Available templates: `departments`, `academic_years`, `buildings`, `floors`, `rooms`, `seats`, `staff`, and `students`.
- **Security requirements:**
  - Never include a `password` column in import files.
  - Never begin cell values with spreadsheet formula characters (`=`, `+`, `-`, `@`, tab, or carriage return).
  - Keep each batch under **1 MB** and **500 rows**.
  - Duplicate emails, duplicate registration IDs, invalid identifier formats, and emails colliding with internal Platform Staff accounts are flagged before commit.

---

## 6. Import Institutional Records

1. Validate without writing using:
   `POST /api/v1/institutions/:institutionId/users/import/preview`
2. Review valid, duplicate, and invalid rows.
3. Explicitly commit valid rows using:
   `POST /api/v1/institutions/:institutionId/users/import/execute`
4. Every import records an immutable entry in your institution's audit ledger. Imported student records are always `ORDINARY_USER` and can **never** receive administrative privileges.

---

## 7. How Students Activate Accounts

- Institutions control onboarding policy via `PATCH /api/v1/institutions/:institutionId/onboarding-policy`:
  - `allowPublicSelfSignup`: disabled by default.
  - `requirePreRegistrationMatch`: enabled by default (recommended).
  - `allowedEmailDomains`: restrict onboarding to official institutional domains.
- Pre-registered students activate at `/i/<your-slug>/login` (calling `POST /api/v1/public/institutions/:slug/activate-user`) after verifying their email and registration identifier.

---

## 8. How Staff Permissions Work

DORMEX enforces three immutable identity categories and three separate role namespaces:

| Account Category | Role Namespace | Scope |
|---|---|---|
| `PLATFORM_STAFF` | `PLATFORM_ROLE` | `__PLATFORM__` control plane only |
| `OFFICE_PERSONNEL` | `INSTITUTIONAL_ROLE` | Single institution (`tenantId`) |
| `ORDINARY_USER` | `USER_CATEGORY` | Self only — zero admin privileges |

Configure institutional roles via `/app/chief-warden/governance` (`GET/POST /api/v1/institutions/:institutionId/roles/studio`).

---

## 9. How Hostel Allocations Operate

- Allocation cycles enforce the configured admission split (default `20 = 15 Standard + 5 Priority`).
- Standard admissions cannot consume protected priority places while the priority window is open.
- Versioned policies and read-only simulations are managed in **`/app/chief-warden/policies`**.
- Active turn expiration is enforced lazily on requests and optionally via `POST /api/cron/expire-turns` (protected by `CRON_SECRET`).

---

## 10. Manage Complaints and Notifications

- Students submit complaints and room-transfer requests from **`/app/student/requests`**.
- Staff triage and update requests from **`/app/warden`** or **`/app/hostel-office`**.
- Platform support requests are submitted by authorized administrators from **`/app/platform-requests`**.

---

## 11. Export Records

- Institutional and platform audit trails are append-only and SHA-256 hash-chained.
- Authorized platform operators can verify integrity via `GET /api/v1/developer/control-plane/audit/verify-chain`.
- Exports sanitize spreadsheet formula prefixes to prevent Excel CSV injection.

---

## 12. Handle Account and Security Issues

- **Immediate revocation:** Suspending or revoking a user increments `sessionVersion` and revokes active server sessions immediately (`PATCH /api/v1/institutions/:institutionId/office-personnel/:userId` or `/users/:userId/lifecycle`).
- **Support access:** Platform staff cannot read your tenant data without a time-limited, scoped, audited support grant (`POST /api/v1/institutions/:institutionId/support-access/submit`).
- **Credential rotation:** Rotate `FIREBASE_ADMIN_PRIVATE_KEY`, `SESSION_SECRET`, and `CRON_SECRET` directly in your hosting provider's environment settings (never commit secrets to Git).
- **Suspicious activity:** Review **`/app/chief-warden/audit`** for `DENIED`, `CONFLICT`, and `SECURITY_EVENT` entries.
