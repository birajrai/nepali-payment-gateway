import { createHmac } from "node:crypto";
import { GatewayError, type CreatePaymentInput, type Payment, type PaymentProvider, type ProviderOptions } from "../index";
import { normalizeHttpsBaseUrl } from "../utils/url";

export type CellpaySignatureMode = "sha256-values" | "sha512-values" | "sha512-canonical-json";
export interface CellpayUpgOptions extends ProviderOptions {
 merchantId: string; merchantName: string; secretKey: string; baseUrl: string;
 signatureMode: CellpaySignatureMode;
 paymentMethod: string;
 description?: (input: CreatePaymentInput) => string;
 merchantCustomerName?: (input: CreatePaymentInput) => string;
 merchantCustomerPhoneNumber?: (input: CreatePaymentInput) => string | undefined;
}
interface Envelope<T> { status: number; message?: string; data: T; }
interface CellpayStatus { paymentMethod?: string; totalAmount: number; orderId: string; merchantTxnId: string; transactionStatus: string; }

export class CellpayUpgProvider implements PaymentProvider {
 readonly name = "cellpay-upg";
 readonly capabilities = ["createPayment", "verifyPayment", "getPayment"] as const;
 private readonly fetcher: typeof fetch; private readonly timeoutMs: number; private readonly baseUrl: string;
 constructor(private readonly options: CellpayUpgOptions) {
  if (!options.merchantId || !options.merchantName || !options.secretKey || !options.baseUrl || !options.signatureMode || !options.paymentMethod) throw new TypeError("CellPay UPG requires merchantId, merchantName, secretKey, baseUrl, signatureMode, and paymentMethod");
  this.baseUrl = normalizeHttpsBaseUrl(options.baseUrl, this.name);
  this.fetcher = (options.fetch ?? globalThis.fetch).bind(globalThis); this.timeoutMs = options.timeoutMs ?? 15_000;
 }
 async getPaymentMethods(): Promise<unknown[]> { const data = await this.requestJson<Envelope<unknown[]>>("GET", `/upg/payment-methods/${encodeURIComponent(this.options.merchantId)}`); if (data.status !== 1 || !Array.isArray(data.data)) throw new GatewayError(data.message ?? "CellPay payment methods request failed", "PROVIDER_API_ERROR", this.name); return data.data; }
 async createPayment(input: CreatePaymentInput): Promise<Payment> {
  const phone = this.options.merchantCustomerPhoneNumber?.(input) ?? input.customer?.phone;
  if (!phone || !/^\d{10}$/.test(phone)) throw new GatewayError("CellPay checkout requires a 10-digit merchant customer phone number", "VALIDATION_ERROR", this.name);
  const fields: Record<string, string> = { merchantId: this.options.merchantId, orderId: input.orderId, merchantName: this.options.merchantName, amount: formatNpr(input.amount), paymentMethod: this.options.paymentMethod, description: this.options.description?.(input) ?? `Payment for ${input.orderId}`, merchantCustomerName: this.options.merchantCustomerName?.(input) ?? input.customer?.name ?? "Customer", merchantCustomerPhoneNumber: phone };
  fields.signature = signature(fields, this.options.secretKey, this.options.signatureMode);
  const form = new FormData(); for (const [key, value] of Object.entries(fields)) form.set(key, value);
  let response: Response; try { response = await this.fetcher(`${this.baseUrl}/upg/checkout`, { method: "POST", body: form, redirect: "error", signal: AbortSignal.timeout(this.timeoutMs) }); } catch (cause) { throw new GatewayError("CellPay checkout request failed", "NETWORK_ERROR", this.name, { cause }); }
  const html = await response.text(); if (!response.ok) throw new GatewayError(`CellPay checkout failed (${response.status})`, "PROVIDER_API_ERROR", this.name);
  return { provider: this.name, merchantReference: input.orderId, amount: input.amount, currency: "NPR", status: "pending", checkout: { type: "html", html }, providerData: { orderId: input.orderId, amount: input.amount }, raw: { status: response.status } };
 }
 verifyPayment(reference: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> { return this.getPayment(reference, providerData); }
 async getPayment(transactionId: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> {
  const orderId = typeof providerData?.orderId === "string" ? providerData.orderId : undefined; const amount = providerData?.amount;
  if (!orderId || typeof amount !== "number") throw new GatewayError("CellPay status check requires persisted orderId and amount in providerData plus callback transaction_id", "MISSING_PROVIDER_DATA", this.name);
  const result = await this.requestJson<Envelope<CellpayStatus>>("GET", `/upg/check-status/${encodeURIComponent(transactionId)}`);
  if (result.status !== 1 || !result.data) throw new GatewayError(result.message ?? "CellPay status check failed", "PROVIDER_API_ERROR", this.name);
  const d = result.data; if (d.orderId !== orderId || Math.round(d.totalAmount * 100) !== amount || d.merchantTxnId !== transactionId) throw new GatewayError("CellPay status response does not match requested payment", "PAYMENT_MISMATCH", this.name);
  return { provider: this.name, merchantReference: orderId, providerReference: transactionId, amount, currency: "NPR", status: normalize(d.transactionStatus), providerData: { orderId, amount }, raw: result };
 }
 private async requestJson<T>(method: string, path: string): Promise<T> { let response: Response; try { response = await this.fetcher(`${this.baseUrl}${path}`, { method, headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(this.timeoutMs) }); } catch (cause) { throw new GatewayError("CellPay API request failed", "NETWORK_ERROR", this.name, { cause }); } let data: T; try { data = await response.json() as T; } catch (cause) { throw new GatewayError("CellPay returned invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); } if (!response.ok) throw new GatewayError(`CellPay API request failed (${response.status})`, "PROVIDER_API_ERROR", this.name); return data; }
}
function signature(fields: Record<string, string>, secret: string, mode: CellpaySignatureMode): string { const data = Object.fromEntries(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b))); const joined = Object.values(data).join(""); if (mode === "sha256-values") return createHmac("sha256", secret).update(joined).digest("hex"); if (mode === "sha512-values") return createHmac("sha512", secret).update(joined).digest("hex"); return createHmac("sha512", secret).update(JSON.stringify(data)).digest("hex"); }
function formatNpr(paisa: number): string { return `${Math.floor(paisa / 100)}.${String(paisa % 100).padStart(2, "0")}`; }
function normalize(s: string): Payment["status"] { switch(s.toUpperCase()){case "SUCCESS":return "completed"; case "PENDING":return "pending"; case "CANCELLED":case "CANCELED":return "cancelled"; case "FAILED":return "failed"; default:return "pending";} }
