# MCA (Multi-Carrier Aggregator) — Project Agent Instructions

## 1. Source of Truth & Domain Identity
- Treat `@SRS.md` as the authoritative specification for all features, roles, APIs, database tables, and milestones.
- This is a **B2B/B2C multi-carrier logistics aggregation portal** operating from a local hub in **Kota, Rajasthan, India**—NOT a fleet-owning courier company. Never build long-haul fleet, driver GPS, or WMS warehouse inventory features.
- Default strictly to Indian conventions: INR (`₹`), metric units (`kg`, `cm`), 6-digit Indian pincodes, Indian GST (`18%` default, SAC `996812`, CGST/SGST for Rajasthan state code `08` vs. IGST for inter-state, mandatory 12-digit e-Way Bill above `₹50,000`).

## 2. Recommended Tech Stack
- **Frontend:** Next.js (App Router, TypeScript), Tailwind CSS, Shadcn/UI (`apps/web` or `/web`).
- **Backend:** TypeScript (NestJS or Express + Zod validation), Prisma ORM, PostgreSQL (`apps/api` or `/api`).
- **Async/Cache:** Redis + BullMQ for webhooks, tracking poll jobs, and bulk CSV imports.
- **Storage:** S3-compatible storage with a local filesystem adapter in development for PDF labels, manifests, and GST invoices.

## 3. Hard Architectural Invariants (Never Violate)
1. **Zero Hardcoding of Carrier Rules:** Never hardcode carrier markups, volumetric divisors, weight slabs, COD fees, payout cycles, RTO percentages, or liability caps in application code. Always read them dynamically from `carrier_configs` in PostgreSQL.
2. **Pass-Through SLAs Only:** Always surface carrier-provided EDDs/timelines directly. Never fabricate independent platform delivery promises.
3. **Adapter Pattern + Mock Mode:** Every carrier integration must implement `ICarrierAdapter` (`src/carriers/adapters/<carrier-code>.adapter.ts`) and support `MOCK_MODE=true` with deterministic rates, AWBs, and sample webhooks so all 14 seeded carriers work end-to-end without live API keys.
4. **Canonical Status Normalization:** Map all carrier-specific statuses strictly into the 15 canonical statuses defined in `@SRS.md` Section 3.5.
5. **Financial Safety & Idempotency:**
   - All wallet balance mutations must run inside a PostgreSQL ACID transaction (`SELECT ... FOR UPDATE`) and append an immutable row to `wallet_ledger`.
   - Never mutate or delete rows in `wallet_ledger` or `audit_logs`.
   - `POST /api/v1/shipments` and wallet debit endpoints must require and enforce an `Idempotency-Key` header.
6. **Non-Blocking Rate & Webhook Flows:**
   - `/api/v1/rates/compare` must query carriers in parallel via `Promise.allSettled()` with a hard `3000ms` per-carrier timeout.
   - Webhook endpoints must verify signatures, push raw payloads to BullMQ, and return `200 OK` immediately. Enforce idempotency on `tracking_events` via `(shipment_id, raw_carrier_status, event_timestamp)`.
7. **Security:** Encrypt carrier API credentials and vendor bank accounts at rest using `AES-256-GCM`. Enforce RBAC middleware on every non-public route.

## 4. UI & Frontend Standards
- Use Shadcn/UI primitives and semantic Tailwind theme tokens; avoid arbitrary inline styles and dynamic class string interpolation.
- Every API-backed view (rate comparison, tracking timeline, NDR queue, hub scanner, carrier analytics) must implement explicit loading, empty, and error states.
- Optimize `/track` and customer booking for mobile viewports; optimize `/hub` (rapid barcode scanning) and `/admin` (carrier config & analytics tables) for desktop speed.
- Show a clear warning banner on any carrier still marked `is_preset_default = true` reminding the Admin to replace industry presets with signed contract terms.

## 5. Workflow & Global Skill Coordination
- **Plan First:** Before writing code for any milestone from `@SRS.md` Section 9, use `spec-driven-development` / `planning-and-task-breakdown` to propose thin vertical slices and pause for review.
- **Keep It Lean (Ponytail):** Build the smallest complete solution without unnecessary abstractions or over-engineering—never sacrifice input validation, ACID wallet safety, idempotency, RBAC, or tests to save lines of code.
- **Test-Driven Core Math:** Write unit and integration tests before or alongside code for:
  - Volumetric & chargeable weight math + dynamic markup/GST pricing.
  - Concurrent wallet debits and idempotency key replay protection.
  - Canonical status mapping and webhook idempotency.
- **Definition of Done:** Before marking any slice complete, run type-checking, linting, and tests, and summarize changed files plus verification output.