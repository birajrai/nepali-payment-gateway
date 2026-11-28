import { afterEach, describe, expect, test } from "bun:test";
import { createSign, createVerify, generateKeyPairSync } from "node:crypto";
import { NepalPayQrProvider } from "../src/providers/nepalpay-qr";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
let response: unknown;
let request: { url: string; init: RequestInit } | undefined;
const requests: Array<{ url: string; init: RequestInit }> = [];
const fetcher: typeof fetch = async (input, init) => {
  request = { url: String(input), init: init! }; requests.push(request);
  if (request.url.endsWith("/oauth/token")) {
    const form = new URLSearchParams(String(init?.body));
    return new Response(JSON.stringify(form.get("grant_type") === "password" ? { refresh_token: "refresh-1", access_token: "discard-this" } : { access_token: "access-1", refresh_token: "refresh-1", expires_in: 300 }), { status: 200 });
  }
  return new Response(JSON.stringify(response), { status: 200 });
};
const opts = { merchantId: "MER123", acquirerId: "ACQ001", merchantName: "Example Shop", merchantCategoryCode: "5411", username: "user", password: "secret", privateKey: privatePem, callbackPublicKey: publicKey, merchantCity: "Kathmandu", storeLabel: "Online", baseUrl: "https://nchl.test", oauthClientId: "client", oauthClientSecret: "client-secret", oauthUsername: "npi-user", oauthPassword: "npi-password", fetch: fetcher };

afterEach(() => { request = undefined; requests.length = 0; });

describe("NEPALPAY QR adapter", () => {
  test("creates a signed dynamic QR and returns a QR checkout action", async () => {
    response = { responseCode: "000", responseStatus: "SUCCESS", data: { validationTraceId: "trace-1", qrString: "000201..." } };
    const provider = new NepalPayQrProvider(opts);
    const payment = await provider.createPayment({ amount: 1250, orderId: "order-1", returnUrl: "https://shop.test/return" }, { billNumber: "order-1" });
    expect(payment.checkout).toEqual({ type: "qr", format: "text", data: "000201..." });
    expect(payment.providerData).toMatchObject({ validationTraceId: "trace-1", expectedAmount: 1250, billNumber: "order-1" });
    const body = JSON.parse(String(request?.init.body));
    expect(body.transactionAmount).toBe("12.50");
    const tokenSource = "ACQ001, MER123, 5411, 524, 12.50, order-1, ";
    const verifier = createVerify("RSA-SHA256"); verifier.update(tokenSource); verifier.end();
    expect(verifier.verify(publicKey, body.token, "base64")).toBe(true);
    expect(request?.init.headers).toMatchObject({ Authorization: `Basic ${Buffer.from("user:secret").toString("base64")}` });
    response = { responseCode: "000", responseStatus: "SUCCESS", data: { validationTraceId: "trace-2", qrImage: "iVBORw0KGgo=" } };
    const imagePayment = await provider.createPayment({ amount: 1250, orderId: "order-2", returnUrl: "https://shop.test/return" }, { qrImage: true });
    expect(imagePayment.checkout).toEqual({ type: "qr", format: "image/png", data: "iVBORw0KGgo=" });
    expect(JSON.parse(String(request?.init.body)).qrImage).toBe(true);
  });

  test("does not treat QR creation as a completed payment", async () => {
    response = { responseCode: "000", responseStatus: "SUCCESS", data: { validationTraceId: "trace-1", qrString: "qr" } };
    const payment = await new NepalPayQrProvider(opts).createPayment({ amount: 1250, orderId: "order-1", returnUrl: "https://shop.test/return" });
    expect(payment.status).toBe("pending");
  });

  test("uses the signed callback only for correlation and verifies payment through the authenticated report", async () => {
    const provider = new NepalPayQrProvider(opts);
    const fields = { merchantBillNo: "order-1", merchantId: "MER123", merchantName: "Example Shop", paymentRef: "pay-1", channel: "MOB", payerMobile: "9800000000", sessionNo: "session-1", status: "SUCCESS" as const, txnDate: "2026-11-28", txnAmount: 12.5, chargeAmt: 0, validationTraceId: "trace-1", statusDesc: "SUCCESS" };
    const signer = createSign("RSA-SHA256"); signer.update("order-1,MER123,Example Shop,pay-1,MOB,9800000000,session-1"); signer.end();
    const callback = { ...fields, signature: signer.sign(privateKey, "base64") };
    response = { responseCode: "200", responseMessage: "SUCCESS", responseBody: [{ tranType: "PMT", instructionId: "order-1", merchantBillNo: "order-1", merchantId: "MER123", merchantName: "Example Shop", acquirerId: "ACQ001", amount: 12.5, debitStatus: "000", creditStatus: "DEFER", nQrTxnId: "txn-1" }] };
    const payment = await provider.verifyCallback(callback, { expectedAmount: 1250, validationTraceId: "trace-1", billNumber: "order-1" });
    expect(payment.status).toBe("completed");
    expect(payment.amount).toBe(1250);
    const signedResponse = provider.signCallbackResponse({ txnDate: fields.txnDate, status: "SUCCESS", message: "TRANSACTION SUCCESSFUL", merchantBillNo: "order-1", paymentRef: "pay-1" });
    const responseVerifier = createVerify("RSA-SHA256"); responseVerifier.update("2026-11-28,SUCCESS,TRANSACTION SUCCESSFUL,order-1,pay-1"); responseVerifier.end();
    expect(responseVerifier.verify(publicKey, signedResponse.signature, "base64")).toBe(true);
    await expect(provider.verifyCallback({ ...callback, merchantBillNo: "other" }, { expectedAmount: 1250, validationTraceId: "trace-1", billNumber: "order-1" })).rejects.toThrow("signature");
    // These fields are not in NCHL's documented request-signature string; server report remains authoritative.
    const forgedUnsignedFields = await provider.verifyCallback({ ...callback, status: "FAILED", txnAmount: 999 }, { expectedAmount: 1250, validationTraceId: "trace-1", billNumber: "order-1" });
    expect(forgedUnsignedFields.status).toBe("completed");
  });

  test("uses only final payment report records and rejects ambiguous attempts", async () => {
    response = { responseCode: "200", responseMessage: "SUCCESS", responseBody: [{ tranType: "PMT", instructionId: "order-1", merchantBillNo: "order-1", amount: 12.5, debitStatus: "000", creditStatus: "DEFER", nQrTxnId: "txn-1" }] };
    const provider = new NepalPayQrProvider(opts);
    const payment = await provider.verifyPayment("order-1", { expectedAmount: 1250, validationTraceId: "trace-1", billNumber: "order-1" });
    expect(payment.status).toBe("completed");
    expect(requests.map(item => item.url)).toEqual(["https://nchl.test/oauth/token", "https://nchl.test/oauth/token", "https://nchl.test/nQR/v1/merchanttxnreport"]);
    expect(requests[0]?.init.headers).toMatchObject({ Authorization: `Basic ${Buffer.from("client:client-secret").toString("base64")}` });
    expect(requests[2]?.init.headers).toMatchObject({ Authorization: "Bearer access-1" });
    response = { responseCode: "200", responseMessage: "SUCCESS", responseBody: [
      { tranType: "PMT", instructionId: "order-1", merchantBillNo: "order-1", amount: 12.5, debitStatus: "000", creditStatus: "DEFER", nQrTxnId: "txn-1" },
      { tranType: "PMT", instructionId: "order-1", merchantBillNo: "order-1", amount: 12.5, debitStatus: "000", creditStatus: "000", nQrTxnId: "txn-2" },
    ] };
    await expect(provider.verifyPayment("order-1", { expectedAmount: 1250, validationTraceId: "trace-1", billNumber: "order-1" })).rejects.toThrow("multiple final");
    expect(requests).toHaveLength(4); // Password grant, refresh grant, then two reports; access token is reused.
    response = { responseCode: "200", responseMessage: "SUCCESS", responseBody: [{ tranType: "PMT", instructionId: "order-1", merchantBillNo: "order-1", amount: 12.5, debitStatus: "000", creditStatus: "999", nQrTxnId: "txn-3" }] };
    expect((await provider.verifyPayment("order-1", { expectedAmount: 1250, validationTraceId: "trace-1", billNumber: "order-1" })).status).toBe("pending");
  });

  test("requires NPI OAuth credentials for report verification", async () => {
    const provider = new NepalPayQrProvider({ ...opts, oauthClientId: undefined, oauthClientSecret: undefined, oauthUsername: undefined, oauthPassword: undefined });
    await expect(provider.verifyPayment("order-1", { expectedAmount: 1250, validationTraceId: "trace-1", billNumber: "order-1" })).rejects.toThrow("OAuth");
  });
});
