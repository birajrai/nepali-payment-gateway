# Roadmap: Nepali Payment Gateway SDK

Goal: a Node.js/Bun library that gives a consistent payment interface while preserving each provider's official features. This SDK connects merchants to provider APIs; it is not itself a payment processor and does not hold funds.

## Phase 0 — Discovery and product foundation (ongoing provider research)
- Define provider inclusion policy: official merchant-facing APIs only; include a provider only when current docs and an authorized merchant/sandbox path are identifiable.
- Build provider inventory: eSewa, Khalti, Fonepay, connectIPS/NCHL, IME Pay, PrabhuPAY, CellPay, MyPay, Namaste Pay, NEPALPAY QR, OnePG, PaymentNepal, APINepal, Paymentsnp, EK Payment, GatewayRoot, PayBridgeNP, RN Pay, and NRB-listed wallet PSP candidates. Confirm active merchant API, docs, access, and operations for each before implementation.
- Separate direct provider adapters from aggregator adapters (for example, CellPay UPG and Paymentsnp); never imply an aggregator equals direct support for every underlying provider.
- Set package scope and security rules: Node 20+, Bun, ESM/CJS, NPR-first, server-side only; verification is mandatory before reporting success; no card data storage.

## Phase 1 — Core SDK
- Replace the minimal interface with typed payment inputs/results, provider capabilities, structured errors, timeouts, injectable fetch, and provider registry.
- Establish normalized lifecycle and explicit unsupported-operation errors. Keep provider-specific escape hatches.
- Add deterministic unit tests and mock provider; define no dependency on provider credentials for tests.

## Phase 2 — Initial providers
- Implement Khalti and eSewa first, then Fonepay and connectIPS as docs/access permit.
- Each adapter includes sandbox/production configuration, initiation, server-side verification/status, callback parsing/signature validation where specified, and capability metadata.
- Do not claim refunds, recurring, payouts, or reconciliation unless confirmed in official provider docs and tested.

## Phase 3 — Provider expansion
- Add the remaining Phase 0 candidates in priority order based on confirmed official docs, access, and maintained sandbox support.
- Add provider conformance suite and publish provider-by-provider capability matrix and setup instructions.

## Phase 4 — Operations and hardening
- Add callbacks/webhook helpers, idempotency support where provider semantics permit, safe retry rules, redacted diagnostics, and optional reconciliation tools where officially supported.
- Security review: signature verification, replay protection guidance, secret handling, redirect trust boundaries, and amount/currency validation.

## Phase 5 — Release readiness
- Build and validate ESM/CJS artifacts on supported Node and Bun versions; document compatibility and known limitations.
- Add examples, migration/versioning policy, changelog, CI, license, contribution guide, and npm provenance/release workflow.
- Publish prerelease, collect integration feedback, then stable release once provider verification tests and docs are complete.

## Phase 0 acceptance criteria
- Provider inventory records authoritative documentation, access requirements, sandbox, supported flows, and confidence for every candidate.
- Public package contract is settled before provider code begins.
- No implementation or marketing claim implies universal coverage where merchant onboarding or undocumented private APIs prevent it.

Phase 0 evidence is tracked in docs/providers.md and docs/api-contract.md. The latest NRB English licensed-provider snapshot (July 16, 2026) was used to refresh the wallet-provider candidate list; the April and July lists differ. Nimbuzz Pay's official integration PDF is now inventoried, but critical amount, environment, correlation, and webhook-authentication details are missing. Core API decisions are implemented; research and merchant-access confirmation remain open for several candidate providers.

Phase 2 progress: Khalti hosted checkout, bank selection, bank listing, lookup, refunds, and paginated transaction listing; eSewa ePay and Intent; connectIPS Core Module; Hamro Pay Checkout; and N-Cash hosted checkout adapters implemented. Hamro Pay uses the current official HMAC-SHA512 session/status specs and UAT flow, but still needs credentialed UAT validation. N-Cash follows the official March 2026 checkout guide, uses an authenticated server-side status check, and has fixture coverage; merchant UAT credentials and production endpoint details are still needed. Fonepay remains gated on merchant-specific official technical documentation and sandbox access. Phase 0 research added OnePG's public payment-link API reference and PaymentNepal's official enrollment flow; both remain gated because critical signed request/verification details and sandbox access are merchant-provided or unavailable publicly.

Phase 3 progress: CellPay UPG, Paymentsnp, APINepal, GatewayRoot, EK Payment, and PayBridgeNP are distinct aggregator/verification-service adapters, not direct-provider integrations. MyPay remains gated because its official guide does not document a usable create request schema; an earlier adapter based on inferred fields was removed to preserve the official-spec inclusion rule. PayBridgeNP has hosted checkout, idempotency, session/payment verification, and timestamped raw-body webhook support; its sandbox Fonepay method can move real money, so UAT requires merchant review and carefully controlled amounts. CellPay's signature mode is explicit because its published pages disagree. Paymentsnp uses its public bearer-authenticated API, idempotent checkout creation, server-side session lookup, and timestamped raw-body HMAC-SHA256 webhook verification. APINepal v2 now has hosted checkout, server-side lookup, caller-supplied idempotency keys, and timestamped raw-body HMAC-SHA256 webhook verification. Its dedicated create guide says NPR `amount` while homepage and idempotency examples use `amount_paisa`; the adapter therefore requires explicit `amountFormat` selection. Paymentsnp, APINepal, and GatewayRoot merchant test-key/UAT validation remains outstanding. GatewayRoot supports hosted QR/Verify checkout, server-side lookup, idempotent Fonepay RRN/transaction-ID and NepalPay receipt claims, and timestamped raw-body HMAC-SHA256 webhooks. EK Payment adds one hosted checkout adapter for its configured eSewa, Khalti, ConnectIPS, FonePay, and NepalPay methods, with idempotent session creation, server-side session/payment retrieval, and signed raw-body webhooks. This aggregator support remains distinct from direct provider adapters. GatewayRoot reads transaction data through merchant portal connections; this is not direct Fonepay or NepalPay support, and merchants should review its terms and account-access model. Added an implemented-provider capability matrix and conformance checks that ensure declared optional capabilities map to public adapter methods.

Phase 4 progress: custom provider endpoints now require HTTPS, reject embedded URL credentials, and provider fetches reject redirects. Khalti checkout URLs are validated before being returned as redirect actions. Shared input validation also limits development HTTP URLs to exact `localhost` and rejects embedded credentials in merchant return/site URLs. Paymentsnp `verifyPayment` now requires persisted session, order, and amount context; an unbound `getPayment` lookup remains distinct from order confirmation. CellPay checkout now enforces its current documented 10-digit customer phone requirement. Regression coverage exercises insecure endpoint overrides, redirect URLs, localhost scheme/userinfo edge cases, missing or mismatched Paymentsnp verification context, and invalid CellPay phone numbers. This is a targeted transport-boundary hardening pass, not a substitute for a full independent security audit.

Phase 1 API cleanup: transport configuration is explicitly per provider (`fetch` and `timeoutMs` in provider options). Removed the unused gateway-level transport option, which was accepted but never applied to registered provider instances.

Phase 5 progress: provider-specific TypeScript methods are retained on the inferred registry; public API type fixtures validate inference. NodeNext package-resolution checks confirm ESM users resolve `index.d.ts` and CommonJS users resolve `index.d.cts`. The npm tarball includes the provider capability matrix and examples, with contribution guidance and matching MIT metadata. Verification smoke-tests Node.js ESM/CommonJS and Bun ESM; the pack check confirms public entry points and required documentation are present. Package metadata is prepared for `0.1.0-beta.1`; `docs/releasing.md` covers npm bootstrap, trusted publisher setup, and release tags, and the publish workflow selects a prerelease dist-tag rather than `latest`. Latest local full test run passes with 80 tests across 14 files; `npm audit --audit-level=moderate` reported zero vulnerabilities on 2026-11-28.

CI progress: GitHub Actions `Verify SDK` passed on `main` at beta-preparation commit `6f3976f` (run https://github.com/birajrai/nepali-payment-gateway/actions/runs/46142594902), running `npm run verify` on Node.js 20, 22, 24, and 26 with Bun. The tagged publish workflow uses Node.js 26, validates tag/version, and uses npm trusted publishing through GitHub OIDC, which also generates provenance. The package owner must configure `publish.yml` as a trusted publisher in npm after the package has been bootstrapped; the workflow is not yet exercised by a release tag.

Release status: not yet published. An unauthenticated `npm view nepali-payment-gateway version` returned 404 on 2026-11-28, which does not prove the name is claimable; the maintainer must confirm package ownership while signed in. The public GitHub remote is `https://github.com/birajrai/nepali-payment-gateway`; hosted verification passed as recorded above. This environment has no npm login (`npm whoami` returned 401), and no `NPM_TOKEN` repository secret was listed, so the first npm publish and trusted-publisher bootstrap require maintainer npm account access. The publish workflow itself is not yet exercised by a release tag. Stable release still requires confirmed supported-provider matrix, credentialed sandbox validation where available, security review, and maintainer-owned npm metadata/access.
