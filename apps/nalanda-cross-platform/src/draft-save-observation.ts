// Fixed Save-handler observations only; no form values, IDs or exception strings.
export const draftSaveEvents = [
  "DRAFT_SAVE_ENTERED", "DRAFT_SAVE_VALIDATION_TYPE", "DRAFT_SAVE_VALIDATION_SUMMARY",
  "DRAFT_SAVE_VALIDATION_AMOUNT", "DRAFT_SAVE_VALIDATION_OTHER", "DRAFT_SAVE_CONTRACT_ERROR",
  "DRAFT_SAVE_REFERENCE_REQUIRED", "DRAFT_SAVE_VAULT_UNAVAILABLE", "DRAFT_SAVE_STORAGE_ERROR",
  "DRAFT_SAVE_LOCAL_SAVED", "DRAFT_SAVE_OTHER_ERROR",
] as const;
export type DraftSaveEvent = typeof draftSaveEvents[number];
export type DraftSaveStage = "VALIDATION" | "CONTRACT" | "REFERENCE_REQUIRED" | "VAULT_UNAVAILABLE" | "STORAGE" | "COMPLETION";
export function draftSaveFailure(stage: DraftSaveStage, error: unknown): DraftSaveEvent {
  if (stage === "VALIDATION") {
    const message = error instanceof Error ? error.message : null;
    if (message === "Choose an allowed draft type.") return "DRAFT_SAVE_VALIDATION_TYPE";
    if (message === "Enter a short summary between 3 and 120 characters.") return "DRAFT_SAVE_VALIDATION_SUMMARY";
    if (message === "Enter a valid positive amount.") return "DRAFT_SAVE_VALIDATION_AMOUNT";
    return "DRAFT_SAVE_VALIDATION_OTHER";
  }
  if (stage === "CONTRACT") return "DRAFT_SAVE_CONTRACT_ERROR";
  if (stage === "REFERENCE_REQUIRED") return "DRAFT_SAVE_REFERENCE_REQUIRED";
  if (stage === "VAULT_UNAVAILABLE") return "DRAFT_SAVE_VAULT_UNAVAILABLE";
  if (stage === "STORAGE") return "DRAFT_SAVE_STORAGE_ERROR";
  return "DRAFT_SAVE_OTHER_ERROR";
}
