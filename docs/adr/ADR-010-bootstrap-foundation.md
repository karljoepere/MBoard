# ADR-010: Milestone 1 bootstrap foundation

Status: Accepted for implementation review  
Date: 2026-11-26  
Scope: Milestone 1 only

## Context

MBoard needs a reproducible local-first foundation before authentication, persistence, live BMW
integration, or owner data can be introduced. The approved stack and UI specifications require a
strict TypeScript pnpm workspace, a Next.js App Router shell, shared package boundaries, responsive
navigation, fictional demo data, and automated checks.

## Decision

- Pin Node to the installed 24.x LTS line and pnpm to 12.23.0. Pin every direct dependency and
  commit `pnpm-lock.yaml`.
- Use Next.js 16.4.6, React 19.3.1, Tailwind CSS 4.3.5, ESLint 9.39.5, TypeScript 6.0.3, Vitest
  5.1.2, and Playwright 1.65.1. Registry-latest ESLint 10 and TypeScript 7 were rejected at
  bootstrap because the current Next lint chain does not accept those major versions. Lucide is
  pinned to 1.80.0 so pnpm's default one-day package-age policy remains enabled without an
  exception.
- Keep the approved modular-monolith boundaries visible from day one: `apps/web`, a disabled
  `apps/worker`, pure contracts in `packages/domain`, provider implementations in
  `packages/integrations`, and a deliberately empty `packages/db` boundary.
- Render the Overview through a server-only service that calls an `OverviewProvider`. The only
  implementation in Milestone 1 is deterministic and explicitly marked `fictional-demo`.
- Use Tailwind theme variables and local shadcn-style primitives, with Radix Dialog for accessible
  mobile sheets. Do not add a component generator as a runtime dependency.
- Provide all eleven approved routes. Only Overview has fictional fixture content; later routes
  state their milestone and expose no working-looking mutation controls.
- Use a draft independent MBoard stripe mark made from CSS shapes. It is not an official BMW logo
  or approved final production asset.
- Run formatting, lint, strict type-checking, Vitest, production build, and Playwright desktop/mobile
  smoke tests in CI. Tests use local synthetic data and make no external API requests.

## Consequences

- Milestone 2 can add auth, PostgreSQL, Drizzle, Zod boundaries, and tenant-scoped repositories
  without coupling those concerns to the UI.
- The worker and database packages are intentionally non-functional in this milestone.
- Recharts, Better Auth, Drizzle, and other later-milestone dependencies are not installed until
  their approved functionality is implemented and their current compatibility can be verified.
- The final logo, official vehicle imagery, and trademark/asset rights remain user-review items.
