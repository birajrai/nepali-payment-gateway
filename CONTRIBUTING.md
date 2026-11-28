# Contributing

Contributions that add a provider or expand an adapter must be based on current official merchant-facing documentation. Please include the official source URLs, required enrollment and sandbox access, supported operations, and any differences between published specifications. Keep aggregator integrations clearly identified as aggregators.

## Development

- Use Node.js 20 or newer and Bun.
- Install dependencies with `npm ci`.
- Run `npm run verify` before submitting changes. This typechecks, builds ESM and CommonJS, checks NodeNext declarations for both module systems, runs Bun tests, checks Node and Bun exports, and inspects the npm tarball.
- Keep tests deterministic and credential-free. Do not commit merchant credentials, private keys, customer data, or real transaction records.
- Update `docs/providers.md`, `docs/provider-capabilities.md`, `README.md`, and `ROADMAP.md` when provider support or its limitations change.

Represent money as integer paisa. Verify payments server-to-server before fulfillment. Keep callback parsing separate from proof of payment, and preserve any state needed for stateless verification in serializable `providerData`.

## Provider adapter expectations

An adapter should document its official flow, environment configuration, required credentials, amount rules, response normalization, and capability limits. Add request/response fixture tests for each implemented operation. Never guess private endpoints or claim live or sandbox validation based only on mocked tests.

## Releasing

The package is pre-1.0; APIs may change between minor releases and those changes must be listed in `CHANGELOG.md`.

For the first release, an npm package owner must authenticate interactively, run `npm run verify`, and publish the initial version with `npm publish --access public`. This bootstrap is needed because npm trusted publishers can only be configured after the package exists. Then, on the package's npm settings page, add a GitHub Actions trusted publisher with:

- GitHub owner: `birajrai`
- Repository: `nepali-payment-gateway`
- Workflow filename: `publish.yml`
- Permission: allow `npm publish`

For each later release, update the package version and changelog together, run `npm run verify`, and push a matching `v<version>` tag. The publish workflow validates the tag, adds repository metadata, reruns verification, and publishes through npm's GitHub OIDC trusted publishing with provenance; it does not use a long-lived npm token.
