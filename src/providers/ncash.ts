import { GatewayError, type CreatePaymentInput, type Payment, type PaymentProvider, type PaymentStatus, type ProviderOptions } from "../index";
import { assertHttpsUrl, normalizeHttpsBaseUrl } from "../utils/url";

export interface NcashOptions extends ProviderOptions {
  apiKey: string;
  /** Defaults to N-Cash's documented UAT API. Set the production API host provided during merchant onboarding. */
  baseUrl?: string;
  /** A merchant-facing product label; defaults to the order ID. */
  productName?: string | ((input: CreatePaymentInput) => string);
}

interface CheckoutInitiation {
  status: string;
  message?: string;
  payload?: { process_id?: string; payment_url?: string; expires_at?: string; expires_in?: number };
}

interface CheckoutStatus {
  initialization?: {
    process_id?: string;
    purchase_order_identifier?: string;
    amount?: number;
    status?: string;
  };
  payment?: {
    process_id?: string;
    amount?: number;
    status?: string;
  };
}

export class NcashProvider implements PaymentProvider {
  readonly name = "ncash";
  readonly capabilities = ["createPayment", "verifyPayment", "getPayment"] as const;
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: NcashOptions) {
    if (!options.apiKey) throw new TypeError("N-Cash apiKey is required");
    this.baseUrl = normalizeHttpsBaseUrl(options.baseUrl ?? "https://uatapi.himalpay.com.np/api/v1", this.name);
    this.fetcher = (options.fetch ?? globalThis.fetch).bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async createPayment(input: CreatePaymentInput): Promise<Payment> {
    if (!Number.isSafeInteger(input.amount) || input.amount < 1_000) {
      throw new GatewayError("N-Cash amount must be at least 1000 paisa (NPR 10)", "INVALID_AMOUNT", this.name);
    }
    validateReturnUrl(input.returnUrl);
    const productName = typeof this.options.productName === "function"
      ? this.options.productName(input)
      : this.options.productName ?? input.orderId;
    if (!productName.trim()) throw new GatewayError("N-Cash productName must not be empty", "VALIDATION_ERROR", this.name);

    const customerDetails = input.customer && Object.fromEntries(
      Object.entries({ name: input.customer.name, email: input.customer.email, phone: input.customer.phone })
        .filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 0),
    );
    const data = await this.request<CheckoutInitiation>("/checkout/checkout-initiate", {
      return_url: input.returnUrl,
      amount: input.amount,
      purchase_order_identifier: input.orderId,
      product_name: productName,
      ...(customerDetails && Object.keys(customerDetails).length > 0 ? { customer_details: customerDetails } : {}),
    });
    const processId = data.payload?.process_id;
    const paymentUrl = data.payload?.payment_url;
    if (data.status !== "completed" || typeof processId !== "string" || !processId || typeof paymentUrl !== "string") {
      throw new GatewayError("N-Cash returned an incomplete checkout response", "INVALID_PROVIDER_RESPONSE", this.name);
    }
    try { assertHttpsUrl(paymentUrl, this.name, "checkout URL"); }
    catch (cause) { throw new GatewayError("N-Cash returned an insecure checkout URL", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }

    return {
      provider: this.name,
      merchantReference: input.orderId,
      providerReference: processId,
      amount: input.amount,
      currency: "NPR",
      status: "pending",
      checkout: { type: "redirect", url: paymentUrl },
      providerData: { processId, orderId: input.orderId, amount: input.amount },
      raw: data,
    };
  }

  verifyPayment(processId: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> {
    return this.getPayment(processId, providerData);
  }

  async getPayment(processId: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> {
    if (!processId.trim()) throw new GatewayError("N-Cash process ID is required", "VALIDATION_ERROR", this.name);
    if (!providerData || typeof providerData.processId !== "string" || typeof providerData.orderId !== "string"
      || !isPaisaAmount(providerData.amount)) {
      throw new GatewayError("N-Cash verification requires persisted processId, orderId, and amount from Payment.providerData", "MISSING_PROVIDER_DATA", this.name);
    }
    if (providerData.processId !== processId) {
      throw new GatewayError("N-Cash process ID does not match persisted checkout data", "PAYMENT_MISMATCH", this.name);
    }

    const data = await this.request<CheckoutStatus>("/checkout/checkout-status", { process_id: processId });
    const initialization = data.initialization;
    const payment = data.payment;
    if (!initialization || !payment || initialization.process_id !== processId || payment.process_id !== processId
      || initialization.status !== "completed"
      || typeof initialization.purchase_order_identifier !== "string"
      || !isPaisaAmount(initialization.amount) || !isPaisaAmount(payment.amount)
      || typeof payment.status !== "string") {
      throw new GatewayError("N-Cash returned an invalid checkout status", "INVALID_PROVIDER_RESPONSE", this.name);
    }

    if (payment.amount !== initialization.amount
      || initialization.purchase_order_identifier !== providerData.orderId
      || initialization.amount !== providerData.amount) {
      throw new GatewayError("N-Cash checkout does not match the expected order or amount", "PAYMENT_MISMATCH", this.name);
    }

    return {
      provider: this.name,
      merchantReference: initialization.purchase_order_identifier,
      providerReference: processId,
      amount: payment.amount,
      currency: "NPR",
      status: normalizeStatus(payment.status),
      providerData: { processId, orderId: initialization.purchase_order_identifier, amount: payment.amount },
      raw: data,
    };
  }

  private async request<T>(path: string, body: unknown): Promise<T> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-Checkout-API-Key": this.options.apiKey,
        },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) {
      throw new GatewayError("N-Cash API request failed", "NETWORK_ERROR", this.name, { cause });
    }

    let data: unknown;
    try { data = await response.json(); }
    catch (cause) { throw new GatewayError("N-Cash returned invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    if (!response.ok) throw new GatewayError(`N-Cash API request failed (${response.status})`, "PROVIDER_API_ERROR", this.name);
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      throw new GatewayError("N-Cash returned an invalid response", "INVALID_PROVIDER_RESPONSE", this.name);
    }
    return data as T;
  }
}

function validateReturnUrl(value: string): void {
  try { assertHttpsUrl(value, "ncash", "return URL"); }
  catch (cause) { throw new GatewayError("N-Cash returnUrl must be a valid HTTPS URL", "INVALID_URL", "ncash", { cause }); }
}

function isPaisaAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function normalizeStatus(value: string): PaymentStatus {
  switch (value.toLowerCase()) {
    case "started": return "pending";
    case "completed": return "completed";
    case "expired": return "expired";
    case "failed": return "failed";
    case "refunded": return "refunded";
    case "cancelled": return "cancelled";
    case "unknown": return "pending";
    default: throw new GatewayError(`N-Cash returned unknown payment status: ${value}`, "INVALID_PROVIDER_RESPONSE", "ncash");
  }
}
