import { GatewayError, type CreatePaymentInput, type Payment, type PaymentProvider, type ProviderOptions, type PaymentStatus, type RefundOptions } from "../index";
import { assertHttpsUrl, normalizeHttpsBaseUrl } from "../utils/url";

export interface KhaltiOptions extends ProviderOptions { secretKey: string; environment?: "sandbox" | "production"; baseUrl?: string; purchaseOrderName?: (input: CreatePaymentInput) => string; }
interface KhaltiInit { pidx: string; payment_url: string; }
interface KhaltiLookup { pidx: string; total_amount: number; status: string; transaction_id: string | null; refunded: boolean; }
export type KhaltiBankingMode = "EBANKING" | "MOBILE_BANKING";
export interface KhaltiBank { idx: string; name: string; short_name: string; [key: string]: unknown; }
export interface KhaltiTransactionRecord {
 idx: string;
 type: { idx: string; name: string };
 state: { idx: string; name: string; template?: string };
 amount: number;
 fee_amount: number;
 refunded: boolean;
 created_on: string;
 [key: string]: unknown;
}
export interface KhaltiTransactionPage {
 total_pages: number;
 total_records: number;
 next: string | null;
 previous: string | null;
 record_range: number[];
 current_page: number;
 records: KhaltiTransactionRecord[];
}

export class KhaltiProvider implements PaymentProvider {
 readonly name = "khalti";
 readonly capabilities = ["createPayment", "verifyPayment", "getPayment", "refund", "reconciliation"] as const;
 private readonly baseUrl: string;
 private readonly fetcher: typeof fetch;
 private readonly timeoutMs: number;
 constructor(private readonly options: KhaltiOptions) {
  if (!options.secretKey) throw new TypeError("Khalti secretKey is required");
  this.baseUrl = normalizeHttpsBaseUrl(options.baseUrl ?? (options.environment === "production" ? "https://khalti.com/api/v2" : "https://dev.khalti.com/api/v2"), this.name);
  this.fetcher = (options.fetch ?? globalThis.fetch).bind(globalThis);
  this.timeoutMs = options.timeoutMs ?? 15_000;
 }
 createPayment(input: CreatePaymentInput): Promise<Payment> { return this.create(input); }
 createBankPayment(input: CreatePaymentInput, banking: { bank: string; mode: KhaltiBankingMode }): Promise<Payment> { return this.create(input, banking); }
 private async create(input: CreatePaymentInput, banking?: { bank: string; mode: KhaltiBankingMode }): Promise<Payment> {
  if (input.amount < 1000) throw new GatewayError("Khalti requires amount to be at least 1000 paisa (NPR 10)", "INVALID_AMOUNT", this.name);
  if (!input.websiteUrl) throw new GatewayError("Khalti requires websiteUrl", "MISSING_WEBSITE_URL", this.name);
  const body = { return_url: input.returnUrl, website_url: input.websiteUrl, amount: input.amount, purchase_order_id: input.orderId, purchase_order_name: this.options.purchaseOrderName?.(input) ?? input.orderId, ...(banking ? { bank: banking.bank, modes: [banking.mode] } : {}), ...(input.customer ? { customer_info: { name: input.customer.name, email: input.customer.email, phone: input.customer.phone } } : {}) };
  const data = await this.request<KhaltiInit>("/epayment/initiate/", body);
  if (!data.pidx || !data.payment_url) throw new GatewayError("Khalti returned an incomplete initiation response", "INVALID_PROVIDER_RESPONSE", this.name);
  try { assertHttpsUrl(data.payment_url, this.name, "checkout URL"); }
  catch (cause) { throw new GatewayError("Khalti returned an insecure checkout URL", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
  return { provider: this.name, merchantReference: input.orderId, providerReference: data.pidx, amount: input.amount, currency: "NPR", status: "pending", checkout: { type: "redirect", url: data.payment_url }, raw: data };
 }
 async getBanks(mode: "ebanking" | "mobilecheckout" = "ebanking"): Promise<KhaltiBank[]> {
  const response = await this.fetcher(`${this.baseUrl.replace(/\/api\/v2$/, "")}/api/v5/bank/?payment_type=${mode}`, { method: "GET", redirect: "error", signal: AbortSignal.timeout(this.timeoutMs) });
  if (!response.ok) throw new GatewayError(`Khalti bank list request failed (${response.status})`, "PROVIDER_API_ERROR", this.name);
  const data = await response.json() as { records?: KhaltiBank[] }; if (!Array.isArray(data.records)) throw new GatewayError("Khalti returned an invalid bank list", "INVALID_PROVIDER_RESPONSE", this.name); return data.records;
 }
 /** Fetch a merchant transaction page. Pass the page's `next` or `previous` URL to continue. */
 async listTransactions(pageUrl?: string): Promise<KhaltiTransactionPage> {
  const endpoint = `${this.baseUrl}/merchant-transaction/`;
  let url = endpoint;
  if (pageUrl) {
   try {
    const candidate = new URL(pageUrl, endpoint);
    const base = new URL(endpoint);
    if (candidate.origin !== base.origin || candidate.pathname !== base.pathname) throw new Error("untrusted pagination URL");
    url = candidate.toString();
   } catch (cause) {
    throw new GatewayError("Khalti pagination URL must point to the merchant transaction endpoint", "INVALID_PAGINATION_URL", this.name, { cause });
   }
  }
  let response: Response;
  try { response = await this.fetcher(url, { method: "GET", headers: { Authorization: `Key ${this.options.secretKey}` }, redirect: "error", signal: AbortSignal.timeout(this.timeoutMs) }); }
  catch (cause) { throw new GatewayError("Khalti transaction list request failed", "NETWORK_ERROR", this.name, { cause }); }
  let data: any;
  try { data = await response.json(); } catch (cause) { throw new GatewayError("Khalti returned invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
  if (!response.ok) throw new GatewayError(`Khalti transaction list request failed (${response.status})${typeof data?.detail === "string" ? `: ${data.detail}` : ""}`, "PROVIDER_API_ERROR", this.name);
  if (!Array.isArray(data.records) || typeof data.current_page !== "number" || typeof data.total_pages !== "number") throw new GatewayError("Khalti returned an invalid transaction page", "INVALID_PROVIDER_RESPONSE", this.name);
  return data as KhaltiTransactionPage;
 }
 verifyPayment(reference: string): Promise<Payment> { return this.getPayment(reference); }
 async getPayment(reference: string): Promise<Payment> {
  const data = await this.request<KhaltiLookup>("/epayment/lookup/", { pidx: reference });
  const status = normalizeStatus(data.status, data.refunded);
  return { provider: this.name, merchantReference: reference, providerReference: data.transaction_id ?? data.pidx, amount: data.total_amount, currency: "NPR", status, raw: data };
 }
 async refund(reference: string, options: RefundOptions = {}): Promise<Payment> {
  const amount = options.amount;
  if (amount !== undefined && (!Number.isSafeInteger(amount) || amount <= 0)) throw new GatewayError("Refund amount must be a positive integer number of paisa", "INVALID_AMOUNT", this.name);
  const body: Record<string, string | number> = {};
  if (amount !== undefined) body.amount = amount;
  if (options.mobile) body.mobile = options.mobile;
  const data = await this.request<{ detail?: string }>(`/merchant-transaction/${encodeURIComponent(reference)}/refund/`, body);
  return { provider: this.name, merchantReference: reference, providerReference: reference, amount: amount ?? 0, currency: "NPR", status: "refunded", raw: data };
 }
 private async request<T>(path: string, body: unknown): Promise<T> {
  let response: Response;
  try { response = await this.fetcher(`${this.baseUrl}${path}`, { method: "POST", headers: { Authorization: `Key ${this.options.secretKey}`, "Content-Type": "application/json" }, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(this.timeoutMs) }); }
  catch (cause) { throw new GatewayError("Khalti request failed", "NETWORK_ERROR", this.name, { cause }); }
  let data: any; try { data = await response.json(); } catch (cause) { throw new GatewayError("Khalti returned invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
  if (!response.ok) throw new GatewayError(`Khalti API request failed (${response.status})${typeof data?.detail === "string" ? `: ${data.detail}` : ""}`, "PROVIDER_API_ERROR", this.name);
  return data as T;
 }
}
function normalizeStatus(status: string, refunded: boolean): PaymentStatus {
 if (refunded || status.toLowerCase() === "refunded") return "refunded";
 switch (status.toLowerCase()) { case "completed": return "completed"; case "pending": case "initiated": return "pending"; case "expired": return "expired"; case "user canceled": case "cancelled": case "canceled": return "cancelled"; case "failed": return "failed"; case "partially refunded": return "partially_refunded"; default: return "pending"; }
}
