# APINepal v2 Adapter Design

## Intent
Add APINepal as a distinct aggregator adapter for merchants who have APINepal API credentials. It normalizes checkout creation and status lookup into this SDK's integer-paisa contract and provides APINepal's signed webhook verification utility.

## Goals
- Support official v2 bearer-authenticated `POST /v2/payments` and `GET /v2/payments/{id}` operations.
- Require an explicit request amount encoding because current official examples conflict: the create guide specifies decimal NPR, while the idempotency example and homepage send `amount_paisa`.
- Persist payment ID, merchant order ID, and expected paisa amount for server-side verification; reject mismatches.
- Verify webhook HMAC over the timestamp prefix and exact raw request body with a five-minute default replay tolerance and timing-safe comparison.
- Keep APINepal labeled as an aggregator, not as direct adapters for eSewa, Khalti, or Fonepay.

## Non-goals
- Do not implement direct Fonepay, eSewa, or Khalti APIs through this adapter.
- Do not infer live provider readiness from local fixture tests.
- No automatic retries; idempotency keys are sent as supplied by the caller.
- No signature parsing from already parsed/re-serialized JSON.

## Approaches
1. Pick one disputed amount field as the implicit default. Rejected because incorrect units can charge the wrong amount.
2. Require `amountFormat: "npr" | "paisa"` in adapter configuration. Selected: the merchant selects the documented behavior for their current APINepal account, while the common SDK remains integer-paisa.
3. Expose two separate APINepal v2 adapters. Rejected because the conflict is one request-field encoding, not a distinct protocol/version.

## Constraints and decisions
- Follow existing provider patterns: zero runtime dependencies, injectable `fetch`, HTTPS base URLs, `redirect: "error"`, timeout aborts, normalized `Payment`, and `GatewayError` codes.
- Use default base URL `https://apinepal.com/v2`.
- Amount requests must be between 100 and 100,000,000 paisa (NPR 1 to NPR 1,000,000). `npr` sends `amount` as exact rupees derived from integer paisa; `paisa` sends `amount_paisa` as an integer.
- Merchant `orderId` is sent as APINepal `identifier` and must not exceed 40 characters.
- Add provider-specific create options for `idempotencyKey`; validate it and forward as `Idempotency-Key`.
- Accept documented response envelope variants (`{data: payment}` and top-level payment), but require valid ID, status, checkout URL, and an exact amount in paisa or an exact two-decimal NPR amount.
- Normalize APINepal statuses `pending`, `success`, and `failed` to SDK statuses; reject unknown values.

## Verification
Fixture tests cover both request formats, response envelope variants, server-side lookup, amount/order mismatch, malformed and insecure URLs, HTTP/API failures, raw-body signature validity, replay expiry, and invalid signatures. No merchant test credentials are available, so credentialed UAT remains an explicit release gate.
