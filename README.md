# MCA — Multi-Carrier Logistics Aggregation & Hub Orchestration Portal

Centralized B2B/B2C multi-carrier logistics aggregation portal operating from **Kota, Rajasthan (India — State Code `08`)**. Built as a modular monolith with Next.js App Router, Express + Zod, Prisma + PostgreSQL, Redis + BullMQ, and an S3-compatible storage adapter (local filesystem in dev).

## Key Capabilities (Milestones 1–4)

- **Dynamic Carrier Engine (`M1`):** 14 seeded Indian/international carriers (`DTDC`, `BLUEDART`, `DELHIVERY`, `FEDEX`, `TRACKON`, `SHADOWFAX`, `XPRESSBEES`, `ECOM_EXPRESS`, `GATI`, `SAFEXPRESS`, `PROFESSIONAL`, `VRL`, `TCI_XPS`, `RIVIGO`) implementing `ICarrierAdapter` with `MOCK_MODE=true` deterministic adapters, AES-256-GCM encrypted credentials/bank accounts, and DB-driven `carrier_configs` + CSV rate cards (`/admin/carriers`).
- **Rate Comparison, Booking & Double-Entry Wallet (`M2`):** Parallel `/api/v1/rates/compare` (`Promise.allSettled()`, 3s timeout) with volumetric weight math, dynamic retail/vendor markup, `18%` GST, pass-through SLAs, `> ₹50,000` e-Way Bill enforcement, ACID `SELECT ... FOR UPDATE` wallet ledger, payment gateway stub, and `4×6` thermal PDF labels (`/portal`).
- **Tracking, Kota Hub SOPs & Reverse Logistics (`M3`):** BullMQ webhook ingestion + DLQ + 2h polling fallback, 15-state canonical tracking timeline, public `/track/:identifier` with PII redaction, Kota Hub inward scanning + weight discrepancy holds (`/hub`, `/admin/discrepancies`), A4 handover manifest PDFs, NDR `REATTEMPT`/`RTO`, and reverse pickups.
- **Reconciliation, GST Invoicing, Claims, Analytics & Bulk CSV (`M4`):**
  - Automated A4 GST Tax Invoice PDFs (`SAC 996812`, `08` CGST+SGST vs. inter-state IGST, `gst_invoice_seq`).
  - Carrier COD settlement import, settled-deficit dues reconciliation, `BANK_NEFT` / `WALLET_CREDIT` payout batches, and sanitized NEFT CSV export (`/admin/remittances`).
  - Lost/Damaged insurance claims capped by `carrier_configs.liabilityCapInr` and `claimWindowDays` (`/admin/claims`).
  - Admin Analytics Dashboard (`Today` / `7D` / `30D` KPIs, 14-carrier performance matrix, real-time exception queue, inline KYC approval, and formula-safe CSV exports at `/admin/analytics`).
  - BullMQ-backed Bulk CSV booking (`POST /api/v1/shipments/bulk`) with row-level isolation.

## Local Setup

1. **Start infrastructure (PostgreSQL 16 on `5433`, Redis 7 on `6380`):**
   ```bash
   docker compose up -d
   ```

2. **Configure environment:**
   ```bash
   cp .env.example .env
   ```
   Set secure secrets for `JWT_SECRET`, `JWT_REFRESH_SECRET`, and `ENCRYPTION_KEY` (64-char hex).

3. **Install dependencies, migrate database, and seed carriers/users:**
   ```bash
   npm install
   npm run db:migrate
   npm run db:seed
   ```

4. **Start API (`:4000`) and Web (`:3000`) concurrently:**
   ```bash
   npm run dev
   ```

## Seeded Demo Credentials

| Role | Email | Password | Primary Route |
| :--- | :--- | :--- | :--- |
| **Super Admin** | `admin@mca-kota.in` | `Admin@123` | `/admin/carriers`, `/admin/analytics` |
| **Hub Operator** | `staff@mca-kota.in` | `Staff@123` | `/hub` |
| **Approved Vendor** | `vendor@mca-kota.in` | `Vendor@123` | `/portal` |
| **Retail Customer** | `customer@mca-kota.in` | `Customer@123` | `/portal` |

## Verification Commands

```bash
npm run typecheck
npm run lint
npm test
npm run build -w apps/web
```
