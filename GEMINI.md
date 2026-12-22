# Gemini Agent Engineering Instructions (`GEMINI.md`)

Refer to `/AGENTS.md`, `/docs/ARCHITECTURE.md`, `/docs/SECURITY_MODEL.md`, and `/docs/REQUIREMENTS_REGISTER.md` as the authoritative engineering constitution for this repository.

## Core Mandates
1. **Governing Principle**: *"The visual editor is never the authority. The database and domain rules are the authority; the editor is simply the interface through which authorized people propose and manage changes."*
2. **Authentication**: Use only server-managed `HttpOnly` sessions (`InstitutionalAuthService` in `src/domain/sessionAuth.ts`) and runtime evaluation credential provisioning (`/api/auth/provision-evaluation-credential`). Never add client-side role switchers or hardcoded credentials.
3. **Persistence**: Route all state mutations through `repository.executeTransaction(...)` in `src/domain/repository.ts` with appropriate capability requirements (`requireAcidTransactions`, `requireAtomicRevisionPublishing`, `requireConcurrentAllocationLocking`).
4. **Revisions & Allocation Protection**: All floor-plan and organizational hierarchy changes must use the transactional revision lifecycle in `src/domain/revisionEngine.ts` and enforce active allocation protection before publishing.
5. **Three-Tier Identity, Role Studio & Database Admin Center**: Enforce `PLATFORM_STAFF | OFFICE_PERSONNEL | ORDINARY_USER` identity separation (`src/domain/threeTierIdentityEngine.ts`), registry-backed permissions (`src/domain/permissionRegistry.ts`, with zero billing/subscription features), and safeguarded Database Admin operations (`src/domain/databaseAdminEngine.ts`).
6. **CI/CD & Schema Integrity**: Keep `package-lock.json` synchronized with `package.json`, preserve pinned action SHAs and zero retired `DATABASE_URL` references (`.github/workflows/*`), ensure all migrations in `MONGO_MIGRATIONS` remain monotonic and idempotent, and run `npm run ci:verify` cleanly before shipping changes.
