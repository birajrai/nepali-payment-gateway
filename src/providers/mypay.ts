import { GatewayError, type CreatePaymentInput, type Payment, type PaymentProvider, type PaymentStatus, type ProviderOptions } from "../index";
import { assertHttpsUrl, normalizeHttpsBaseUrl } from "../utils/url";

export interface MypayOptions extends ProviderOptions {
  apiKey: string;
  /** MyPay publishes conflicting sandbox hosts. Defaults to the guide's checkout host; verify with your merchant account. */
  baseUrl?: string;
}

interface MyPayResponse {
  MerchantTransactionId?: string;
  RedirectURL?: string;
  Status?: number;
  status?: boolean;
  ReponseCode?: number;
  Message?: string;
  [key: string]: unknown;
}

export class MypayProvider implements PaymentProvider {
  readonly name = "mypay";
  readonly capabilities = ["createPayment", "verifyPayment", "getPayment"] as const;
  private readonly baseUrl: string;
  private readonly fetcher: typeof fetch;
  private readonly timeoutMs: number;

  constructor(private readonly options: MypayOptions) {
    if (!options.apiKey) throw new TypeError("MyPay apiKey is required");
    this.baseUrl = normalizeHttpsBaseUrl(options.baseUrl ?? "https://stagingapi1.mypay.com.np", this.name);
    this.fetcher = (options.fetch ?? globalThis.fetch).bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  async createPayment(input: CreatePaymentInput): Promise<Payment> {
    if (!Number.isSafeInteger(input.amount) || input.amount < 1) {
      throw new GatewayError("MyPay amount must be a positive whole number of paisa", "INVALID_AMOUNT", this.name);
    }
    assertMerchantUrl(input.returnUrl);
    const data = await this.request("/api/use-mypay-payments", {
      MerchantTransactionId: input.orderId,
      ReturnUrl: input.returnUrl,
      Amount: input.amount,
    });
    const redirectUrl = data.RedirectURL ?? data.redirectURL;
    const transactionId = data.MerchantTransactionId ?? data[" MerchantTransactionId"];
    if (typeof redirectUrl !== "string" || transactionId !== input.orderId || data.status !== true || data.ReponseCode !== 1) {
      throw new GatewayError("MyPay returned an incomplete or mismatched checkout response", "INVALID_PROVIDER_RESPONSE", this.name);
    }
    try { assertHttpsUrl(redirectUrl, this.name, "checkout URL"); }
    catch (cause) { throw new GatewayError("MyPay returned an insecure checkout URL", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    return {
      provider: this.name,
      merchantReference: input.orderId,
      providerReference: input.orderId,
      amount: input.amount,
      currency: "NPR",
      status: "pending",
      checkout: { type: "redirect", url: redirectUrl },
      providerData: { merchantTransactionId: input.orderId, amount: input.amount },
      raw: data,
    };
  }

  verifyPayment(reference: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> {
    return this.getPayment(reference, providerData);
  }

  async getPayment(reference: string, providerData?: Record<string, string | number | boolean | null>): Promise<Payment> {
    if (!reference.trim()) throw new GatewayError("MyPay merchant transaction ID is required", "VALIDATION_ERROR", this.name);
    if (!providerData || providerData.merchantTransactionId !== reference || !isAmount(providerData.amount)) {
      throw new GatewayError("MyPay verification requires the matching merchant transaction ID and expected amount from Payment.providerData", "MISSING_PROVIDER_DATA", this.name);
    }
    const data = await this.request("/api/use-mypay-payments-status", { MerchantTransactionId: reference });
    if (data.MerchantTransactionId !== reference) {
      throw new GatewayError("MyPay status response does not match the requested merchant transaction", "PAYMENT_MISMATCH", this.name);
    }
    if (typeof data.Status !== "number" || !Number.isInteger(data.Status)) {
      throw new GatewayError("MyPay returned an invalid transaction status", "INVALID_PROVIDER_RESPONSE", this.name);
    }
    return {
      provider: this.name,
      merchantReference: reference,
      providerReference: reference,
      amount: providerData.amount,
      currency: "NPR",
      status: normalizeStatus(data.Status),
      providerData: { merchantTransactionId: reference, amount: providerData.amount },
      raw: data,
    };
  }

  private async request(path: string, body: unknown): Promise<MyPayResponse> {
    let response: Response;
    try {
      response = await this.fetcher(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json", API_KEY: this.options.apiKey },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (cause) {
      throw new GatewayError("MyPay API request failed", "NETWORK_ERROR", this.name, { cause });
    }
    let data: unknown;
    try { data = await response.json(); }
    catch (cause) { throw new GatewayError("MyPay returned invalid JSON", "INVALID_PROVIDER_RESPONSE", this.name, { cause }); }
    if (!response.ok) throw new GatewayError(`MyPay API request failed (${response.status})`, "PROVIDER_API_ERROR", this.name);
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      throw new GatewayError("MyPay returned an invalid response", "INVALID_PROVIDER_RESPONSE", this.name);
    }
    return data as MyPayResponse;
  }
}

function isAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function normalizeStatus(status: number): PaymentStatus {
  switch (status) {
    case 1: return "completed";
    case 2: return "failed";
    case 3: return "cancelled";
    case 4:
    case 5: return "pending";
    default: return "pending";
  }
}

function assertMerchantUrl(value: string): void {
  try { assertHttpsUrl(value, "mypay", "return URL"); }
  catch (cause) { throw new GatewayError("MyPay returnUrl must be a valid HTTPS URL", "INVALID_URL", "mypay", { cause }); }
}
