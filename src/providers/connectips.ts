import { createPrivateKey, createSign } from "node:crypto";
import { GatewayError, type CreatePaymentInput, type Payment, type PaymentProvider, type ProviderOptions } from "../index";
import { normalizeHttpsBaseUrl } from "../utils/url";

export interface ConnectIpsOptions extends ProviderOptions {
 merchantId: string; appId: string; appName: string; password: string;
 privateKey: string | Buffer; privateKeyPassphrase?: string;
 environment?: "sandbox" | "production"; baseUrl?: string;
 successUrl: string; failureUrl: string;
 remarks?: (input: CreatePaymentInput) => string;
 particulars?: (input: CreatePaymentInput) => string;
 referenceId?: (input: CreatePaymentInput) => string;
}
interface ValidationResponse { merchantId: number | string; appId: string; referenceId: string; txnAmt: number | string; status: string; statusDesc?: string; }
const DATE_FORMATTER = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kathmandu", day: "2-digit", month: "2-digit", year: "numeric" });

export class ConnectIpsProvider implements PaymentProvider {
 readonly name = "connectips";
 readonly capabilities = ["createPayment", "verifyPayment", "getPayment"] as const;
 private readonly baseUrl: string;
 private readonly fetcher: typeof fetch;
 private readonly timeoutMs: number;
 private readonly key: ReturnType<typeof createPrivateKey>;
 constructor(private readonly options: ConnectIpsOptions) {
  if (!options.merchantId || !options.appId || !options.appName || !options.password || !options.privateKey || !options.successUrl || !options.failureUrl) throw new TypeError("connectIPS requires merchantId, appId, appName, password, privateKey, successUrl, and failureUrl");
  this.baseUrl = normalizeHttpsBaseUrl(options.baseUrl ?? (options.environment === "production" ? "https://gateway.connectips.com" : "https://uat.connectips.com"), this.name);
  this.fetcher = (options.fetch ?? globalThis.fetch).bind(globalThis); this.timeoutMs = options.timeoutMs ?? 15_000;
  try { this.key = createPrivateKey({ key: options.privateKey, passphrase: options.privateKeyPassphrase }); } catch (cause) { throw new GatewayError("Invalid connectIPS private key; provide PEM key material supported by Node crypto", "INVALID_PRIVATE_KEY", this.name, { cause }); }
 }
 async createPayment(input: CreatePaymentInput): Promise<Payment> {
  if (input.amount > 2_000_000_000) throw new GatewayError("connectIPS amount exceeds its documented 20 digit field limit in paisa", "INVALID_AMOUNT", this.name);
  const txnDate = DATE_FORMATTER.format(new Date()).replaceAll("/", "-");
  const txnId = input.orderId; if (!txnId || txnId.length > 20) throw new GatewayError("connectIPS TXNID must be 1 to 20 characters", "INVALID_REFERENCE", this.name);
  const referenceId = this.options.referenceId?.(input) ?? txnId;
  const fields: Record<string, string> = { MERCHANTID: this.options.merchantId, APPID: this.options.appId, APPNAME: this.options.appName, TXNID: txnId, TXNDATE: txnDate, TXNCRNCY: "NPR", TXNAMT: String(input.amount), REFERENCEID: referenceId, REMARKS: this.options.remarks?.(input) ?? "Payment", PARTICULARS: this.options.particulars?.(input) ?? input.orderId };
  fields.TOKEN = this.sign(`${Object.entries(fields).map(([key,value]) => `${key}=${value}`).join(",")},TOKEN=TOKEN`);
  return { provider: this.name, merchantReference: txnId, amount: input.amount, currency: "NPR", status: "pending", checkout: { type: "form", method: "POST", url: `${this.baseUrl}/connectipswebgw/loginpage`, fields }, providerData: { transactionAmount: input.amount, referenceId }, raw: { txnDate, referenceId } };
 }
 verifyPayment(reference: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> { return this.getPayment(reference, providerData); }
 async getPayment(reference: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> {
  if (!providerData) throw new GatewayError("connectIPS verification requires persisted transactionAmount in Payment.providerData", "MISSING_PROVIDER_DATA", this.name); const amount = providerData.transactionAmount; if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0) throw new GatewayError("connectIPS verification requires persisted transactionAmount in Payment.providerData", "MISSING_PROVIDER_DATA", this.name);
  const ref = typeof providerData.referenceId === "string" ? providerData.referenceId : reference;
  const message = `MERCHANTID=${this.options.merchantId},APPID=${this.options.appId},REFERENCEID=${ref},TXNAMT=${amount}`;
  const body = { merchantId: Number(this.options.merchantId), appId: this.options.appId, referenceId: ref, txnAmt: amount, token: this.sign(message) };
  let response: Response;
  try { response = await this.fetcher(`${this.baseUrl}/connectipswebws/api/creditor/validatetxn`, { method: "POST", headers: { Authorization: `Basic ${Buffer.from(`${this.options.appId}:${this.options.password}`).toString("base64")}`, "Content-Type": "application/json" }, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(this.timeoutMs) }); }
  catch (cause) { throw new GatewayError("connectIPS validation request failed", "NETWORK_ERROR", this.name, { cause }); }
  let data: ValidationResponse; try { data = await response.json() as ValidationResponse; } catch (cause) { throw new GatewayError("connectIPS returned invalid validation JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
  if (!response.ok) throw new GatewayError(`connectIPS validation request failed (${response.status})`, "PROVIDER_API_ERROR", this.name);
  if (String(data.merchantId) !== this.options.merchantId || data.appId !== this.options.appId || data.referenceId !== ref || Number(data.txnAmt) !== amount) throw new GatewayError("connectIPS validation response does not match requested transaction", "PAYMENT_MISMATCH", this.name);
  const status = data.status.toUpperCase() === "SUCCESS" ? "completed" : data.status.toUpperCase() === "ERROR" ? "pending" : "failed";
  return { provider: this.name, merchantReference: reference, providerReference: ref, amount, currency: "NPR", status, providerData: { transactionAmount: amount, referenceId: ref }, raw: data };
 }
 private sign(message: string): string { const signer = createSign("RSA-SHA256"); signer.update(message); signer.end(); return signer.sign(this.key, "base64"); }
}
