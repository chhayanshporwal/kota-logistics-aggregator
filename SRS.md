# Software Requirements Specification (SRS)
## Multi-Carrier Logistics Aggregation & Hub Orchestration Platform (MVP)

- **Version:** 1.0 (MVP Build Specification)
- **Primary Hub Location:** Kota, Rajasthan, India
- **Currency & Units:** INR (₹), Metric System (kg, cm), 6-digit Indian Pincodes
- **Intended Audience:** AI Software Engineering Agents, Full-Stack Developers, Solution Architects, QA Engineers

---

## 1. System Overview & Scope

### 1.1 Product Vision
The platform is a centralized **multi-carrier logistics aggregation portal** operating from a local hub in Kota, Rajasthan. It is **not** an asset-heavy courier company and does not own or manage a long-haul physical fleet. Instead, it aggregates existing third-party logistics (3PL) partners through a unified web portal, enabling walk-in retail customers, D2C brands, and marketplace vendors (e.g., Flipkart/Amazon sellers) to compare rates, view carrier SLAs, book shipments, print labels, track parcels, and manage returns from a single interface.

### 1.2 In-Scope (MVP)
- **Customer & Vendor Self-Service Portal:** Real-time rate comparison, pass-through carrier SLA display, shipment booking (doorstep pickup or Kota hub drop-off), online payment/wallet deduction, thermal label generation, unified tracking, and return initiation.
- **Kota Hub Operations Module:** Barcode-based inward/outward parcel scanning, actual weight/dimension auditing, carrier consolidation, handover manifest generation, and RTO inward logging.
- **Carrier Adapter Layer:** Pluggable integration architecture supporting 14 primary Indian and international carriers via APIs, with fallback CSV rate-card support where live APIs are unavailable.
- **Unified Tracking & Webhook Engine:** Normalization of disparate carrier status codes into a single canonical tracking lifecycle via webhooks and scheduled polling fallback.
- **Reverse Logistics & NDR Module:** Management of failed deliveries (Non-Delivery Reports), Return to Origin (RTO), and vendor/customer-initiated reverse pickups.
- **Dynamic Admin Configuration Engine:** Zero-hardcoding control panel allowing the Super Admin to update fee structures, markups, volumetric divisors, payout cycles, reconciliation rules, and chargeback policies per carrier—seeded with Indian logistics industry default presets.
- **Admin Analytics Dashboard:** Real-time visibility into carrier-wise order volumes, delivery success rates, RTO percentages, failed/stuck shipments, revenue, and net margin.

### 1.3 Out-of-Scope (MVP)
- Managing proprietary long-haul transport fleets, driver payroll, or GPS line-haul routing.
- Full Warehouse Management System (WMS) inventory storage or pick-and-pack fulfillment (the Kota hub operates strictly as a transit drop-off, consolidation, and carrier handover node).
- Automated international customs brokerage beyond standard FedEx/international carrier API booking fields.

---

## 2. User Roles & Permissions (RBAC)

| Role | Description | Key Capabilities |
| :--- | :--- | :--- |
| **Guest / Walk-in User** | Unauthenticated visitor checking rates or tracking a parcel | Rate calculator, pincode serviceability check, public Order ID / AWB tracking page. |
| **Retail Customer** | Individual sending occasional personal or business parcels | Register/login, book prepaid shipments, choose doorstep pickup or hub drop-off, pay per order, download labels and GST invoices, track orders. |
| **Merchant / Vendor** | E-commerce seller or local business shipping recurring volume | KYC onboarding (GSTIN/PAN/Bank), prepaid wallet management, bulk order upload (CSV), COD shipments, reverse return initiation, NDR action panel, remittance ledger. |
| **Hub Operator (Staff)** | Physical staff at the Kota hub | Inward parcel scan, actual weight/dimension audit, bag/manifest creation, carrier handover scan, RTO inward scan. |
| **Super Admin** | Platform owner / franchise aggregator | Full system access, dynamic carrier configuration (margins, SLAs, payouts, chargebacks), rate-card CSV uploads, vendor KYC approval, weight-dispute settlement, global analytics, immutable audit logs. |

---

## 3. Functional Requirements

### 3.1 Authentication, KYC & Vendor Onboarding (`FR-AUTH`)
- **`FR-AUTH-01` Registration & Login:** Email/mobile OTP and password authentication with JWT access/refresh tokens and role-based route protection.
- **`FR-AUTH-02` Vendor KYC Workflow:** Merchants requesting COD shipments or wallet credit must submit Business Name, PAN, GSTIN (optional for unregistered micro-sellers), Bank Account details (Account No., IFSC, cancelled cheque upload), and Pickup Address.
- **`FR-AUTH-03` Approval State Machine:** Vendor accounts transition through `UNVERIFIED -> KYC_SUBMITTED -> APPROVED | REJECTED` (with rejection reason). Retail customers can book prepaid shipments immediately after phone/email verification without full business KYC.

### 3.2 Real-Time Rate Comparison & Smart Routing Engine (`FR-RATE`)
- **`FR-RATE-01` Input Parameters:** Origin Pincode (default Kota hub pincode optional), Destination Pincode, Dead Weight (kg), Dimensions (`L x W x H` in cm), Payment Mode (`PREPAID` / `COD`), Declared Invoice Value (₹), and Shipment Type (`DOCUMENT` / `PARCEL` / `B2B_FREIGHT`).
- **`FR-RATE-02` Chargeable Weight Calculation:**
  - `Volumetric Weight (kg) = (L * W * H) / carrier_config.volumetric_divisor`
  - `Chargeable Weight (kg) = max(Dead Weight, Volumetric Weight)`
  - Round up to the carrier's configured weight slab increment (`carrier_config.weight_slab_kg`), enforcing `carrier_config.min_weight_kg`.
- **`FR-RATE-03` Live Rate & Serviceability Aggregation:** Query all active, serviceable carrier adapters concurrently using `Promise.allSettled()` with a hard `3000ms` per-carrier timeout so slow APIs never block the response. Fall back to local database `rate_cards` for carriers operating in `RATE_CARD` or `HYBRID` mode.
- **`FR-RATE-04` Pass-Through SLA Display:** Display each carrier's Estimated Delivery Date (EDD) and service tier (e.g., *Air Express*, *Surface*, *Heavy Cargo*) directly from the carrier API or rate-card TAT matrix without fabricating independent platform delivery guarantees.
- **`FR-RATE-05` Dynamic Pricing Formula:**
  - `Final Price = (Base Freight + Fuel Surcharge + COD Fee + Hub Handling Fee + Platform Markup) * (1 + GST Rate)`
  - Platform markup supports both `FLAT` (₹) and `PCT` (%), configurable separately for `RETAIL` vs. `VENDOR` tiers in `carrier_configs`.
  - Default GST Rate: `18%` (configurable globally in Admin Settings).
- **`FR-RATE-06` Smart Tagging & Sorting:** Automatically tag returned options with `Cheapest`, `Fastest`, and `Recommended` (weighted score combining price, pass-through EDD, and historical carrier delivery success rate).

### 3.3 Order Booking, Pickup/Drop-Off & Documentation (`FR-BOOK`)
- **`FR-BOOK-01` Fulfillment Mode Selection:** Checkout supports:
  - **Doorstep Pickup:** Schedules carrier or local first-mile pickup at the sender's address.
  - **Hub Drop-Off:** User drops the parcel at the Kota Hub; system generates a drop-off QR/barcode receipt.
- **`FR-BOOK-02` Payment Processing:**
  - Retail users pay per order via an Indian Payment Gateway adapter (UPI/Cards/NetBanking — Razorpay/Cashfree stub in MVP).
  - Vendors pay via Prepaid Wallet deduction (block booking if `balance_inr + credit_limit_inr < customer_price_inr`).
- **`FR-BOOK-03` AWB & Label Generation:** On payment confirmation, call the selected adapter's `createShipment()`, persist the returned AWB number, and generate a printable **4x6 inch thermal shipping label (PDF)** containing AWB barcode, sender/receiver addresses, COD collectable amount (if COD), weight, and carrier routing code.
- **`FR-BOOK-04` e-Way Bill Compliance Prompt:** When `declared_value > 50000` (configurable INR threshold per Indian GST rules), require a valid 12-digit **e-Way Bill Number** before generating the label.
- **`FR-BOOK-05` Cancellation Rules:** Users may cancel a shipment and receive an automatic wallet refund only while `canonical_status` is `BOOKED` or `LABEL_GENERATED` (prior to `RECEIVED_AT_HUB` or `HANDED_OVER_TO_CARRIER`).

### 3.4 Kota Hub Operations & Scanning SOPs (`FR-HUB`)
- **`FR-HUB-01` Inward Scan:** Hub Operator scans AWB/Order barcode upon drop-off or local pickup arrival. Status transitions to `RECEIVED_AT_HUB`.
- **`FR-HUB-02` Weight & Dimension Audit:** Operator records actual hub-measured weight and dimensions. If actual chargeable weight exceeds declared weight beyond the configured tolerance, flag a **Weight Discrepancy**, compute differential freight + GST, place a wallet hold (`hold_amount_inr`), and notify the user/admin.
- **`FR-HUB-03` Carrier Consolidation & Manifesting:** Group `RECEIVED_AT_HUB` parcels by `carrier_id`, generate a **Carrier Handover Manifest (PDF)** listing total piece count and AWBs, and scan parcels out (`HANDED_OVER_TO_CARRIER`) upon carrier pickup.

### 3.5 Unified Tracking & Webhook Normalizer (`FR-TRK`)
- **`FR-TRK-01` Canonical Status Enum:** Every carrier adapter must map proprietary carrier status codes strictly into these 15 canonical states:
  1. `BOOKED`
  2. `LABEL_GENERATED`
  3. `PICKUP_SCHEDULED`
  4. `RECEIVED_AT_HUB`
  5. `HANDED_OVER_TO_CARRIER`
  6. `IN_TRANSIT`
  7. `OUT_FOR_DELIVERY`
  8. `DELIVERED`
  9. `NDR_OPEN`
  10. `RTO_INITIATED`
  11. `RTO_IN_TRANSIT`
  12. `RTO_RECEIVED_AT_HUB`
  13. `RTO_DELIVERED_TO_VENDOR`
  14. `CANCELLED`
  15. `LOST_OR_DAMAGED`
- **`FR-TRK-02` Dual Sync Mechanism:**
  - **Push (Primary):** Public webhook endpoint (`POST /api/v1/webhooks/carrier/:carrierCode`) verifies carrier signature, enqueues raw payload into Redis/BullMQ, and returns `200 OK` immediately. Worker normalizes and inserts events idempotently.
  - **Pull (Fallback):** Scheduled worker polls `trackShipment()` every 2–4 hours for active shipments whose carrier lacks webhooks or has had no scan update for >12 hours.
- **`FR-TRK-03` White-Label Tracking Portal:** Public page (`/track/:identifier`) accepting Order Number or AWB, showing the full milestone timeline, current city/hub, carrier name, and pass-through EDD so customers never leave the platform.

### 3.6 Returns, Reverse Logistics & NDR Management (`FR-RET`)
- **`FR-RET-01` Non-Delivery Report (NDR) Workflow:** When a carrier emits `NDR_OPEN` (e.g., *Customer Unavailable*, *Incomplete Address*, *Refused*), create an `ndr_cases` record and alert the Vendor/Admin. Users can trigger `REATTEMPT` (with updated phone/address notes) or `RTO`, forwarded to the carrier adapter.
- **`FR-RET-02` Forward-Failure RTO Handling:** Track returning parcels to `RTO_RECEIVED_AT_HUB`, debit RTO freight per `carrier_configs.rto_charge_pct`, and record handover back to the vendor (`RTO_DELIVERED_TO_VENDOR`).
- **`FR-RET-03` Vendor-Initiated Reverse Pickups:**
  - **Aggregator-Generated Reverse Shipment:** Vendor initiates a return linked to `parent_shipment_id`; system calls `createReversePickup()`, generates a reverse AWB, routes back to Kota Hub/Vendor, and bills reverse shipping fees.
  - **External Vendor-Label Hub Consolidation:** Hub Staff can scan and log marketplace-generated return parcels at the Kota hub to track physical carrier handover and bill the configured `hub_handling_fee`.

### 3.7 Dynamic Admin Configuration Engine (`FR-CFG`)
All carrier commercial and operational rules must be stored as editable database records in `carrier_configs` (with audit history) rather than hardcoded:
- **Carrier Activation & Vault:** Active / Maintenance / Disabled toggle; integration mode (`API`, `RATE_CARD`, `HYBRID`); encrypted API credentials.
- **Pricing & Margin Controls:** `markup_type` (`FLAT` / `PCT`), `retail_markup`, `vendor_markup`, `hub_handling_fee`.
- **Weight & Volumetric Rules:** `volumetric_divisor`, `min_weight_kg`, `weight_slab_kg`.
- **COD & Payout Cycles:** `cod_fee_pct`, `cod_fee_min`, `carrier_remit_days` (carrier-to-admin), `vendor_payout_days` (admin-to-vendor), minimum payout threshold.
- **RTO & Chargeback Rules:** `rto_charge_pct`, `liability_cap_inr`, `claim_window_days`, `dispute_window_hrs`.

### 3.8 Billing, Wallet & Reconciliation (`FR-FIN`)
- **`FR-FIN-01` Double-Entry Wallet Ledger:** Every credit (recharge, refund, COD payout) and debit (booking, weight diff, RTO fee) must execute inside an ACID database transaction (`SELECT FOR UPDATE`) and write an immutable row to `wallet_ledger` with `balance_after_inr`.
- **`FR-FIN-02` COD Remittance Reconciliation:** Match delivered COD orders against carrier settlement imports, compute `net_payable_inr = total_cod_inr - pending_dues_inr`, and generate vendor payout batches (NEFT/IMPS CSV export or payout API stub).
- **`FR-FIN-03` GST Tax Invoicing:** Generate GST-compliant Tax Invoices (PDF) using SAC `996812` (Courier Services), applying CGST (9%) + SGST (9%) for intra-state Rajasthan (`08`) transactions and IGST (18%) for inter-state transactions.

### 3.9 Admin Analytics & Control Dashboard (`FR-ANL`)
- **KPI Summary Cards:** Total Shipments (Today/7D/30D), Active In-Transit, Delivered %, RTO %, Open NDRs, Gross Revenue, Net Margin.
- **Carrier Performance Matrix:** Comparative table and charts across all 14 carriers showing Order Volume, Avg. Delivery Time vs. Carrier SLA, Delivery Success %, RTO %, and Failed/Lost Count.
- **Exception Queue:** Unified triage view for stuck shipments (no scan >48h), open weight disputes, pending vendor KYCs, and overdue COD remittances.
- **Exports:** One-click CSV export for shipment ledgers, carrier reconciliation, and GST reports.

---

## 4. Carrier Integration Matrix & Default Industry Presets

Seed the database with the following **14 verified carriers**. Base tariffs are fetched via live API or Admin-uploaded Rate Card CSVs; the operational parameters below serve as **editable MVP default presets** reflecting standard Indian logistics baselines.

| # | Carrier Code | Carrier Name | Segment | Default Mode | Vol. Divisor | Min Weight / Slab | COD Remit Preset | RTO Charge Preset | Uninsured Liability Cap Preset |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `DTDC` | DTDC | PARCEL | API | `5000` | 0.5 kg / 0.5 kg | `T+7` | `100%` | ₹1,500 |
| 2 | `BLUEDART` | Blue Dart | PARCEL | API | `5000` | 0.5 kg / 0.5 kg | `T+4` | `100%` | ₹3,000 |
| 3 | `DELHIVERY` | Delhivery | PARCEL | API | `5000` | 0.5 kg / 0.5 kg | `T+3` | `90%` | ₹3,000 |
| 4 | `FEDEX` | FedEx | INTL | API | `5000` | 0.5 kg / 0.5 kg | `T+7` | `100%` | ₹5,000 |
| 5 | `TRACKON` | Trackon | PARCEL | HYBRID | `5000` | 0.5 kg / 0.5 kg | `T+7` | `100%` | ₹1,000 |
| 6 | `SHADOWFAX` | Shadowfax | PARCEL | API | `5000` | 0.5 kg / 0.5 kg | `T+3` | `100%` | ₹2,000 |
| 7 | `XPRESSBEES` | Xpressbees | PARCEL | API | `5000` | 0.5 kg / 0.5 kg | `T+4` | `100%` | ₹3,000 |
| 8 | `ECOM_EXPRESS` | Ecom Express | PARCEL | API | `5000` | 0.5 kg / 0.5 kg | `T+4` | `100%` | ₹3,000 |
| 9 | `GATI` | Gati (Allcargo) | B2B | HYBRID | `4500` | 5.0 kg / 1.0 kg | `T+7` | `100%` | ₹2,000 |
| 10 | `SAFEXPRESS` | Safexpress | B2B | HYBRID | `4500` | 10.0 kg / 1.0 kg | `T+10` | `100%` | ₹2,500 |
| 11 | `PROFESSIONAL` | Professional Couriers | PARCEL | HYBRID | `5000` | 0.25 kg / 0.25 kg | `T+7` | `100%` | ₹1,000 |
| 12 | `VRL` | VRL Logistics | B2B | HYBRID | `4500` | 10.0 kg / 5.0 kg | `T+10` | `100%` | ₹2,000 |
| 13 | `TCI_XPS` | TCI XPS | B2B | HYBRID | `4500` | 5.0 kg / 1.0 kg | `T+7` | `100%` | ₹2,000 |
| 14 | `RIVIGO` | Rivigo (Mahindra) | B2B | API | `4500` | 10.0 kg / 1.0 kg | `T+7` | `100%` | ₹3,000 |

- **Extensibility:** Adding a 15th+ carrier (e.g., India Post, Ekart, DHL) must only require registering a new `ICarrierAdapter` plugin and inserting a database row—no changes to core booking, pricing, or tracking code.
- **Admin UI Banner:** Newly seeded carrier configs must display: *"Default industry presets loaded — update to match your signed carrier contract."*

---

## 5. System Architecture & Tech Stack

Implement as a **Modular Monolith** using the **Adapter/Strategy Pattern** for carriers:
- **Frontend:** Next.js (App Router, React, TypeScript), Tailwind CSS, Shadcn/UI — separated into route groups: `/portal` (customer/vendor), `/hub` (Kota hub staff), `/admin` (Super Admin), and `/track` (public tracking).
- **Backend:** TypeScript (NestJS or Express with strict Zod/class-validator DTOs).
- **Database:** PostgreSQL + Prisma ORM.
- **Cache & Async Queues:** Redis + BullMQ (webhook ingestion, polling fallback jobs, bulk CSV booking, PDF generation).
- **Storage:** S3-compatible object storage (AWS S3 / Cloudflare R2, with local disk fallback in dev) for labels, manifests, KYC docs, and GST invoices.

### 5.1 Carrier Adapter Interface (`ICarrierAdapter`)
```typescript
export interface ICarrierAdapter {
  readonly carrierCode: string;
  checkServiceability(originPin: string, destPin: string, mode: 'PREPAID' | 'COD'): Promise<ServiceabilityResult>;
  getRates(req: RateRequest): Promise<CarrierQuote[]>;
  createShipment(payload: BookingPayload): Promise<ShipmentCreationResult>;
  cancelShipment(awb: string): Promise<CancellationResult>;
  schedulePickup(manifestId: string, awbs: string[]): Promise<PickupResult>;
  trackShipment(awb: string): Promise<CanonicalTrackingEvent[]>;
  createReversePickup(payload: ReturnPayload): Promise<ShipmentCreationResult>;
  parseWebhook(headers: Record<string, string>, rawBody: unknown): Promise<CanonicalTrackingEvent>;
}
```
- **Sandbox/Mock Mode:** Every adapter must support `MOCK_MODE=true` returning deterministic quotes, generated mock AWBs, sample labels, and triggerable mock webhooks so the entire MVP works end-to-end without live carrier API credentials.

---

## 6. Core Database Schema

| Table | Key Columns | Constraints & Notes |
| :--- | :--- | :--- |
| `users` | `id (UUID PK)`, `role`, `name`, `email (UNIQUE)`, `phone (UNIQUE)`, `password_hash`, `kyc_status`, `is_active`, `created_at` | 1:1 with `vendor_profiles` and `wallets` |
| `vendor_profiles` | `id`, `user_id (FK)`, `business_name`, `gstin`, `pan`, `bank_account_enc`, `ifsc`, `pickup_address_json`, `kyc_docs_json`, `verified_by (FK)` | Sensitive bank fields encrypted at rest |
| `carriers` | `id`, `code (UNIQUE)`, `name`, `segment`, `integration_mode`, `is_active`, `is_preset_default`, `credentials_enc (TEXT)` | 1:1 with `carrier_configs`, 1:N with `rate_cards` |
| `carrier_configs` | `id`, `carrier_id (FK)`, `volumetric_divisor`, `min_weight_kg`, `weight_slab_kg`, `markup_type`, `retail_markup`, `vendor_markup`, `hub_handling_fee`, `cod_fee_pct`, `cod_fee_min`, `carrier_remit_days`, `vendor_payout_days`, `rto_charge_pct`, `liability_cap_inr`, `claim_window_days`, `dispute_window_hrs`, `updated_by`, `updated_at` | Every mutation logged in `audit_logs` |
| `rate_cards` | `id`, `carrier_id (FK)`, `zone (LOCAL/ZONAL/METRO/ROI/SPECIAL)`, `service_type (AIR/SURFACE)`, `base_weight_kg`, `base_rate_inr`, `addl_slab_rate_inr`, `fuel_surcharge_pct`, `edd_min_days`, `edd_max_days` | Used for `RATE_CARD` / `HYBRID` fallback |
| `shipments` | `id (UUID PK)`, `order_number (UNIQUE)`, `user_id (FK)`, `carrier_id (FK)`, `awb_number (INDEXED)`, `direction (FORWARD/REVERSE)`, `fulfillment_mode (PICKUP/HUB_DROP)`, `payment_mode (PREPAID/COD)`, `cod_amount`, `declared_value`, `eway_bill_no`, `origin_json`, `dest_json`, `declared_weight_kg`, `dimensions_json`, `chargeable_weight_kg`, `actual_hub_weight_kg`, `carrier_cost_inr`, `customer_price_inr`, `gst_inr`, `pass_through_edd`, `canonical_status`, `label_url`, `parent_shipment_id (FK nullable)`, `created_at` | Self-FK `parent_shipment_id` links reverse returns to original shipments |
| `tracking_events` | `id`, `shipment_id (FK)`, `canonical_status`, `raw_carrier_status`, `location`, `remarks`, `event_timestamp`, `source (WEBHOOK/POLL/HUB_SCAN)`, `raw_payload (JSONB)` | Unique index on `(shipment_id, raw_carrier_status, event_timestamp)` |
| `ndr_cases` | `id`, `shipment_id (FK)`, `reason_code`, `attempt_count`, `action_taken (PENDING/REATTEMPT/RTO)`, `updated_instructions`, `resolved_at` | Links to `shipments` |
| `hub_manifests` | `id`, `manifest_code (UNIQUE)`, `carrier_id (FK)`, `hub_operator_id (FK)`, `parcel_count`, `manifest_pdf_url`, `handed_over_at` | M:N with `shipments` via `manifest_shipments` |
| `wallets` | `id`, `user_id (FK UNIQUE)`, `balance_inr`, `hold_amount_inr`, `credit_limit_inr`, `updated_at` | Updated only via `SELECT FOR UPDATE` |
| `wallet_ledger` | `id`, `wallet_id (FK)`, `txn_type (CREDIT/DEBIT)`, `category`, `amount_inr`, `balance_after_inr`, `idempotency_key (UNIQUE)`, `reference_id`, `created_at` | Append-only immutable financial ledger |
| `cod_remittances` | `id`, `vendor_id (FK)`, `batch_code`, `total_cod_inr`, `deductions_inr`, `net_payable_inr`, `status`, `utr_number`, `paid_at` | Links settled COD orders |
| `audit_logs` | `id`, `actor_id`, `entity_type`, `entity_id`, `action`, `old_value_json`, `new_value_json`, `ip_address`, `created_at` | Immutable admin & compliance trail |

---

## 7. Core REST API Specification

### 7.1 Public, Retail & Vendor APIs
- `POST /api/v1/rates/compare` — Compare serviceable carriers, dynamic prices, pass-through EDDs, and smart tags.
- `POST /api/v1/shipments` — Book shipment (`Idempotency-Key` required), deduct wallet/confirm payment, generate AWB + label.
- `POST /api/v1/shipments/bulk` — Upload merchant CSV for queued batch booking.
- `POST /api/v1/shipments/:id/cancel` — Cancel eligible pre-pickup shipment and trigger automatic refund.
- `GET /api/v1/track/:identifier` — Public unified tracking timeline by Order Number or AWB.
- `POST /api/v1/shipments/:id/return` — Initiate reverse pickup or hub return consolidation.
- `POST /api/v1/ndr/:id/action` — Submit `REATTEMPT` or `RTO` action for an open NDR case.

### 7.2 Kota Hub Operations APIs
- `POST /api/v1/hub/scan/inward` — Scan parcel into hub with actual weight/dimensions and trigger discrepancy check.
- `POST /api/v1/hub/manifests` — Bundle scanned AWBs by carrier into a handover manifest PDF and mark `HANDED_OVER_TO_CARRIER`.
- `POST /api/v1/hub/scan/rto-inward` — Scan returning RTO/reverse parcels into the Kota hub.

### 7.3 Admin & Webhook APIs
- `GET /api/v1/admin/carriers` & `PATCH /api/v1/admin/carriers/:id/config` — View and dynamically modify carrier operational/financial configs.
- `POST /api/v1/admin/carriers/:id/rate-card` — Upload or replace fallback CSV rate cards.
- `GET /api/v1/admin/analytics/overview` — Carrier-wise KPIs (volumes, delivery %, RTO %, NDRs, revenue, margin).
- `POST /api/v1/webhooks/carrier/:carrierCode` — Verify signature, enqueue raw event into Redis/BullMQ, respond `200 OK` immediately.

---

## 8. Non-Functional Requirements (NFRs)

- **Performance:** `/api/v1/rates/compare` P95 <= `3.5s` (hard `3000ms` per-carrier timeout); `/track/:identifier` load <= `1.0s` from local DB/Redis cache.
- **Reliability & Idempotency:** Booking and wallet debit endpoints must enforce `Idempotency-Key`. Webhook consumers must be idempotent with exponential backoff (5 retries -> Dead Letter Queue + Admin alert).
- **Security & Compliance:**
  - Encrypt carrier credentials and vendor bank accounts at rest using **AES-256-GCM**.
  - Enforce RBAC middleware on all protected routes and rate-limiting on public rate/tracking endpoints.
  - Retain GST invoices and audit logs per Indian GST compliance standards (8 years) and protect customer PII per India's DPDP Act.

---

## 9. Implementation Roadmap & Acceptance Criteria

1. **Milestone 1 — Foundation & Dynamic Carrier Engine:**
   - Monorepo/modular setup, PostgreSQL + Prisma schema, RBAC auth, and Admin Carrier Config UI.
   - Seed all **14 carriers** with default presets, `ICarrierAdapter` interface, `MockCarrierAdapter`, and CSV rate-card fallback engine.
2. **Milestone 2 — Rate Comparison, Booking & Wallet Ledger:**
   - `/rates/compare` engine (volumetric math, dynamic markup, GST, pass-through SLA tagging).
   - Booking checkout (pickup vs. hub drop-off), ACID double-entry wallet ledger, payment gateway stub, e-Way Bill check, AWB creation, and 4x6 PDF label generation.
3. **Milestone 3 — Unified Tracking, Kota Hub SOPs & Reverse Logistics:**
   - Redis/BullMQ webhook ingestion pipeline, canonical status normalizer, polling fallback worker, and public `/track` portal.
   - Kota Hub inward/outward scanning UI, weight discrepancy hold workflow, manifest PDF generation, NDR panel, and reverse return flows.
4. **Milestone 4 — Reconciliation, GST Billing & Analytics Dashboard:**
   - COD remittance reconciliation and payout batch export, automated GST tax invoice PDFs, and Admin Analytics Dashboard with carrier performance comparisons and CSV exports.

### MVP Sign-Off Checklist
- [ ] Entering Kota origin + any Indian destination pincode returns comparable rates and pass-through SLAs across active carriers in `< 3.5s`.
- [ ] Updating any carrier's markup, volumetric divisor, RTO %, or payout cycle in Admin immediately affects new quotes and billing without code redeployment.
- [ ] Booking deducts the exact GST-inclusive amount idempotently, generates an AWB, and outputs a printable 4x6 shipping label.
- [ ] Mock/live carrier webhooks update shipments cleanly through canonical states (`BOOKED -> DELIVERED` and `NDR_OPEN -> RTO_RECEIVED_AT_HUB`) on `/track`.
- [ ] Admin Dashboard accurately aggregates daily/monthly orders, returns, failed deliveries, revenue, and margin per carrier.