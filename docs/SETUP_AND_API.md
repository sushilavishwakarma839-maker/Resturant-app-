# TablePulse Multi-Tenant Restaurant SaaS — Setup & API Documentation

## 1. Firebase Database & Auth Setup (Project: `gen-lang-client-0039201735`)

TablePulse is configured with **Firebase Firestore** and **Firebase Authentication (Google Sign-In)** using `firebase-applet-config.json`.

- **Firebase Project ID**: `gen-lang-client-0039201735`
- **Firestore Blueprint**: `firebase-blueprint.json`
- **Hardened Security Rules**: `firestore.rules` (validated with `@firebase/eslint-plugin-security-rules`)
- **Client SDK Module**: `src/lib/firebase.ts` (uses `getFirestore(app, firebaseConfig.firestoreDatabaseId)`, startup `testConnection()`, and structured `handleFirestoreError`)

## 2. Dynamic Multi-Tenant NFC & QR Table Routing

Every restaurant and table shares this single web application:

- Pattern: `/r/:restaurantSlug/t/:tableNumber`
- Example: `/r/saffron-hearth/t/01` and `/r/copper-roast/t/01`
- The backend validates that the restaurant exists, is active, has a valid subscription, and that the table and NFC/QR tag belong to that restaurant before returning the menu or accepting guest orders.

## 3. API Endpoints Overview

### Public & Health
- `GET /api/health` — Backend health and Firebase configuration status.
- `GET /api/plans` — Public SaaS subscription plans.
- `GET /api/public/showcase` — Active showcase restaurants for live NFC preview.
- `GET /api/public/menu/:slug/:tableNumber` — Validated restaurant menu, table session, orders, and bill preview.
- `POST /api/public/menu/:slug/:tableNumber/orders` — Server-priced guest order creation.
- `POST /api/public/menu/:slug/:tableNumber/assist` — Guest "Call Waiter" assistance alert.
- `POST /api/public/menu/:slug/:tableNumber/pay` — Server-calculated guest checkout.

### Authentication
- `GET /api/auth/bootstrap-status` — Checks whether Super Admin has been claimed.
- `POST /api/auth/bootstrap-super-admin` — First-run Super Admin registration.
- `POST /api/auth/register-owner` — Multi-tenant restaurant owner onboarding.
- `POST /api/auth/login` — Owner, Staff, and Super Admin sign-in.
- `GET /api/auth/me` — Refreshes active session and permissions.

### Super Admin & Tenant Workspaces
- `GET /api/admin/overview` — Platform KPIs, accounts, plans, payments, tickets, and audit logs.
- `GET /api/tenant/dashboard` — Restaurant KPIs, best sellers, sales chart, and notifications.
- `GET /api/tenant/events` — Real-time Server-Sent Events (SSE) stream for live KDS and table alerts.
- Full CRUD routes for `/api/tenant/menu`, `/api/tenant/tables`, `/api/tenant/orders`, `/api/tenant/bills`, `/api/tenant/staff`, and `/api/tenant/reports`.
