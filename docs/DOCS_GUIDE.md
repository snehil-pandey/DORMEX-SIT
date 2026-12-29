# DORMEX Documentation Directory

This directory contains the complete technical, architectural, operational, and visual documentation for **DORMEX**. It is published **independently from the application** to **GitHub Pages** (`/docs/`) using **MkDocs + Material for MkDocs** via `.github/workflows/deploy-docs.yml`.

## Local Preview & Validation

Documentation dependencies live in `requirements-docs.txt` at the repository root — completely separate from `package.json`.

```bash
# Install isolated documentation tooling
python3 -m venv .venv-docs
source .venv-docs/bin/activate
pip install -r requirements-docs.txt

# Validate internal links, screenshots, navigation, Mermaid syntax & secret hygiene
python3 scripts/docs/validate_docs.py

# Live preview locally at http://127.0.0.1:8000/docs/
mkdocs serve

# Strict production static build (outputs to site-pages/docs/)
mkdocs build --strict
```

## Key Documents

| Document | Description |
| :--- | :--- |
| [index.md](index.md) | Documentation portal homepage |
| [UI_SHOWCASE.md](UI_SHOWCASE.md) | All 59 canonical routes, 6 Mermaid workflow diagrams, 84-screenshot SIT gallery |
| [DORMEX_PROJECT_REPORT.md](DORMEX_PROJECT_REPORT.md) | Technical report, status matrix, known limitations, roadmap |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Layered system design & five relationship graphs |
| [AUTHENTICATION.md](AUTHENTICATION.md) | Sessions, CSRF, scrypt hashing, live revocation & 3-tier identity |
| [USER_WORKFLOWS.md](USER_WORKFLOWS.md) | Student lifecycle, floor-plan revisions & hierarchy workflows |
| [DATABASE.md](DATABASE.md) | Cloud Firestore, Realtime Database, security rules & environment isolation |
| [API_REFERENCE.md](API_REFERENCE.md) | API route overview, Vercel serverless handlers & auth conventions |
| [CI_CD_ARCHITECTURE.md](CI_CD_ARCHITECTURE.md) | GitHub Actions DAG & AST Configuration/API Integrity Gate |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Strict separation: GitHub Pages `/docs/` vs. Vercel frontend/API vs. Firebase |
| [TESTING.md](TESTING.md) | Unit, security, integrity gate, smoke & Playwright E2E guides |
| [ENVIRONMENT_CONFIGURATION.md](ENVIRONMENT_CONFIGURATION.md) | Authoritative environment-variable registry |

## Subdirectories

- `screenshots/` — 84 genuine Playwright captures (`public/`, `auth/`, `dashboard/`, `admin/`, `management/`, `workflows/`, `states/`, `mobile/`)
- `architecture/` — 15 ADRs, authorization specs, policy engine docs & route/endpoint catalog
- `deployment/` — Hosting-independent operational runbook
- `reports/` — Forensic and audit reports
- `assets/` — Documentation brand mark and custom Material CSS
