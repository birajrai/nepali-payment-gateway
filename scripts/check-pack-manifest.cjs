const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const pkg = require("../package.json");

const output = execFileSync("npm", ["pack", "--dry-run", "--json"], {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
});
const [manifest] = JSON.parse(output);
assert.ok(manifest, "npm pack must produce a manifest");
const packed = new Set(manifest.files.map(({ path }) => path));

const required = [
  "README.md",
  "LICENSE",
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "ROADMAP.md",
  "docs/api-contract.md",
  "docs/provider-capabilities.md",
  "docs/providers.md",
  "docs/releasing.md",
  ...Object.values(pkg.exports["."]).flatMap((condition) =>
    typeof condition === "string"
      ? [condition]
      : Object.values(condition).filter((value) => typeof value === "string"),
  ),
];

for (const file of required) {
  assert.ok(packed.has(file), `npm package is missing required file: ${file}`);
}

for (const file of packed) {
  assert.ok(!file.endsWith(".map"), `source map unexpectedly included: ${file}`);
}

console.log(`Package manifest OK: ${required.length} required files, ${manifest.entryCount} total files`);
