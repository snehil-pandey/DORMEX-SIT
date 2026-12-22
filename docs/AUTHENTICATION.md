# Authentication, Sessions & Three-Tier Identity

Dormex enforces **zero-trust server-managed session authentication** across every protected HTTP route and WebSocket connection. Client-side role switchers, hardcoded passwords, and static demo tokens are strictly prohibited.

For complete security invariants and role capability tables, see [Security Model](SECURITY_MODEL.md) and [Authorization Model](architecture/AUTHORIZATION_MODEL.md).

---

## 1. Authentication & Revocation Flow

```mermaid
sequenceDiagram
    participant C as Browser SPA
    participant S as Express Server
    participant A as InstitutionalAuthService
    participant DB as Session & User Store
    participant WS as WebSocket (/ws)

    C->>S: POST /api/auth/login (tenantId, identifier, password)
    S->>A: Rate-limit check + scrypt + timingSafeEqual
    A->>DB: Create 256-bit session + csrfToken + sessionVersion
    A-->>C: Set-Cookie dormex_session (HttpOnly, SameSite=Lax) + csrfToken
    C->>S: Mutating Request (Cookie + X-CSRF-Token)
    S->>A: Verify cookie, CSRF, user.active, sessionVersion, supervising Warden
    alt Valid
        S-->>C: 200 OK (tenant-scoped response)
    else Revoked / Expired / Invalid CSRF
        S-->>C: 401 or 403
        WS-->>C: session:revoked
    end
```

---

## 2. Core Controls

| Mechanism | Implementation |
| :--- | :--- |
| **Password Hashing** | `crypto.scryptSync` (`N=16384, r=8, p=1, keylen=64`) with per-user random salt and `crypto.timingSafeEqual` verification. |
| **Session Cookie** | 256-bit random token in `HttpOnly; SameSite=Lax` cookie (`dormex_session`), HMAC-SHA256 signed with `SESSION_SECRET` and verified against MongoDB `dormex_sessions` / `dormex_users`. |
| **CSRF Protection** | Session-bound 256-bit `csrfToken` required via `X-CSRF-Token` on all mutating (`POST`, `PUT`, `PATCH`, `DELETE`) requests. |
| **Brute-Force Limiting** | Per-principal rate-limit windows stored in `dormex_auth_rate_limits` (`429 AUTH_RATE_LIMITED`). |
| **Live Revocation** | Every request & WebSocket frame checks `user.active`, `user.sessionVersion`, and (for `DEPUTY_WARDEN`) active supervising `Warden`. |
| **Controlled Credential Rotation** | `POST /api/auth/provision-evaluation-credential` requires an authenticated `CHIEF_WARDEN` or authorized `DEVELOPER_OBSERVER` and honors post-handover support-grant locks. |

---

## 3. Three-Tier Identity & Three Permission Namespaces

Implemented in `src/domain/threeTierIdentityEngine.ts` and `src/domain/permissionRegistry.ts` (**84 permission keys**, **10 canonical roles**, zero billing/subscription keys):

| Account Category | Namespace | Roles | Boundary |
| :--- | :--- | :--- | :--- |
| `PLATFORM_STAFF` | `PLATFORM_ROLE` | `DEVELOPER_OBSERVER` (`PLATFORM_OWNER`) | `__PLATFORM__` only (`/dev/*`). Blocked from `/app/*`. |
| `OFFICE_PERSONNEL` | `INSTITUTIONAL_ROLE` | `INSTITUTION_OWNER`, `INSTITUTION_ADMIN`, `CHIEF_WARDEN`, `ALLOCATION_OFFICER`, `INSTITUTIONAL_AUDITOR`, `HOSTEL_OFFICE`, `WARDEN`, `DEPUTY_WARDEN` | Tenant- or building-scoped (`/app/*`). Blocked from `/api/v1/developer/control-plane/*` (`403`). |
| `ORDINARY_USER` | `USER_CATEGORY` | `STUDENT` | `SELF`-scoped (`user.studentId`). Never granted administrative privileges. |

---

## 4. Platform Developer Bootstrap

On a fresh environment with zero `PLATFORM_OWNER` principals:
- Navigating to `/dev` displays the **Platform Owner First-Run Claim Gate** (`POST /api/v1/developer/auth/claim-owner`).
- Once claimed (or bootstrapped via `DEVELOPER_ADMIN_EMAIL` / `DEVELOPER_ADMIN_PASSWORD` server env vars), claim setup locks permanently and `/dev` switches to the standard developer sign-in form.
- See screenshots in [UI Showcase — Auth Gates](UI_SHOWCASE.md#42-authentication-onboarding-gates-docsscreenshotsauth).
