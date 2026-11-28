import { createHmac, timingSafeEqual } from "node:crypto";
import { GatewayError, type CreatePaymentInput, type Payment, type PaymentProvider, type ProviderOptions } from "../index";

export interface HamroPayOptions extends ProviderOptions {
  merchantId: string;
  clientId: string;
  clientApiKey: string;
  clientSecret: string;
  failureUrl: string;
  environment?: "sandbox" | "production";
  apiBaseUrl?: string;
  gatewayUrl?: string;
  webhookSecret?: string;
  amountForReference?: (reference: string) => number | undefined;
  remarks?: (input: CreatePaymentInput) => string;
  metadata?: (input: CreatePaymentInput) => Record<string, string> | undefined;
  productList?: (input: CreatePaymentInput) => HamroPayProduct[];
  clientCommissionConfig?: (input: CreatePaymentInput) => HamroPayCommissionConfig | undefined;
}

export interface HamroPayProduct {
  name: string;
  imageUrl: string;
  description: string;
  price: number;
  quantity: number;
}

export interface HamroPayCommissionConfig {
  commissionMerchantId: string;
  commissionAmount?: number;
  commissionPercentage?: number;
}

export interface HamroPayWebhook {
  merchantTxnId: string;
  merchantId: string;
  status: string;
  amount: number;
  metadata?: Record<string, string>;
}

interface SessionResponse { sessionId: string; merchantId: string; message?: string; code?: number; }
interface TransactionResponse {
  merchantTransactionId?: string;
  merchantTxnId?: string;
  trackingId?: string;
  status: string;
  amount: number | string;
  remarks?: string;
  message?: string;
}

const SANDBOX_API_URL = "https://uat-payclient.hamropatro.com";
const SANDBOX_GATEWAY_URL = "https://uat-checkout-pay.hamropatro.com/api/checkout";

export class HamroPayProvider implements PaymentProvider {
  readonly name = "hamropay";
  readonly capabilities = ["createPayment", "verifyPayment", "getPayment", "callbacks"] as const;
  private readonly apiBaseUrl: string;
  private readonly checkoutUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: HamroPayOptions) {
    for (const [name, value] of Object.entries({ merchantId: options.merchantId, clientId: options.clientId, clientApiKey: options.clientApiKey, clientSecret: options.clientSecret, failureUrl: options.failureUrl })) {
      if (!value) throw new TypeError(`Hamro Pay ${name} is required`);
    }
    const production = options.environment === "production";
    if (production && (!options.apiBaseUrl || !options.gatewayUrl)) {
      throw new TypeError("Hamro Pay production API and gateway URLs must be provided from merchant onboarding");
    }
    this.apiBaseUrl = (options.apiBaseUrl ?? SANDBOX_API_URL).replace(/\/$/, "");
    this.checkoutUrl = options.gatewayUrl ?? SANDBOX_GATEWAY_URL;
    assertSecureUrl(this.apiBaseUrl, "API base URL");
    assertSecureUrl(this.checkoutUrl, "gateway URL");
    assertSecureUrl(options.failureUrl, "failureUrl");
    this.fetcher = (options.fetch ?? globalThis.fetch).bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async createPayment(input: CreatePaymentInput): Promise<Payment> {
    validateOrder(input, this.name);
    const amount = input.amount;
    const remarks = this.options.remarks?.(input) ?? input.orderId;
    if (remarks.length > 250) throw new GatewayError("Hamro Pay remarks must be at most 250 characters", "VALIDATION_ERROR", this.name);
    const productList = this.options.productList?.(input);
    if (productList !== undefined) validateProductList(productList, this.name);
    const clientCommissionConfig = this.options.clientCommissionConfig?.(input);
    if (clientCommissionConfig !== undefined) validateCommission(clientCommissionConfig, this.name);
    const body = {
      merchantTxnId: input.orderId,
      merchantId: this.options.merchantId,
      transactionAmount: String(amount),
      failedRedirectionUrl: this.options.failureUrl,
      successRedirectionUrl: input.returnUrl,
      remarks,
      ...(input.customer?.phone ? { phone_number: input.customer.phone } : {}),
      ...metadataField(this.options.metadata?.(input)),
      ...(productList ? { productList } : {}),
      ...(clientCommissionConfig ? { clientCommissionConfig } : {})
    };
    const signature = this.sign([input.orderId, String(amount), this.options.merchantId, this.options.clientId, this.options.clientApiKey].join(","), this.options.clientSecret);
    const session = await this.request<SessionResponse>("/v1/checkout/sessionId", body, signature);
    if (!session.sessionId || session.merchantId !== this.options.merchantId) throw new GatewayError("Hamro Pay returned an incomplete or mismatched checkout session", "INVALID_PROVIDER_RESPONSE", this.name);
    const token = this.sign([session.merchantId, input.orderId, session.sessionId, String(amount), this.options.clientId, this.options.clientApiKey].join(","), this.options.clientSecret);
    const fields: Record<string, string> = {
      merchant_id: session.merchantId,
      session_id: session.sessionId,
      token,
      merchant_transaction_id: input.orderId,
      remarks
    };
    if (input.customer?.phone) fields.phone_number = input.customer.phone;
    return {
      provider: this.name,
      merchantReference: input.orderId,
      providerReference: session.sessionId,
      amount,
      currency: "NPR",
      status: "pending",
      checkout: { type: "form", method: "POST", url: this.checkoutUrl, fields },
      providerData: { expectedAmount: amount },
      raw: session
    };
  }

  verifyPayment(reference: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> {
    return this.getPayment(reference, providerData);
  }

  async getPayment(reference: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> {
    const expectedAmount = typeof providerData?.expectedAmount === "number"
      ? providerData.expectedAmount
      : this.options.amountForReference?.(reference);
    if (expectedAmount === undefined || !Number.isSafeInteger(expectedAmount) || expectedAmount <= 0) {
      throw new GatewayError("Hamro Pay verification needs expectedAmount from persisted Payment.providerData or amountForReference", "MISSING_EXPECTED_AMOUNT", this.name);
    }
    const body = { merchantId: this.options.merchantId, merchantTxnId: reference };
    const signature = this.sign([reference, this.options.merchantId, this.options.clientId, this.options.clientApiKey].join(","), this.options.clientSecret);
    const data = await this.request<TransactionResponse>("/v1/checkout/transaction", body, signature);
    if (typeof data.status !== "string" || (typeof data.amount !== "number" && typeof data.amount !== "string")) {
      throw new GatewayError("Hamro Pay returned an invalid transaction response", "INVALID_PROVIDER_RESPONSE", this.name);
    }
    const merchantReference = data.merchantTransactionId ?? data.merchantTxnId;
    const status = normalizeStatus(data.status);
    const reportedAmount = amountInPaisa(data.amount);
    if (!Number.isSafeInteger(reportedAmount)) throw new GatewayError("Hamro Pay returned an invalid transaction amount", "INVALID_PROVIDER_RESPONSE", this.name);
    const amount = status === "completed" ? reportedAmount : expectedAmount;
    if (merchantReference !== reference || amount !== expectedAmount) {
      throw new GatewayError("Hamro Pay transaction response does not match the requested payment", "PAYMENT_MISMATCH", this.name);
    }
    return {
      provider: this.name,
      merchantReference,
      providerReference: data.trackingId || undefined,
      amount,
      currency: "NPR",
      status,
      providerData: { expectedAmount },
      raw: data
    };
  }

  verifyWebhook(payload: HamroPayWebhook, signature: string): boolean {
    const secret = this.options.webhookSecret;
    if (!secret || typeof signature !== "string" || !payload || payload.merchantId !== this.options.merchantId || typeof payload.merchantTxnId !== "string" || !payload.merchantTxnId || typeof payload.status !== "string" || !payload.status || typeof payload.amount !== "number" || !Number.isFinite(payload.amount)) return false;
    const actual = Buffer.from(signature);
    const candidates = new Set([String(payload.amount), payload.amount.toFixed(2), `${payload.amount}.0`]);
    let valid = false;
    for (const amount of candidates) {
      const expected = Buffer.from(this.sign([payload.merchantTxnId, payload.merchantId, payload.status, amount].join(","), secret));
      if (expected.length === actual.length && timingSafeEqual(expected, actual)) valid = true;
    }
    return valid;
  }

  private sign(message: string, secret: string): string {
    return createHmac("sha512", secret).update(message, "utf8").digest("base64");
  }

  private async request<T>(path: string, body: unknown, signature: string): Promise<T> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.apiBaseUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", "Client-Id": this.options.clientId, "Client-API-Key": this.options.clientApiKey, Signature: signature, Connection: "close" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (cause) {
      throw new GatewayError("Hamro Pay request failed", "NETWORK_ERROR", this.name, { cause });
    }
    let data: any;
    try { data = await response.json(); }
    catch (cause) { throw new GatewayError("Hamro Pay returned invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    if (!response.ok || (typeof data?.code === "number" && data.code !== 0)) {
      throw new GatewayError(`Hamro Pay API request failed (${response.status})${typeof data?.message === "string" ? `: ${data.message}` : ""}`, "PROVIDER_API_ERROR", this.name);
    }
    return data as T;
  }
}

function validateOrder(input: CreatePaymentInput, provider: string): void {
  if (!Number.isSafeInteger(input.amount) || input.amount < 1_000 || input.amount > 5_000_000) {
    throw new GatewayError("Hamro Pay amount must be between 1000 and 5000000 paisa", "INVALID_AMOUNT", provider);
  }
  if (!input.orderId || input.orderId.length > 25) throw new GatewayError("Hamro Pay merchant transaction ID must be 1 to 25 characters", "INVALID_REFERENCE", provider);
  try { assertSecureUrl(input.returnUrl, "returnUrl"); }
  catch {
    throw new GatewayError("Hamro Pay requires a valid HTTPS returnUrl (localhost is allowed for development)", "INVALID_URL", provider);
  }
}

function assertSecureUrl(value: string, name: string): void {
  const url = new URL(value);
  const secure = url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "localhost");
  if (!secure || url.username || url.password) throw new TypeError(`Hamro Pay ${name} must use HTTPS (localhost is allowed for development)`);
}

function metadataField(metadata: Record<string, string> | undefined): Record<string, Record<string, string>> {
  return metadata ? { metadata } : {};
}

function validateProductList(products: HamroPayProduct[], provider: string): void {
  if (!Array.isArray(products) || products.length === 0) throw new GatewayError("Hamro Pay productList must contain at least one product", "VALIDATION_ERROR", provider);
  for (const product of products) {
    const priceInPaisa = product ? amountInPaisa(product.price) : NaN;
    if (!product || typeof product.name !== "string" || !product.name.trim() || typeof product.imageUrl !== "string" || typeof product.description !== "string" || !Number.isSafeInteger(priceInPaisa) || priceInPaisa <= 0 || !Number.isSafeInteger(product.quantity) || product.quantity <= 0) {
      throw new GatewayError("Hamro Pay productList entries need name, imageUrl, description, a positive rupee price, and a positive integer quantity", "VALIDATION_ERROR", provider);
    }
  }
}

function validateCommission(config: HamroPayCommissionConfig, provider: string): void {
  const hasAmount = config.commissionAmount !== undefined;
  const hasPercentage = config.commissionPercentage !== undefined;
  if (!config.commissionMerchantId || hasAmount === hasPercentage) {
    throw new GatewayError("Hamro Pay clientCommissionConfig needs a merchant ID and exactly one of commissionAmount or commissionPercentage", "VALIDATION_ERROR", provider);
  }
  const commission = hasAmount ? config.commissionAmount : config.commissionPercentage;
  if (typeof commission !== "number" || !Number.isFinite(commission) || commission <= 0) {
    throw new GatewayError("Hamro Pay commission must be a positive finite number", "VALIDATION_ERROR", provider);
  }
}

function amountInPaisa(amount: unknown): number {
  if (typeof amount !== "number" && typeof amount !== "string") return NaN;
  const text = String(amount);
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return NaN;
  const paisa = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(paisa) ? paisa : NaN;
}

function normalizeStatus(status: string): Payment["status"] {
  switch (status.toUpperCase()) {
    case "COMPLETED": return "completed";
    case "PENDING": case "PROCESSING": return "pending";
    case "FAILED": return "failed";
    case "CANCELLED": case "CANCELED": return "cancelled";
    case "NOT_INITIATED": return "created";
    default: return "pending";
  }
}
