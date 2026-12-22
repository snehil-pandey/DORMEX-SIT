# Claude Agent Engineering Instructions (`CLAUDE.md`)

Refer to `/AGENTS.md`, `/docs/ARCHITECTURE.md`, `/docs/SECURITY_MODEL.md`, and `/docs/REQUIREMENTS_REGISTER.md` as the authoritative engineering constitution for this repository.

## Core Mandates
1. **Governing Principle**: *"The visual editor is never the authority. The database and domain rules are the authority; the editor is simply the interface through which authorized people propose and manage changes."*
2. **Authentication**: Use only server-managed `HttpOnly` sessions (`InstitutionalAuthService` in `src/domain/sessionAuth.ts`) and runtime evaluation credential provisioning (`/api/auth/provision-evaluation-credential`). Never add client-side role switchers or hardcoded credentials.
3. **Persistence**: Route all state mutations through `repository.executeTransaction(...)` in `src/domain/repository.ts` with appropriate capability requirements (`requireAcidTransactions`, `requireAtomicRevisionPublishing`, `requireConcurrentAllocationLocking`).
4. **Revisions & Allocation Protection**: All floor-plan and organizational hierarchy changes must use the transactional revision lifecycle in `src/domain/revisionEngine.ts` and enforce active allocation protection before publishing.
