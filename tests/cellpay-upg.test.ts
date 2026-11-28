import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { CellpayUpgProvider } from "../src/providers/cellpay-upg";
const seen:Array<{url:string;init:RequestInit}> = [];
const mock:typeof fetch=async(input,init)=>{seen.push({url:String(input),init:init!});if(String(input).includes("checkout"))return new Response("<html>checkout</html>",{status:200,headers:{"content-type":"text/html"}});return new Response(JSON.stringify({status:1,data:{paymentMethod:"FonePay",totalAmount:12.34,orderId:"ord-1",merchantTxnId:"txn-1",transactionStatus:"SUCCESS"}}),{status:200});};
const options={merchantId:"7",merchantName:"Test Shop",secretKey:"secret",baseUrl:"https://upg.test/api",signatureMode:"sha512-values" as const,paymentMethod:"FonePay",fetch:mock};
describe("CellPay UPG adapter",()=>{
 test("rejects insecure merchant API URLs",()=>{expect(()=>new CellpayUpgProvider({...options,baseUrl:"http://upg.test/api"})).toThrow("HTTPS");});
 test("creates multipart checkout with deterministic amount and documented signature mode",async()=>{seen.length=0;const p=new CellpayUpgProvider(options);const payment=await p.createPayment({amount:1234,orderId:"ord-1",returnUrl:"https://shop.test/return"});expect(payment.checkout).toEqual({type:"html",html:"<html>checkout</html>"});const form=seen[0]!.init.body as FormData;expect(form.get("amount")).toBe("12.34");const entries=Object.fromEntries(Array.from(form.entries()).map(([k,v])=>[k,String(v)]));const unsigned={...entries};delete unsigned.signature;const concatenated=Object.entries(unsigned).sort(([a],[b])=>a.localeCompare(b)).map(([,v])=>v).join("");expect(entries.signature).toBe(createHmac("sha512","secret").update(concatenated).digest("hex"));});
 test("checks final transaction status server-side and validates amount/order",async()=>{seen.length=0;const p=new CellpayUpgProvider(options);const result=await p.verifyPayment("txn-1",{orderId:"ord-1",amount:1234});expect(result.status).toBe("completed");expect(result.merchantReference).toBe("ord-1");expect(seen[0]!.url).toContain("check-status/txn-1");});
 test("rejects status mismatch",async()=>{const p=new CellpayUpgProvider(options);await expect(p.verifyPayment("txn-1",{orderId:"wrong",amount:1234})).rejects.toThrow("does not match");});
});
