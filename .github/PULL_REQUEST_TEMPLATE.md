## Summary
- Describe the change clearly and note whether this PR targets `staging` (integration/QA) or `main` (production release).

## Engineering & Security Checklist
- [ ] Preserves zero hardcoded product/tenant identity and reads branding/terminology dynamically.
- [ ] Preserves strict server-managed `HttpOnly` sessions, `X-CSRF-Token`, and `__PLATFORM__` vs tenant isolation.
- [ ] Preserves `package.json` <-> `package-lock.json` sync (ran `npm run check:ci-config`).
- [ ] Database schema changes use additive, ordered `MONGO_MIGRATIONS` in `src/domain/mongoAdapter.ts` (`npm run check:migrations`).
- [ ] No hardcoded secrets, live MongoDB Atlas URIs, or retired `DATABASE_URL` references (`npm run check:security`).

## Verification Executed Locally
- [ ] `npm run lint` (`tsc --noEmit`)
- [ ] `npm run lint:static` & `npm run format:check`
- [ ] `npm run check:integrity` & `npm run test:integrity`
- [ ] `npm run test:core`
- [ ] `npm run test:e2e`
- [ ] `npm run build` & `npm run smoke:prod`

## Manual Staging QA Sign-Off *(Required for `staging` -> `main` Production Promotion PRs)*
- [ ] **Vercel Preview frontend** loads cleanly from the `staging` deployment.
- [ ] **Staging `/api/*` routes** are reachable via same-origin relative paths (no split-origin override).
- [ ] **Authentication & sessions** work cleanly on staging (sign-in, CSRF mutations, logout, role isolation).
- [ ] **Core user & admin workflows** verified manually on staging.
- [ ] **Staging Firebase Auth / Firestore / RTDB reads & writes** succeed against the non-production Firebase project only.
- [ ] **Browser DevTools console** has zero critical/React runtime errors.
- [ ] **Vercel Function logs** show zero blocking errors and `/api/health` returns HTTP 200.
- [ ] **E2E & CI Gate** checks passed cleanly before approving promotion to `main`.
