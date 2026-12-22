## Summary
- Describe the architectural or product change clearly.

## Engineering & Security Checklist
- [ ] Preserves zero hardcoded product/tenant identity and reads branding/terminology dynamically.
- [ ] Preserves strict server-managed `HttpOnly` sessions, `X-CSRF-Token`, and `__PLATFORM__` vs tenant isolation.
- [ ] Preserves `package.json` <-> `package-lock.json` sync (ran `npm run check:ci-config`).
- [ ] Database schema changes use additive, ordered `MONGO_MIGRATIONS` in `src/domain/mongoAdapter.ts` (`npm run check:migrations`).
- [ ] No hardcoded secrets, live MongoDB Atlas URIs, or retired `DATABASE_URL` references (`npm run check:security`).

## Verification Executed Locally
- [ ] `npm run lint` (`tsc --noEmit`)
- [ ] `npm run lint:static` & `npm run format:check`
- [ ] `npm run test:core`
- [ ] `npm run test:e2e`
- [ ] `npm run build` & `npm run smoke:prod`
