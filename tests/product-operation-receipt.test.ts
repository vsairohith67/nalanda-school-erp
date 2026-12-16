import {createHash} from "node:crypto";
import {expect, it} from "vitest";
import {productInvocation, productOperationReceipt, productOperationRefusal} from "../scripts/portable/product-build-scan";

const product = "BUILD_SCAN_ONLY_NOT_ADMITTED";
const acquire = "ACQUIRE_DEPENDENCIES_ONLY";
const material = "MATERIAL_BUILD_SCAN_ONLY_NOT_PRODUCT";
const blocked = {
  contract: "NALANDA_PRODUCT_BUILD_SCAN_RESULT_V1",
  runtimeAdmission: "EXTERNAL_RUNTIME_BLOCKED", admitted: false, releaseCleared: false,
};
const productResult = {
  ...blocked, classification: product, complete: true, productDecision: product,
  processes: [], reports: {synthetic: {detail: "full UTF-8 result \u0394"}},
};
const materialResult = {
  ...blocked, classification: material, complete: true, product: "NOT_BUILT",
  productDecision: "NOT_BUILT", materialDecision: material, processes: [],
};

function checkReceipt(operation: typeof product | typeof acquire, result: object, classification: string) {
  const json = JSON.stringify(result);
  const receipt = productOperationReceipt(operation, result);
  expect(receipt.bytes.equals(Buffer.from(json, "utf8"))).toBe(true);
  expect(receipt.manifest).toStrictEqual({
    classification,
    files: [{
      name: "backend-build-scan-result.json",
      sha256: createHash("sha256").update(json, "utf8").digest("hex"),
      bytes: Buffer.byteLength(json, "utf8"),
    }],
  });
}

it("OP-RECEIPT binds the full product payload including multibyte report data", () => {
  const json = JSON.stringify(productResult);
  expect(Buffer.byteLength(json, "utf8")).toBeGreaterThan(json.length);
  checkReceipt(product, productResult, product);
});

it("OP-RECEIPT labels successful acquisition as material with product not built", () => {
  checkReceipt(acquire, materialResult, material);
});

it("OP-RECEIPT retains product scope and closed flags on early refusal", () => {
  const result = productOperationRefusal(product, new Error("PRODUCTION_INPUT_TRUST_UNREGISTERED"));
  expect(result).toStrictEqual({
    ...blocked, classification: product, complete: false, inputDecision: "REFUSED",
    product: "NOT_BUILT", failure: "PRODUCTION_INPUT_TRUST_UNREGISTERED", processes: [],
  });
  checkReceipt(product, result, product);
});

it("OP-RECEIPT keeps early material refusal out of product scope and strips error detail", () => {
  const result = productOperationRefusal(acquire, new Error("unstructured synthetic detail"));
  expect(result).toStrictEqual({
    ...blocked, classification: material, complete: false, inputDecision: "REFUSED",
    product: "NOT_BUILT", failure: "PRODUCT_PHASE_FAILED", processes: [],
  });
  checkReceipt(acquire, result, material);
});

it("OP-RECEIPT preserves incomplete cleanup results in each scope", () => {
  const incomplete = {complete: false, cleanupComplete: false, cleanupFailures: ["SYNTHETIC_FAILURE"]};
  checkReceipt(product, {...productResult, ...incomplete}, product);
  checkReceipt(acquire, {...materialResult, ...incomplete}, material);
});

it("OP-RECEIPT rejects crossed success and refusal classifications in both directions", () => {
  for (const result of [productResult, productOperationRefusal(product, new Error())]) {
    expect(() => productOperationReceipt(acquire, result)).toThrow("PRODUCT_OPERATION_RECEIPT_MISMATCH");
  }
  for (const result of [materialResult, productOperationRefusal(acquire, new Error())]) {
    expect(() => productOperationReceipt(product, result)).toThrow("PRODUCT_OPERATION_RECEIPT_MISMATCH");
  }
});

it("OP-RECEIPT rejects harness missing and contradictory material claims", () => {
  for (const change of [
    {contract: "OTHER"}, {classification: "HARNESS_ONLY"}, {classification: undefined},
    {product: undefined}, {product: "BUILT"}, {productDecision: product},
  ]) {
    expect(() => productOperationReceipt(acquire, {...materialResult, ...change})).toThrow("PRODUCT_OPERATION_RECEIPT_MISMATCH");
  }
});

it("OP-RECEIPT selects an operation and public refusal only for exact arguments", () => {
  expect(productInvocation([])).toStrictEqual({operation: product, refusal: "BUILD_SCAN_ONLY_NOT_ADMITTED_PUBLICATION_REFUSED"});
  expect(productInvocation(["--acquire-materials"])).toStrictEqual({
    operation: acquire, refusal: "MATERIAL_BUILD_SCAN_ONLY_NOT_PRODUCT_PUBLICATION_REFUSED",
  });
  for (const args of [[""], ["--other"], ["--acquire-materials "], ["--acquire-materials", "--acquire-materials"]]) {
    expect(productInvocation(args)).toStrictEqual({operation: undefined, refusal: "PRODUCT_ARGUMENTS_INVALID"});
  }
});

it("OP-RECEIPT rejects an unknown operation before issuing either receipt", () => {
  const invalid = "UNKNOWN" as typeof product;
  expect(() => productOperationReceipt(invalid, productResult)).toThrow("PRODUCT_ARGUMENTS_INVALID");
  expect(() => productOperationRefusal(invalid, new Error())).toThrow("PRODUCT_ARGUMENTS_INVALID");
});
