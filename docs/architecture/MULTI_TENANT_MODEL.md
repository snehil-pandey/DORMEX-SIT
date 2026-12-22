# DORMEX — Multi-Tenant Model

## 1. Tenant Identity & Stable Slugs
Every provisioned institution receives:
- An immutable internal `tenantId` (e.g. `tenant_sit_m3x1`)
- A unique, lowercase URL `slug` (e.g. `sit`, `chinmaya-vidyalaya`) validated against reserved platform paths (`about`, `platform`, `security`, `contact`, `request-access`, `institution-request`, `request-status`, `login`, `privacy`, `terms`, `devographics`, `api`, `ws`)
- Customizable `systemDisplayName`, `institutionLogoText`, `terminology`, `roleLabels`, `enabledModules`, and `allowedHierarchyTypes`

## 2. Institution Lifecycle State Machine
`REQUESTED -> UNDER_REVIEW -> APPROVED -> PROVISIONING -> ACTIVE`

Alternative and operational states:
- `REJECTED`: Access request declined with recorded review notes.
- `SUSPENDED`: Provisioned institution temporarily locked by Platform Developer; immediately invalidates active sessions and blocks new logins (`403 INSTITUTION_SUSPENDED`).
- `ARCHIVED`: Decommissioned institutional record retained read-only for audit preservation.

Every transition appends an immutable `InstitutionProvisioningEvent` to `tenant.provisioningHistory`.

## 3. Hard Tenant Isolation Enforcement
- **Session Binding**: Every `ServerSessionRecord` stores `tenantId` and `userId`.
- **REST Enforcement**: `resolveAuthorizedInstitution` resolves `:institutionId` (by `tenantId` or `slug`) and verifies `tenant.tenantId === auth.user.tenantId`. Any mismatch returns `403 TENANT_BOUNDARY_VIOLATION`.
- **State Filtering**: `filterStateForTenantScope` filters all 20+ entity collections strictly by `authenticatedTenantId`, strips `institutionAccessRequests`, `githubWebhookEvents`, and `internalDeveloperNotes`, and prevents cross-tenant leakage over REST and WebSockets.
- **URL Routing**: Navigating to `/<other-slug>/admin` never elevates or switches tenant scope; the UI renders a `403 Cross-Tenant Isolation` screen and backend APIs refuse cross-tenant calls.
