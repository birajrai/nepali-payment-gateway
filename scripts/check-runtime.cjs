const assert = require("node:assert/strict");
const pkg = require("../package.json");
const cjs = require("..");
assert.equal(typeof cjs.createGateway, "function");
assert.equal(typeof cjs.KhaltiProvider, "function");
assert.equal(typeof cjs.EsewaProvider, "function");
assert.equal(typeof cjs.HamroPayProvider, "function");
(async () => {
  const esm = await import("../dist/index.js");
  assert.equal(typeof esm.createGateway, "function");
  assert.equal(typeof esm.ConnectIpsProvider, "function");
  assert.equal(typeof esm.HamroPayProvider, "function");
  const gateway = esm.createGateway([new esm.KhaltiProvider({ secretKey: "runtime-check" })]);
  assert.deepEqual(gateway.providerNames, ["khalti"]);
  console.log(`Runtime exports OK for ${pkg.name} ESM and CommonJS`);
})().catch((error) => { console.error(error); process.exitCode = 1; });
