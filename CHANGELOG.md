# Changelog

## 0.1.0

- Initial Node.js and Bun SDK foundation with ESM and CommonJS exports.
- Khalti hosted checkout, bank selection/list, lookup, refunds, and paginated merchant transaction listing.
- eSewa ePay and Intent adapters with signed requests and status lookup.
- connectIPS Core Module form checkout and validation.
- CellPay UPG aggregator checkout and status lookup.
- Hamro Pay hosted checkout, transaction lookup, signed webhook verification, product display data, and platform commission configuration.
- Paymentsnp aggregator checkout with idempotent session creation, server-side session lookup, and signed webhook verification.
- N-Cash hosted wallet checkout and authenticated server-side status lookup with persisted order and amount checks.
- MyPay hosted wallet checkout and API-key-authenticated server-side status lookup; public documentation contains request and environment inconsistencies, so confirm merchant-specific configuration before production use.
- APINepal v2 aggregator checkout, server-side payment lookup, idempotency keys, and timestamped raw-body webhook verification; explicit amount format selection handles conflicting public examples.
- GatewayRoot verification-service checkout for Fonepay/NepalPay QR and Verify modes, server-side lookup, idempotent receipt claims, and timestamped raw-body webhook verification; this is not direct Fonepay/NepalPay integration.
- EK Payment aggregator checkout for eSewa, Khalti, ConnectIPS, FonePay, and NepalPay project options, server-side session/payment verification, and timestamped raw-body webhook verification; this is not direct integration with those underlying providers.
- Require HTTPS for custom provider endpoints, reject embedded endpoint credentials and redirects, and validate Khalti checkout URLs before returning them.
- Keep injectable transport and timeout options on provider constructors; remove unused gateway-level transport settings.
- Add an implemented-provider capability matrix and conformance checks for declared operations.
- Route TypeScript ESM and CommonJS consumers to their matching declaration files and verify NodeNext resolution.
- Add canonical GitHub repository, homepage, and issue-tracker metadata; smoke-test all adapter exports in Node and Bun.
- Update GitHub checkout and Node setup actions to Node 24-compatible major releases.
