# DORMEX — Route & Endpoint Catalog

Status Legend:
- **Implemented and verified**: Implemented in backend, exercised by automated tests or live end-to-end verification.
- **Implemented but not verified**: Implemented in backend, not yet exercised by an end-to-end test case.
- **Blocked by external configuration**: Implemented cleanly, requires external runtime secrets (e.g. GitHub App token or webhook secret) for live external delivery.
- **Deprecated**: Disabled or superseded by `/api/v1/*`.

## 1. Frontend Routes

| Route | Trust Boundary | Auth / Role Guard | Status |
|---|---|---|---|
| `/` | Public | Public (zero tenant creation controls) | Implemented and verified |
| `/about`, `/platform`, `/security`, `/contact`, `/privacy`, `/terms` | Public | Public | Implemented and verified |
| `/request-access`, `/institution-request` | Public | Public (rate-limited submission) | Implemented and verified |
| `/request-status` | Public | Public (requires ref + access code) | Implemented and verified |
| `/login`, `/<slug>/login` | Public / Tenant Entry | Public credential entry | Implemented and verified |
| `/<slug>/student` | Institutional | `STUDENT` in `<slug>` | Implemented and verified |
| `/<slug>/staff` | Institutional | `HOSTEL_OFFICE`, `WARDEN`, `DEPUTY_WARDEN`, `CHIEF_WARDEN` in `<slug>` | Implemented and verified |
| `/<slug>/admin` | Institutional | `CHIEF_WARDEN` in `<slug>` | Implemented and verified |
| `/<slug>/support/requests` | Institutional | Staff / Chief Warden in `<slug>` | Implemented and verified |
| `/<slug>/profile`, `/<slug>/notifications`, `/<slug>/settings` | Institutional | Authenticated member of `<slug>` | Implemented and verified |
| `/devographics` | Platform Developer | Platform Developer only (`403` for Chief Warden) | Implemented and verified |

## 2. Versioned Backend API (`/api/v1/*`)

### Public & Onboarding Endpoints
| Method & Path | Purpose | Status |
|---|---|---|
| `GET /api/v1/public/institutions/:slug` | Safe public login branding metadata | Implemented and verified |
| `POST /api/v1/institution-requests` | Rate-limited institutional access request submission | Implemented and verified |
| `GET /api/v1/institution-requests/:requestId` | Access-code verified status lookup | Implemented and verified |

### A. Authentication Endpoints
| Method & Path | Purpose | Status |
|---|---|---|
| `POST /api/v1/auth/login` | Institutional login (slug/tenantId + identifier + password) | Implemented and verified |
| `POST /api/v1/auth/logout` | Session revocation & cookie clearing | Implemented and verified |
| `GET /api/v1/auth/session` | Active session & trust boundary resolution | Implemented and verified |
| `POST /api/v1/auth/refresh` | Rotate session token & extend expiry | Implemented but not verified |
| `POST /api/v1/auth/revoke` | Revoke all active sessions for current user | Implemented but not verified |
| `POST /api/v1/auth/password/forgot` | Enumeration-safe recovery token issuance | Implemented but not verified |
| `POST /api/v1/auth/password/reset` | Complete password reset via hashed token | Implemented but not verified |
| `GET /api/v1/developer/auth/status` | Check whether platform developer owner is configured | Implemented and verified |
| `POST /api/v1/developer/auth/claim-owner` | One-time atomic first-run developer owner claim | Implemented and verified |
| `POST /api/v1/developer/auth/login` | Isolated Platform Developer authentication | Implemented and verified |

### B. Institution Endpoints
| Method & Path | Purpose | Status |
|---|---|---|
| `GET /api/v1/institutions/current` | Current authenticated institution record | Implemented and verified |
| `GET /api/v1/institutions/:institutionId` | Tenant-scoped institution record | Implemented and verified |
| `GET /api/v1/institutions/:institutionId/configuration` | Institution terminology, modules, and hierarchy schema | Implemented but not verified |
| `PATCH /api/v1/institutions/:institutionId/configuration` | Update white-label branding & terminology (Chief Warden) | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/modules` | List enabled modules for tenant | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/branding` | Fetch tenant branding tokens | Implemented but not verified |

### C. Student Endpoints
| Method & Path | Purpose | Status |
|---|---|---|
| `GET /api/v1/institutions/:institutionId/students/me` | Authenticated student profile | Implemented but not verified |
| `PATCH /api/v1/institutions/:institutionId/students/me` | Update student program/year | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/students/me/application` | Student application & documents status | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/applications` | Submit accommodation application | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/students/me/allocation` | Current allocation & queue entries | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/students/me/accommodation` | Assigned room, fees, key, and history | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/room-change-requests` | Submit room transfer request | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/students/me/notifications` | Student notifications feed | Implemented but not verified |

### D. Staff & Operational Endpoints
| Method & Path | Purpose | Status |
|---|---|---|
| `GET /api/v1/institutions/:institutionId/staff/me/workspace` | Role-scoped buildings & pending operational counts | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/buildings/:buildingId/overview` | Building-scoped floors, rooms, seats, complaints | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/students` | Scope-filtered student roster | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/requests` | Building/institution room change & complaint queue | Implemented but not verified |
| `PATCH /api/v1/institutions/:institutionId/requests/:requestId` | Decide room transfer or update complaint status | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/documents/:documentId/verification` | Verify or reject quarantined student document | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/staff/:staffId/delegations` | Delegate Deputy Warden under supervising Warden | Implemented but not verified |
| `DELETE /api/v1/institutions/:institutionId/staff/:staffId/delegations/:delegationId` | Revoke delegation and terminate deputy sessions | Implemented but not verified |

### E. Building & Floor Plan Endpoints
| Method & Path | Purpose | Status |
|---|---|---|
| `GET /api/v1/institutions/:institutionId/buildings` | List tenant buildings | Implemented and verified |
| `POST /api/v1/institutions/:institutionId/buildings/proposals` | Propose new building + floor/room/seat containment | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/buildings/:buildingId` | Building detail | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/buildings/:buildingId/floors` | Floors for building | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/floors/:floorId/floor-plan` | Live floor plan + revision drafts | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/floors/:floorId/floor-plan/revisions` | Create draft floor-plan revision | Implemented but not verified |
| `PATCH /api/v1/institutions/:institutionId/floor-plan-revisions/:revisionId` | Update draft revision with optimistic version check | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/floor-plan-revisions/:revisionId/validate` | Run AABB + active allocation conflict validation | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/floor-plan-revisions/:revisionId/submit` | Submit revision for review | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/floor-plan-revisions/:revisionId/approve` | Approve revision (Chief Warden) | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/floor-plan-revisions/:revisionId/publish` | Atomically publish revision to live inventory | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/floors/:floorId/floor-plan/history` | Immutable revision history for floor | Implemented but not verified |

### F. Organizational Hierarchy & Role Endpoints
| Method & Path | Purpose | Status |
|---|---|---|
| `GET /api/v1/institutions/:institutionId/hierarchy` | Five separated relationship graphs & org units | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/hierarchy/schema` | Allowed hierarchy unit types & graph layers | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/hierarchy/nodes` | Add validated organizational node | Implemented but not verified |
| `PATCH /api/v1/institutions/:institutionId/hierarchy/nodes/:nodeId` | Update organizational node (cycle-checked) | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/hierarchy/changes` | Save draft multi-graph hierarchy revision | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/hierarchy/changes/:changeId/approve` | Approve/publish hierarchy revision | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/roles` | List institutional role definitions & labels | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/roles` | Customize institutional role label | Implemented but not verified |
| `PATCH /api/v1/institutions/:institutionId/roles/:roleId` | Update institutional role display label | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/role-assignments` | Grant scoped authority edge | Implemented but not verified |
| `DELETE /api/v1/institutions/:institutionId/role-assignments/:assignmentId` | Revoke scoped authority edge | Implemented but not verified |

### G. Allocation Endpoints (20/15/5)
| Method & Path | Purpose | Status |
|---|---|---|
| `GET /api/v1/institutions/:institutionId/allocation/cycles` | List 20/15/5 allocation cycles | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/allocation/cycles` | Create new 20/15/5 cycle with isolated pools | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/allocation/cycles/:cycleId` | Cycle state & active pools | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/allocation/cycles/:cycleId/open` | Open priority protection window | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/allocation/cycles/:cycleId/close` | Close priority window & release unused places | Implemented but not verified |
| `GET /api/v1/institutions/:institutionId/allocation/cycles/:cycleId/queue` | Deterministic waiting-room queue | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/allocation/entries` | Enqueue verified eligible student | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/allocation/sessions/:sessionId/confirm` | Atomic idempotent seat confirmation | Implemented but not verified |
| `POST /api/v1/institutions/:institutionId/allocation/sessions/:sessionId/cancel` | Withdraw waiting-room entry | Implemented but not verified |

### H. Institutional Platform Change Requests
| Method & Path | Purpose | Status |
|---|---|---|
| `POST /api/v1/institutions/:institutionId/platform-requests` | Submit platform request + redact & sync GitHub | Implemented and verified |
| `GET /api/v1/institutions/:institutionId/platform-requests` | List own institution requests (internal notes stripped) | Implemented and verified |
| `GET /api/v1/institutions/:institutionId/platform-requests/:requestId` | Request detail (internal notes stripped) | Implemented and verified |
| `POST /api/v1/institutions/:institutionId/platform-requests/:requestId/comments` | Post institutional clarification comment | Implemented and verified |

### I. Restricted Developer APIs (`/api/v1/developer/*`)
| Method & Path | Purpose | Status |
|---|---|---|
| `GET /api/v1/developer/overview` | Platform-wide real counts & sync health | Implemented and verified |
| `GET /api/v1/developer/institution-requests` | List public institutional access requests | Implemented and verified |
| `POST /api/v1/developer/institution-requests/:requestId/review` | Approve, mark under review, or reject access request | Implemented and verified |
| `GET /api/v1/developer/institutions` | List all provisioned institutions + real stats | Implemented and verified |
| `POST /api/v1/developer/institutions` | Provision isolated tenant, slug, modules & Chief Warden | Implemented and verified |
| `GET /api/v1/developer/institutions/:institutionId` | Inspect institution record | Implemented but not verified |
| `PATCH /api/v1/developer/institutions/:institutionId` | Update tenant modules, hierarchy types & branding | Implemented but not verified |
| `POST /api/v1/developer/institutions/:institutionId/suspend` | Suspend tenant & terminate active sessions | Implemented and verified |
| `POST /api/v1/developer/institutions/:institutionId/activate` | Reactivate suspended tenant | Implemented and verified |
| `GET /api/v1/developer/requests` | Cross-tenant institutional change request inbox | Implemented and verified |
| `GET /api/v1/developer/requests/:requestId` | Full request detail including internal notes | Implemented and verified |
| `PATCH /api/v1/developer/requests/:requestId` | Triage status, internal notes, public replies, PR links | Implemented and verified |
| `POST /api/v1/developer/requests/:requestId/sync-github` | Idempotent GitHub Issue sync / retry | Blocked by external configuration (live API) / Verified (`PENDING_SYNC` & `RESTRICTED_LOCAL_ONLY`) |
| `GET /api/v1/developer/github/issues` | Linked GitHub issues & webhook delivery log | Implemented and verified |
| `GET /api/v1/developer/modules` | Platform module catalog & storage capabilities | Implemented and verified |
| `GET /api/v1/developer/health` | Runtime health, schema version, realtime socket count | Implemented and verified |
| `GET /api/v1/developer/audit` | Platform security & developer audit ledger | Implemented and verified |

### J. Signed GitHub Webhook & Deprecated Routes
| Method & Path | Purpose | Status |
|---|---|---|
| `POST /api/v1/webhooks/github` | HMAC-SHA256 verified, delivery-deduplicated GitHub webhook | Implemented and verified (HMAC test); live delivery blocked by external `GITHUB_WEBHOOK_SECRET` |
| `POST /api/onboarding/bootstrap-institution` | Legacy public self-provisioning endpoint | Deprecated (`403 PUBLIC_PROVISIONING_DISABLED`) |
