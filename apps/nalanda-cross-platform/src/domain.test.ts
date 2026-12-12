import { describe, expect, it } from "vitest";
import { stateForServerOutcome, syncGuidance, validateDraft } from "./domain";

describe("native draft domain", () => {
  it("creates only bounded local drafts", () => {
    const draft = validateDraft({ type: "FEE_PAYMENT", summary: "  April fee  ", amount: "1250.50" });
    expect(draft.summary).toBe("April fee");
    expect(draft.amountPaise).toBe(125050);
    expect(draft.state).toBe("DRAFT_SAVED_LOCALLY");
  });

  it("rejects unsupported and invalid writes", () => {
    expect(() => validateDraft({ type: "STUDENT_DELETE", summary: "Delete", amount: "1" })).toThrow("allowed");
    expect(() => validateDraft({ type: "EXPENSE_DRAFT", summary: "x", amount: "0" })).toThrow();
  });

  it("never describes conflicts as auto-merged", () => {
    expect(syncGuidance("CONFLICT")).toContain("Nothing was overwritten");
    expect(syncGuidance("SERVER_UNAVAILABLE")).toContain("encrypted draft is safe");
  });

  it("maps authoritative outcomes without inventing an offline receipt", () => {
    expect(stateForServerOutcome("ACCEPTED")).toBe("SYNCED");
    expect(stateForServerOutcome("CONFLICT", "DEVICE_NO_LONGER_ACTIVE")).toBe("DEVICE_REVOKED");
    expect(stateForServerOutcome("CONFLICT", "REFERENCE_PACK_HARD_EXPIRED")).toBe("REFERENCE_EXPIRED");
    expect(stateForServerOutcome("RETRY_LATER")).toBe("SERVER_UNAVAILABLE");
    expect(syncGuidance("SYNCED")).not.toMatch(/paid|receipt issued/i);
  });
});

describe("Native paise parsing", () => {
  function makeDraft(amount: string) {
    return validateDraft({ type: "EXPENSE_DRAFT", summary: "Draft amount check", amount });
  }

  it("Native paise accepts exact decimals including one paise and the existing maximum", () => {
    expect(makeDraft(".01").amountPaise).toBe(1);
    expect(makeDraft(" 0002.7 ").amountPaise).toBe(270);
    expect(makeDraft("1.").amountPaise).toBe(100);
    expect(makeDraft("10000000").amountPaise).toBe(1_000_000_000);
  });

  it("Native paise refuses precision that can round to zero or disagree with the payload", () => {
    for (const amount of ["0.001", "1.005", "2.675", "10000000.001"]) {
      expect(() => makeDraft(amount)).toThrow("Enter a valid positive amount.");
    }
  });

  it("Native paise rejects non-currency notation and values outside the original range", () => {
    for (const amount of ["", ".", "0", "-1", "0.00", "2,00", "1e2", "0x10", "NaN", "Infinity", "10000000.01", "999999999999999"]) {
      expect(() => makeDraft(amount)).toThrow("Enter a valid positive amount.");
    }
  });
});
