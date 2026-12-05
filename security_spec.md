# TablePulse Firebase Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Identity Isolation**: A user may only create or edit `/users/{userId}` and `/users/{userId}/private/{docId}` when `request.auth.uid == userId` and `request.auth.token.email_verified == true`.
2. **PII Separation**: Email and mobile PII live strictly inside `/users/{userId}/private/info` and are readable only by the owning user or a verified Super Admin.
3. **No Self-Assigned Admin**: Client writes to `/admins/{adminId}` are unconditionally denied (`allow write: if false`).
4. **Master Gate Enforcement**: Every read/write on `/restaurants/{restaurantId}/members/{memberId}` and `/restaurants/{restaurantId}/liveOrders/{orderId}` must verify parent existence and ownership/membership on `/restaurants/{restaurantId}` via `get()` / `exists()`.
5. **Immutable Ownership & Timestamps**: `ownerUid`, `restaurantId`, `uid`, and `createdAt` cannot change after creation. `createdAt` on create and `updatedAt` on create/update must equal `request.time`.
6. **Terminal Order Locking**: Once a `LiveOrderPulse` reaches `completed` or `cancelled`, non-admin clients cannot mutate its status or fields.
7. **Strict Query Enforcement**: Every `allow list` rule validates `resource.data` against `request.auth.uid` (no blanket `allow list: if isSignedIn()`).

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. **Unauthenticated Read of PII**: `GET /users/userA/private/info` with `auth = null`.
2. **Cross-Tenant PII Snooping**: `GET /users/userA/private/info` as verified `userB`.
3. **Self-Admin Privilege Escalation**: `CREATE /admins/userB` with `{ uid: 'userB', grantedAt: serverTimestamp() }` as `userB`.
4. **Shadow Field Injection on User Profile**: `CREATE /users/userA` with extra ghost key `isAdmin: true`.
5. **Unverified Email Spoofing**: `CREATE /restaurants/rest-1` where `token.email == 'rkg606008@gmail.com'` but `token.email_verified == false`.
6. **Owner UID Spoofing**: `CREATE /restaurants/rest-1` as `userB` setting `ownerUid: 'userA'`.
7. **ID Poisoning Attack**: `CREATE /restaurants/invalid$id!with..spaces` or >128 char document ID.
8. **Backdated Timestamp Tampering**: `CREATE /restaurants/rest-1` with client-forged `createdAt` timestamp != `request.time`.
9. **Immutable Owner Hijack on Update**: `UPDATE /restaurants/rest-1` changing `ownerUid` to another UID.
10. **Orphaned Subcollection Write**: `CREATE /restaurants/nonexistent-rest/liveOrders/ord-1` without existing parent restaurant document.
11. **Terminal Order Re-Open Attack**: `UPDATE /restaurants/rest-1/liveOrders/ord-done` changing `status` from `completed` back to `preparing` as non-admin.
12. **Blanket Collection Scraping**: `LIST /restaurants` without scoping query to `ownerUid == request.auth.uid` as non-admin.
