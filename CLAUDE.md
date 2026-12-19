# Store Operations Control Room

An AI operator for a simulated 20-store retailer. Claude proposes fixes through
typed tools; code enforces every rule; a human approves every action.

## Architecture
- `apps/web`: Next.js frontend. Shows live feeds, sends approvals. No business rules.
- `apps/api`: Fastify API. Holds EVERY rule: approvals, roles, stock version checks,
  idempotency keys, outbox, audit log.
- `apps/worker`: the agent loop. The ONLY package that calls the Claude API.
  It reads data and writes proposals. It never changes stores, stock or orders directly.
- `packages/shared`: types and helpers shared by all apps.
- Postgres 18 (Docker locally) is the single source of truth, including the job queue.

## Hard rules
- Never read, print or commit `.env`. New settings go in `.env.example` without values.
- TypeScript strict. No `any`, no `@ts-ignore`, no non-null `!` without a comment saying why.
- Every action that changes data must be idempotent and checked against the current
  stock/order version inside a transaction.
- The agent loop is written by hand on `@anthropic-ai/sdk`. No agent frameworks.
- Commits follow Conventional Commits (`feat:`, `fix:`, `chore:`, `test:`, `docs:`).

## Commands
- `docker compose up -d`: start Postgres
- `docker compose down -v`: wipe the database

