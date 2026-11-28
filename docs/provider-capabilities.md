# Implemented provider capability matrix

The matrix covers only adapters implemented in this package. It is not a claim of support for every Nepali payment rail or for every underlying payment method offered by an aggregator. `Yes` means the package exposes the corresponding documented operation. It does not mean the operation has been tested with a merchant's live credentials.

| Adapter | Integration type | Checkout action | Server-side verification | Refund | Reconciliation | Signed callback helper | Local fixture coverage | Credentialed provider test |
|---|---|---|---:|---:|---:|---:|---:|---:|
| `khalti` | Direct provider | Redirect | Yes (`pidx`) | Yes | Yes (merchant transaction pages) | No | Yes | Not run |
| `esewa` | Direct provider, ePay | POST form | Yes (status lookup; persist expected amount) | No | No | Yes (signed callback fields) | Yes | Not run |
| `esewa-intent` | Direct provider, Intent | Redirect/deeplink | Yes (status lookup; persist booking and correlation data) | No | No | Yes (signed callback fields) | Yes | Not run |
| `connectips` | Direct gateway | POST form | Yes (server-side transaction validation; persist amount/reference data) | No | No | No helper exposed | Yes | Not run |
| `nepalpay-qr` | Direct merchant QR | QR text or base64 PNG | Yes (signed callback; optional NPI member OAuth report lookup) | No | No | Yes (RSA-SHA256 callback verification and response signing) | Yes | Not run |
| `cellpay-upg` | Aggregator | HTML checkout handoff | Yes (status lookup; persist order and amount) | No | No | No helper exposed | Yes | Not run |
| `hamropay` | Direct hosted checkout | POST form | Yes (server-side transaction lookup; persist expected amount) | No | No | Yes (HMAC webhook verification) | Yes | Not run |
| `paymentsnp` | Aggregator | Redirect | Yes (server-side session lookup) | No | No | Yes (timestamped HMAC-SHA256 webhook verification) | Yes | Not run |
| `ncash` | Direct wallet provider | Redirect | Yes (authenticated checkout status; persist process ID, order ID, and amount) | No | No | No | Yes | Not run |
| `apinepal` | Aggregator | Redirect | Yes (server-side payment lookup; persist payment ID, order ID, and amount) | No | No | Yes (timestamped HMAC-SHA256 webhook verification) | Yes | Not run |
| `gatewayroot` | External verification service / aggregator | Redirect (hosted checkout) | Yes (server-side lookup and idempotent transaction claims; persist payment ID, order, customer, and amount) | No | No | Yes (timestamped raw-body HMAC-SHA256 webhook verification) | Yes | Not run |
| `ekpayment` | Aggregator | Redirect (hosted checkout) | Yes (session and payment retrieval; persist session ID, order, and amount) | No (provider-dependent/manual action) | No | Yes (timestamped raw-body HMAC-SHA256 webhook verification) | Yes | Not run |
| `paybridgenp` | Aggregator | Redirect (hosted checkout) | Yes (session and payment retrieval; persist session ID, order, and amount) | No | No | Yes (timestamped raw-body HMAC-SHA256 webhook verification) | Yes | Not run |

## Verification notes

- All implemented operations are covered by deterministic local fixtures in `tests/`; these tests confirm request construction, response handling, normalization, and selected security behavior without provider credentials.
- `paymentsnp.verifyPayment` requires the persisted `sessionId`, `orderId`, and paisa `amount` returned by checkout creation; `getPayment` remains available for an unbound status lookup and must not be used alone to confirm a merchant order.
- `cellpay-upg` requires a 10-digit customer phone number for checkout. Its current official docs disagree on signature algorithm and whether the signature is sent in form-data or request headers; the adapter currently sends the configured signature in form-data, which needs merchant UAT confirmation.
- No credentialed provider UAT or live transaction validation has been run from this workspace. Treat every adapter as integration-ready code that still needs validation against the merchant's own sandbox credentials and provider onboarding configuration.
- Aggregator adapters are independent providers in this SDK. They do not imply direct support for every wallet, bank, or QR rail that may appear in their checkout.
- `gatewayroot` uses merchant Fonepay/NepalPay account connections managed by GatewayRoot. Its adapter does not implement either provider's direct API; merchants should review GatewayRoot's terms and account-access requirements before using it.
- Capability values are declared by each adapter in code. `tests/provider-conformance.test.ts` checks that optional capability declarations correspond to public methods.
- Provider enrollment, sandbox access, documentation confidence, and unsupported candidates are tracked in [provider discovery](providers.md).
