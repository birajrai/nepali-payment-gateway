# Release guide

The first public version is a prerelease (`0.1.0-beta.1`). Provider fixtures and hosted CI do not replace credentialed merchant UAT. Keep the `beta` dist-tag until supported adapters have been tested with merchant credentials and the remaining release gates in `ROADMAP.md` are met.

## One-time npm bootstrap

npm requires a package to exist before a trusted publisher can be configured. The first prerelease therefore needs an npm maintainer to publish it interactively:

1. Confirm that `nepali-payment-gateway` is available and that you control the npm account that will own it. A registry 404 alone is not proof that the name is claimable; verify while signed in.
2. Run `npm run verify` and `npm pack --dry-run` from the release commit.
3. Sign in with the maintainer account using npm's interactive login, then confirm `npm whoami` returns that account.
4. Publish the bootstrap prerelease from the repository root with `npm publish --access public --tag beta`. Complete any npm two-factor prompt.
5. In npmjs.com, open the package's **Settings → Trusted publishing** and add **GitHub Actions** with:
   - Owner: `birajrai`
   - Repository: `nepali-payment-gateway`
   - Workflow filename: `publish.yml`
   - Environment: none
   - Permission: allow `npm publish`
6. Configure and validate the first trusted publish soon after saving the relationship. npm says a new trusted publisher must complete its first successful publish within two days or the relationship expires. Remove any temporary publish token after trusted publishing works; this repository's release workflow uses OIDC and does not need an `NPM_TOKEN` secret.

The interactive bootstrap is the only release that cannot use this package's not-yet-configured trusted publisher. Later prereleases from the tagged GitHub workflow receive npm provenance automatically through OIDC. npm's current trusted-publishing requirements and setup are documented in [Trusted publishing for npm packages](https://docs.npmjs.com/trusted-publishers/) and [npm trust](https://docs.npmjs.com/cli/commands/npm-trust/).

## Publishing a subsequent version

1. Update `package.json` and `package-lock.json` together, add the release notes under the matching version in `CHANGELOG.md`, and update compatibility and known limitations in the README and provider matrix.
2. Run `npm run verify`, inspect `npm pack --dry-run`, and push the release commit to `main`. Wait for `Verify SDK` to pass on Node.js 20, 22, 24, and 26 with Bun.
3. Create and push the exact version tag. For example, after updating to `0.1.0-beta.2`:

   ```sh
   git tag v0.1.0-beta.2
   git push origin v0.1.0-beta.2
   ```

4. Watch the **Publish to npm** workflow and confirm the published version, dist-tag, and provenance on npm before announcing it.

The workflow rejects a tag that does not exactly match `package.json`. Prerelease versions publish under their prerelease identifier (`beta`, `alpha`, and so on); stable versions publish under `latest`. Do not use `latest` for a beta.

## Stable release gates

- Complete credentialed UAT for each provider the release calls supported, or clearly mark that adapter's test status as not run.
- Review and publish the provider-by-provider capabilities and onboarding limitations.
- Finish an independent security review and resolve any high-severity findings.
- Confirm the npm package metadata, public repository link, release tag, and provenance after publication.
