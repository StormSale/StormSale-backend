<div align="center">
  <h1>⚡ StormSale API Backend</h1>
  <p><strong>Off-chain API for the StormSale affiliate protocol on Stellar (Node.js, TypeScript, PostgreSQL)</strong></p>

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-6-blue?logo=typescript)](https://www.typescriptlang.org/)
[![Prisma](https://img.shields.io/badge/ORM-Prisma-2D3748?logo=prisma)](https://www.prisma.io/)
[![PostgreSQL](https://img.shields.io/badge/Database-PostgreSQL%2016-336791?logo=postgresql)](https://www.postgresql.org/)
[![Docker](https://img.shields.io/badge/Deployment-Docker%20Compose-blue?logo=docker)](docker-compose.yml)
[![Tests](https://img.shields.io/badge/Tests-41%20passing-brightgreen)](src/tests/)
</div>

<br />

## 📖 Overview

The **StormSale Backend** stores the **off-chain** side of the [StormSale affiliate protocol](https://stormsale.io) on Stellar (Soroban): campaign metadata, B2B organizations and teams, the two-tier referral graph, fraud telemetry, tracked short links and webhook delivery.

**The Soroban contract is the source of truth** for escrow, commissions, sales, audits, payouts and roles. The backend never moves funds. It reads the contract to verify claims (for example, only a campaign's on-chain advertiser can publish its metadata) and exposes the contract's role for a wallet (`onChainRole`).

> The backend does not index contract events yet. Sale volume for referrals is recorded by a platform admin until an event indexer exists (see the integration guide).

---

## 🏗️ Architecture

```text
src/
├── index.ts                 # Process entry: config, DB connect, listen, graceful shutdown
├── app.ts                   # createApp(ctx): middleware stack + module routers
├── config/env.ts            # Zod-validated configuration (fails fast in production)
├── core/
│   ├── context.ts           # AppContext { config, db, chain, adminRoles, fetch } injected into modules
│   ├── db.ts                # Prisma client (real PostgreSQL only, no silent mock)
│   ├── errors.ts            # HttpError helpers (400/401/403/404/409/502)
│   ├── http.ts              # Pagination, path-param and URL validation helpers
│   └── middleware/          # auth (passkey session JWT), security (helmet, CORS allow-list, rate limits), error handler
├── stellar/
│   ├── address.ts           # Checksum-validated StrKey schemas (G... / C...)
│   ├── signature.ts         # SEP-53 signed-message verification (passkey enrollment ownership proof)
│   └── chain.ts             # Read-only Soroban reader (get_campaign, get_role, is_paused) + on-chain admin cache
├── modules/                 # One folder per domain: routes (+ service where logic is non-trivial)
│   ├── auth/  admin/  users/  campaigns/  organizations/  referrals/  fraud/  shortlinks/  webhooks/  health/
├── types/express.d.ts       # req.auth typing
└── tests/                   # node:test suites; API tests run on a real embedded PostgreSQL
prisma/
├── schema.prisma
└── migrations/              # Applied automatically on container start (prisma migrate deploy)
```

---

## 🔐 Authentication (passkeys)

Users sign in with a **device passkey** (Face ID, Touch ID, Windows Hello, Android). No browser wallet extension and no signature popups. The backend verifies the same WebAuthn ceremony the frontend already performs, so API sign-in costs no extra prompt.

A StormSale account is a Stellar keypair the frontend derives from the user's 12-word recovery passphrase. The passkey unlocks it on the device.

**Link a passkey** (new account, passphrase recovery, or a new device):

1. `POST /api/auth/passkey/register/options` `{ address, userName? }` → `{ options, ownershipMessage }`
2. Browser: `navigator.credentials.create({ publicKey: options })` (the biometric prompt), and silently `keypair.sign(sha256("Stellar Signed Message:\n" + ownershipMessage))` with the derived key ([SEP-53](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0053.md)).
3. `POST /api/auth/passkey/register/verify` `{ address, response, ownershipSignature, label? }` → session

The ownership signature proves the caller controls the Stellar account, so nobody can link their passkey to someone else's account.

**Sign in** (returning user):

1. `POST /api/auth/passkey/login/options` `{ address? }` → `{ options }`
2. Browser: `navigator.credentials.get({ publicKey: options })`
3. `POST /api/auth/passkey/login/verify` `{ response }` → session

If the passkey was created before it was linked to the backend, step 3 returns `401` with `code: "PASSKEY_NOT_REGISTERED"`; link it once (above).

A session is `{ token, expiresAt, address, isAdmin, credentialId }`. Send `Authorization: Bearer <token>`. Sessions are bound to the passkey that created them, so revoking a device (`DELETE /api/auth/passkeys/:id`) ends its sessions.

Challenges are single-use and expire after 5 minutes. User verification (biometric/PIN) is required. Origins and RP ID are checked against `WEBAUTHN_ORIGINS` and `WEBAUTHN_RP_ID`. Signature counters are checked to detect cloned authenticators.

**Platform admins** are accounts holding the contract's on-chain `Admin` role (cached `ADMIN_ROLE_CACHE_SECONDS`, failing closed when RPC is down) plus any addresses in `ADMIN_ADDRESSES`.

---

## 🌐 REST API

Legend: 🌍 public · 🔑 signed in (passkey session) · 🛡️ platform admin

| Method | Endpoint | Access | Description |
| :--- | :--- | :---: | :--- |
| `GET` | `/health`, `/api/health` | 🌍 | Readiness: 200 only when the database answers |
| `POST` | `/api/auth/passkey/register/options` · `/register/verify` | 🌍 | Link a device passkey to a Stellar account (ownership proof) |
| `POST` | `/api/auth/passkey/login/options` · `/login/verify` | 🌍 | Passkey sign-in |
| `GET` | `/api/auth/me` | 🔑 | Session account, admin flag, on-chain role |
| `GET` / `DELETE` | `/api/auth/passkeys[/:id]` | 🔑 | Your linked devices / revoke one (ends its sessions) |
| `GET` | `/api/admin/overview` | 🛡️ | Counts, contract status (paused, RPC reachable), passkey RP |
| `GET` | `/api/admin/users` | 🛡️ | Users with workspace, campaign and passkey counts (`?search=`) |
| `GET` | `/api/admin/fraud/flags` | 🛡️ | Affiliates whose latest record is paused or HIGH/CRITICAL |
| `GET` | `/api/admin/webhooks/failures` | 🛡️ | Failed webhook deliveries across the platform |
| `GET` / `POST` | `/api/admin/audit-log` | 🛡️ | Admin audit log; POST records a contract action with its `txHash` |
| `POST` | `/api/admin/cache/invalidate` | 🛡️ | Forget cached on-chain Admin lookups |
| `GET` | `/api/admin/payments` · `/api/admin/ramps` | 🛡️ | Card top-ups and anchor ramps (`?status=&address=`) |
| `POST` | `/api/admin/payments/:id/retry` | 🛡️ | Re-run delivery `{ reason }` (memo check prevents double payment; audited) |
| `GET` | `/api/payments/config` | 🌍 | Card top-up availability, limits, fee, assets |
| `POST` | `/api/payments/quote` | 🌍 | `{ usd, asset: USDC\|XLM }` → amount delivered after fee (XLM priced off the live DEX) |
| `POST` | `/api/payments/topups` | 🔑 | Start a card top-up → Polar `checkoutUrl` |
| `GET` | `/api/payments/topups[/:id]` | 🔑 owner | Your top-ups and their delivery status |
| `POST` | `/api/payments/topups/:id/retry` | 🔑 owner | Deliver again after adding the USDC trustline |
| `POST` | `/api/payments/webhooks/polar` | 🌍 signed | Polar webhook (Standard Webhooks signature, verified with `@polar-sh/sdk`) |
| `POST` / `GET` / `PATCH` | `/api/ramps[/:id]` | 🔑 owner | SEP-24 deposit/withdrawal history; POST returns the anchor `callbackUrl` |
| `POST` | `/api/ramps/callback/:token` | 🌍 token | Anchor status callback (SEP-24 `on_change_callback`) |
| `POST` | `/api/users` | 🌍 | Register a wallet / save its UI workspace preference (`role`, grants no privileges) |
| `GET` | `/api/users/:walletAddress` | 🌍 | Profile, campaigns, `onChainRole` |
| `POST` | `/api/campaigns` | 🔑 | Publish metadata for an on-chain campaign `{ campaignId, txHash, name, description?, productUrl?, brand? }`; caller must be its on-chain advertiser |
| `GET` | `/api/campaigns` | 🌍 | List (`?audience=&organizationId=&advertiser=&limit=&cursor=`) |
| `GET` | `/api/campaigns/:id` | 🌍 | By on-chain id (`/api/campaigns/7`) or internal uuid |
| `POST` | `/api/organizations` | 🔑 | Create; the caller becomes owner and ADMIN member |
| `GET` | `/api/organizations/owner/:walletAddress` | 🔑 | Organizations the caller belongs to |
| `GET` | `/api/organizations/:id` · `/:id/members` | 🔑 member | Organization, members, campaigns, webhooks (no secrets) |
| `POST` / `DELETE` | `/api/organizations/:id/members[/:memberId]` | 🔑 org ADMIN | Add / remove members (owner cannot be removed) |
| `POST` | `/api/referrals` | 🔑 party | Register recruiter → child (tier derived, max 2, cycles rejected) |
| `GET` | `/api/referrals/recruiter/:address` | 🌍 | Two-tier tree and totals |
| `POST` | `/api/referrals/commission-split` | 🌍 | Integer stroop/bps split; override capped at the commission pool |
| `POST` | `/api/referrals/record-sale` | 🛡️ | Record referral sale volume (until event indexing exists) |
| `POST` | `/api/fraud/eval` | 🛡️ | Score telemetry (velocity z-score, click-to-conversion delta) |
| `GET` | `/api/fraud/affiliate/:address` | 🔑 self | Risk profile |
| `POST` | `/api/fraud/affiliate/:address/pause` | 🛡️ | Advisory pause flag (off-chain) |
| `POST` | `/api/links` | 🔑 | Create a tracked short link for the caller |
| `GET` | `/api/links/:slug` | 🌍 | Resolve + record click (salted IP hash); `?redirect=1` → 302 |
| `GET` | `/api/links/affiliate/:wallet` | 🌍 | An affiliate's links |
| `POST` | `/api/webhooks` | 🔑 | Register `{ name, url, events[], secretHash? }`; returns a generated `secret` once if no `secretHash` |
| `GET` | `/api/webhooks/mine` · `/organization/:orgId` | 🔑 | List (never includes secrets) |
| `PATCH` / `DELETE` | `/api/webhooks/:id` | 🔑 owner / org ADMIN | Update / remove |
| `POST` | `/api/webhooks/:id/test` · `/:id/dispatch` | 🔑 owner / org ADMIN | Real signed delivery with retries; returns status, attempts, signature |
| `GET` | `/api/webhooks/:id/deliveries` | 🔑 owner / org ADMIN | Last 20 deliveries |

**Webhook signature:** `X-StormSale-Signature: t=<unix>,v1=<hex HMAC-SHA256(key, "<t>.<raw body>")>`. The key is the `whsec_…` secret, or the `secretHash` string when registered with one. Targets must be public `https` URLs (private, loopback and metadata addresses are refused; redirects are not followed). Transient failures (5xx, 429, network) are retried 3 times; a `410 Gone` response pauses the endpoint.

**Card top-ups (Polar.sh):** the user pays by card in a Polar checkout. On the signed `order.paid` webhook the order moves `PENDING → PAID → FULFILLING → FULFILLED`, and the treasury account sends the quoted USDC/XLM (fee already taken) to the user's own Stellar account with the order id as memo. Accounts that cannot hold USDC wait in `AWAITING_TRUSTLINE` until the user adds it and retries; brand-new accounts receiving XLM are created. Before any delivery the treasury checks its recent transactions for that memo, so webhook redeliveries, retries and crash recovery (a 60-second sweeper) never pay twice. Refunds after delivery are flagged in the admin audit log. Funding a campaign escrow from the delivered balance stays a normal passkey-signed contract call.

**On/off-ramps (SEP-24):** the browser authenticates with the anchor (SEP-10, signed by the device key), gets SEP-38 quotes and opens the anchor's interactive flow. The API stores each ramp and accepts anchor callbacks on a per-ramp 256-bit token URL; once the anchor has reported, client-reported statuses no longer override it.

Errors are JSON: `{ "error": "...", "code"?: "...", "issues"?: [...] }`. Internal errors never leak details.

---

## 🚀 Getting Started

Requires Node.js 22+ and PostgreSQL 16 (local, Docker or [Neon](https://neon.tech/)).

```bash
npm install
cp .env.example .env          # set DATABASE_URL; JWT_SECRET etc. are optional in development
npm run prisma:migrate        # apply migrations
npm run dev                   # http://localhost:3001
```

### Tests

```bash
npm test
```

Unit tests plus API tests that start a **real embedded PostgreSQL** and apply the real migrations; no database setup needed. The contract is replaced by an in-memory fake chain reader.

### Docker Compose

```bash
# .env must define POSTGRES_PASSWORD, JWT_SECRET, IP_HASH_SALT, CORS_ORIGIN, STORMSALE_CONTRACT_ID
docker compose up -d --build
curl http://localhost:3000/health
```

The container runs `prisma migrate deploy` before starting. Ports are bound to `127.0.0.1`; put a TLS reverse proxy in front and set `TRUST_PROXY`.

---

## 👥 Maintainers

| Avatar | Name / Role | GitHub | Contact |
| :---: | :---: | :---: | :---: |
| <img src="https://github.com/AbuJulaybeeb.png" width="80" style="border-radius:50%" /> | **Jibril Raji Qasim (AJDEV)**<br/>*Lead Backend Developer* | [@AbuJulaybeeb](https://github.com/AbuJulaybeeb) | [Telegram](https://t.me/AJDEV_Official) |

---

## 📄 License

This project is licensed under the **MIT License** - see the [LICENSE](LICENSE) file for details.
