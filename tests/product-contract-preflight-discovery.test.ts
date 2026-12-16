import { expect, it, vi } from "vitest";

// UNIT_OR_CONTRACT: real verifier/caller and synthetic fixture; only tool discovery is trapped.
// No Python, build, scanner, daemon, native or network process may run in this refusal case.
const discovery = vi.hoisted(() => ({ calls: 0 }));
vi.mock("node:child_process", async importOriginal => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, execFileSync: (..._args: unknown[]): string => {
    discovery.calls++;
    // Negative-control sentinel only. The old helper completes so finally can dispose its fixture.
    return "HARNESS_ONLY_DISCOVERY_NOT_EXECUTED";
  } };
});

import { fixture } from "./helpers/product-contract-fixture";
import { runProductBuildScan } from "../scripts/portable/product-build-scan";

it("refuses the unqualified recipe before tool discovery or any mapped child", async () => {
  const f = fixture({ recipeTail: "RUN corepack prepare pnpm@11.21.0 --activate\n" });
  try {
    expect(discovery.calls).toBe(0);
    const harness = f.harness();
    let mappedChildren = 0;
    harness.command = () => { mappedChildren++; throw Error("HARNESS_MAPPED_CHILD_FORBIDDEN"); };
    const result = await runProductBuildScan(f.workspace, f.verified(), f.get, harness);
    expect(result.complete).toBe(false);
    expect(result.inputDecision).toBe("REFUSED");
    expect(result.failures).toContain("PRODUCT_OFFLINE_RECIPE_MATERIALS_UNQUALIFIED");
    expect(result.processes).toEqual([]);
    expect(mappedChildren).toBe(0);
    expect(discovery.calls).toBe(0);
  } finally { f.dispose(); }
});
