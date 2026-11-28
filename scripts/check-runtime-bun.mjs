import assert from "node:assert/strict";
import { createGateway, ApinepalProvider, KhaltiProvider, EsewaProvider, ConnectIpsProvider, CellpayUpgProvider, HamroPayProvider, PaymentsnpProvider, NcashProvider, NepalPayQrProvider } from "../dist/index.js";

assert.equal(typeof createGateway, "function");
assert.equal(typeof KhaltiProvider, "function");
assert.equal(typeof EsewaProvider, "function");
assert.equal(typeof ConnectIpsProvider, "function");
assert.equal(typeof CellpayUpgProvider, "function");
assert.equal(typeof HamroPayProvider, "function");
assert.equal(typeof PaymentsnpProvider, "function");
assert.equal(typeof NcashProvider, "function");
assert.equal(typeof ApinepalProvider, "function");
assert.equal(typeof NepalPayQrProvider, "function");

const gateway = createGateway([new KhaltiProvider({ secretKey: "runtime-check" })]);
assert.deepEqual(gateway.providerNames, ["khalti"]);
console.log("Runtime exports OK for Bun ESM");
