# Public API contract (Phase 0 draft)

- Package name: `nepali-payment-gateway`; server-side TypeScript library for Node.js 20+ and Bun; publish ESM and CommonJS.
- Amounts are integer paisa (NPR minor units), never floating-point rupees. v1 currency is NPR unless an official supported provider flow proves otherwise.
- Common operations: `createPayment`, `verifyPayment`, `getPayment`; optional operations are capabilities (`refund`, recurring, payout, reconciliation) and must fail with a typed `UnsupportedOperationError` when absent.
- `verifyPayment` means server-to-server confirmation with the provider. Redirect/callback parameters are inputs to verification, never proof of success.
- Results normalize provider, merchant reference, provider reference, amount, currency, status, and checkout action (URL, POST form, hosted HTML, or QR data); preserve provider payload behind an explicit raw field.
- Adapter configuration owns credentials, environment, base URL, timeout, and injectable `fetch`; set transport options on each provider constructor. Never log credentials or expose secrets in browser-ready results.
- Custom provider API endpoints must use HTTPS, must not embed URL credentials, and API requests reject redirects so credentials and signed request bodies are not forwarded to an unexpected endpoint.
- Merchant `returnUrl` and `websiteUrl` values must use HTTPS; HTTP is allowed only for the exact `localhost` hostname during development. URL userinfo is rejected.
- The SDK provides adapters and utilities, not a hosted aggregator, settlement service, custody, or merchant account. Merchant approval is external.
- Provider-specific features remain accessible through adapter-specific methods/types without weakening the common contract.

- `Payment.providerData` is serializable adapter state intended for merchant persistence; pass it as the third argument to `gateway.verifyPayment` or `gateway.getPayment` where required. This keeps verification stateless across processes and restarts.

- Checkout actions include html for hosted checkout responses that must be handed to the merchant's browser; SDK does not execute returned HTML. QR actions carry either provider QR text or a base64 PNG payload.
