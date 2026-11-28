# nepali-payment-gateway

Unified server-side payment adapter SDK for Nepal payment providers. Supports Node.js 20+ and Bun with ESM and CommonJS builds.

## Quick start

```ts
import { createGateway, KhaltiProvider } from "nepali-payment-gateway";

const gateway = createGateway([
  new KhaltiProvider({ secretKey: process.env.KHALTI_SECRET_KEY!, environment: "sandbox" })
]);
const payment = await gateway.createPayment("khalti", {
  amount: 100_000, // paisa (NPR 1,000)
  orderId: "order-123",
  websiteUrl: "https://shop.example",
  returnUrl: "https://shop.example/payment/return"
});
// Persist the order, expected amount, and providerReference (Khalti pidx).
// Redirect the customer to payment.checkout.url.

// In your return handler, load the saved pidx and expected order amount:
async function handleKhaltiReturn(pidx: string, expectedAmount: number) {
  const verified = await gateway.verifyPayment("khalti", pidx);
  if (verified.status !== "completed" || verified.amount !== expectedAmount) {
    throw new Error("Payment is not confirmed for this order");
  }
  // Mark the matching order paid in your application database.
}
// Provider names and provider-only methods are inferred from registrations.
const banks = await gateway.getProvider("khalti").getBanks("ebanking");
```

## Available adapters

- `KhaltiProvider`: hosted checkout, bank list and bank-selected checkout, server-side lookup, refunds, and merchant transaction listing.
- `EsewaProvider`: ePay form checkout and status lookup. Persist and pass `payment.providerData` to verification because eSewa status checks require the expected amount.
- `EsewaIntentProvider`: Intent booking/deeplink and status lookup. Persist and pass `payment.providerData` to verification because status checks require booking and correlation IDs.
- `ConnectIpsProvider`: connectIPS Core Module form checkout and REST validation. Merchant enrollment and certificate credentials are required; persist and pass `payment.providerData` to verification.
- `CellpayUpgProvider`: CellPay's aggregator checkout, dynamic payment method listing, HTML checkout handoff, and server-side transaction status check. This is an aggregator integration, not direct adapters for every underlying method.
- `HamroPayProvider`: Hamro Pay hosted checkout session and POST form, server-side transaction lookup, optional signed webhook verification, product display data, and platform commission fields. Persist and pass `payment.providerData` to verification because Hamro Pay returns the amount in rupees and verification must compare it with your stored paisa amount. Production endpoints must be supplied from merchant onboarding.
- `PaymentsnpProvider`: Paymentsnp hosted checkout for the providers enabled on your Paymentsnp merchant account, idempotent session creation, server-side session verification, and raw-body HMAC-SHA256 webhook verification. This is an aggregator adapter; provider availability and settlement are configured through Paymentsnp.
- `NcashProvider`: N-Cash hosted wallet checkout and authenticated server-side status lookup. Persist and pass `payment.providerData` when verifying so the returned process ID, order, and paisa amount are checked against your original request. Production API hosts are provided during merchant onboarding.
- `ApinepalProvider`: APINepal v2 aggregator checkout, server-side payment lookup, idempotent creation, and signed raw-body webhook verification. APINepal's examples conflict on the create amount field, so `amountFormat: "npr" | "paisa"` is required and must match the request format confirmed for your account. This does not add direct eSewa, Khalti, or Fonepay adapters.
- `GatewayRootProvider`: GatewayRoot verification-service checkout for a Fonepay or NepalPay connection selected by its API key, server-side payment lookup, idempotent transaction claims for Verify Mode, and timestamped raw-body HMAC-SHA256 webhook verification. This is not direct Fonepay or NepalPay API support. GatewayRoot accesses merchant portal transaction data through merchant connections; review its [API docs](https://gatewayroot.com/docs) and [terms](https://gatewayroot.com/terms) before use. Pass `customerRef` and a stable `idempotencyKey` in create options, and persist `providerData` for status checks and claims.
- `EkPaymentProvider`: EK Payment hosted checkout for the providers enabled on an EK Payment project, server-side session/payment lookup, caller-supplied idempotency, and timestamped raw-body HMAC-SHA256 webhook verification. EK Payment currently documents eSewa, Khalti, ConnectIPS, FonePay, and NepalPay options plus a test-only mock. This is an aggregator adapter, not direct support for those providers; live mode and provider credentials are managed through EK Payment. Use `allowedProviders` to restrict checkout choices and persist `providerData` for verification.
- `PayBridgeNpProvider`: PayBridgeNP hosted checkout for configured eSewa, Khalti, and Fonepay QR methods, server-side session/payment verification, UUID v4 idempotency keys, and timestamped raw-body HMAC-SHA256 webhook verification. It is an aggregator adapter, not direct support for its underlying providers. Persist `providerData` and the idempotency key, then verify against your order amount before fulfillment.
- `NepalPayQrProvider`: direct NCHL NEPALPAY dynamic QR generation, QR string or image checkout, RSA-signed callback correlation and response signing, and NPI-member transaction report verification. The callback's status/amount fields are not covered by NCHL's documented callback signature, so callback handling also checks the authenticated transaction report before returning `completed`. Configure merchant QR credentials and endpoints from your acquirer; report verification needs separate NPI OAuth access.

```ts
const verified = await gateway.verifyPayment("esewa", payment.merchantReference, payment.providerData);
```

Use `checkout` as returned: redirect the customer for `type: "redirect"`, or render and submit the specified POST form for `type: "form"`. Provider approval, credentials, availability, and sandbox access are controlled by each provider. Adapters declare supported `capabilities`; do not assume refunds, recurring, payout, or reconciliation are available unless listed and documented.

Always verify payment server-to-server before fulfilling an order. Browser redirects and unsigned callback parameters are not proof of payment. Keep secrets on the server and avoid logging them or sensitive payloads.

Custom provider API URLs must use HTTPS and cannot include embedded credentials. The adapters reject HTTP redirects on provider requests so credentials and signed request data stay with the configured endpoint.

Set a custom transport or timeout on the provider itself, for example `new KhaltiProvider({ secretKey, fetch: customFetch, timeoutMs: 10_000 })`. `createGateway` only registers providers; transport settings are not silently overridden at the gateway level.

See the [provider capability matrix](docs/provider-capabilities.md), [provider research](docs/providers.md), [API contract](docs/api-contract.md), and [roadmap](ROADMAP.md). These references are included in the npm package.

This package is in prerelease. See the [release guide](docs/releasing.md) for npm bootstrap, trusted publishing setup, and current release gates.

Khalti also supports direct bank selection using `khalti.getBanks("ebanking" | "mobilecheckout")` and `khalti.createBankPayment(input, { bank, mode: "EBANKING" | "MOBILE_BANKING" })`. The default `createPayment` flow remains Khalti hosted checkout. Merchant reconciliation is available through `khalti.listTransactions()`; pass the returned `next` or `previous` URL to fetch another page.

## Development checks

Run `npm run verify` to typecheck the public API, build ESM/CommonJS bundles, check NodeNext ESM/CommonJS declaration resolution, run the Bun adapter tests, smoke-test Node.js ESM/CommonJS and Bun ESM exports, and inspect the npm package contents. Bun is required for `npm test` and `npm run bun-runtime-check`.

The [APINepal example](examples/apinepal.ts) shows the required amount format choice, idempotency key, stored verification state, and webhook helper. Verify the `X-ANP-Signature` header against the original raw request body.
