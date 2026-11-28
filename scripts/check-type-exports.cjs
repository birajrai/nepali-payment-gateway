const assert = require("node:assert/strict");
const path = require("node:path");
const ts = require("typescript");

const options = {
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  target: ts.ScriptTarget.ES2022,
};
const resolve = (fixture, mode) => {
  const containingFile = path.resolve("tests", fixture);
  const result = ts.resolveModuleName("nepali-payment-gateway", containingFile, options, ts.sys, undefined, undefined, mode).resolvedModule;
  assert.ok(result, `Could not resolve package from ${fixture}`);
  return path.basename(result.resolvedFileName);
};

assert.equal(resolve("package-exports.esm.mts", ts.ModuleKind.ESNext), "index.d.ts", "ESM consumers should use the ESM declarations");
assert.equal(resolve("package-exports.cjs.cts", ts.ModuleKind.CommonJS), "index.d.cts", "CommonJS consumers should use the CommonJS declarations");
console.log("Package declarations resolve for NodeNext ESM and CommonJS consumers");
