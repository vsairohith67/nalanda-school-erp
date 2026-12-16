// Source contracts for this workflow's fixed job and matrix shapes.
// No runner dispatch, scheduler simulation or platform acceptance.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const workflow = readFileSync(".github/workflows/cross-platform-apps.yml", "utf8").replace(/\r\n/g, "\n");
const sections = workflow.split("\njobs:\n");
const job = (id: string) => {
  if (sections.length !== 2) throw new Error("Expected one jobs section");
  const body = ("\n" + sections[1]).split("\n  " + id + ":\n");
  if (body.length !== 2) throw new Error("Expected one named job");
  return body[1].split(/^  [a-z][a-z0-9-]*:$/m)[0];
};
const header = (id: string) => job(id).split("\n    steps:\n")[0];
const apple = ["ios", "minimum-macos", "minimum-ios"];

it("Apple queue keeps all Arm64 requests under one run and attempt, with distinct Intel targets", () => {
  const prefix = "nps-cross-platform-apps-apple-${{ github.run_id }}-${{ github.run_attempt }}-";
  const matrixSuffix = "${{ matrix.runner == 'macos-15' && 'arm64' || matrix.target }}";
  for (const id of apple) {
    const queues = header(id).match(/^    concurrency:\n(?:      [^\n]+\n)+/gm);
    expect(queues).toEqual([
      "    concurrency:\n      group: " + prefix + (id === "ios" ? "arm64" : matrixSuffix) +
      "\n      queue: max\n",
    ]);
  }
});

it("Apple queue retains both macOS builds and all three minimum iOS targets", () => {
  const matrix = (id: string) => header(id).split("    strategy:\n")[1].split("\n    runs-on:")[0];
  const fixed = "      fail-fast: false\n      matrix:\n        include:\n";
  expect(matrix("minimum-macos")).toBe(fixed +
    "          - { runner: macos-15-intel, target: x86_64-apple-darwin }\n" +
    "          - { runner: macos-15, target: aarch64-apple-darwin }");
  expect(matrix("minimum-ios")).toBe(fixed +
    "          - { runner: macos-15, target: aarch64-apple-ios }\n" +
    "          - { runner: macos-15, target: aarch64-apple-ios-sim }\n" +
    "          - { runner: macos-15-intel, target: x86_64-apple-ios }");
  for (const id of apple.slice(1)) {
    expect(header(id)).toContain("\n    runs-on: ${{ matrix.runner }}\n");
    expect(header(id)).toContain("\n    timeout-minutes: 45\n");
    expect(job(id)).toContain("node scripts/portable/native-minimum-compile.mjs ${{ matrix.target }}");
  }
});

it("Apple queue preserves eligibility after sibling failure and the two-profile UI gate", () => {
  for (const id of apple) {
    expect(header(id)).not.toMatch(/^    (?:needs|if|continue-on-error):|^      cancel-in-progress:/m);
  }
  expect(header("ios")).toContain("\n    runs-on: macos-15\n");
  expect(header("ios")).toContain("\n    timeout-minutes: 70\n");
  expect(job("ios")).toContain("for kind in phone tablet; do");
  expect(job("ios")).toContain('--mode execute --platform IOS --target-kind "$kind"');
});

it("Apple queue leaves run replacement and the private evidence gates separate", () => {
  expect(sections[0]).toContain("\nconcurrency:\n  group: cross-platform-apps-${{ github.event.pull_request.number || github.ref }}\n  cancel-in-progress: true\n");
  expect(header("native-evidence")).toContain("    if: ${{ github.event_name == 'workflow_dispatch' && (inputs.connected_native_evidence || inputs.connected_windows_acceptance) && github.ref == 'refs/heads/release/recovery-integration-1a' }}");
  expect(job("ios")).toContain("if: ${{ github.event.repository.private == true }}\n        with:\n          name: unsigned-ios-simulator");
  expect(job("ios")).toMatch(/if: \$\{\{ always\(\) && github\.event\.repository\.private == true \}\}\n        uses: actions\/upload-artifact@[a-f0-9]{40}[^\n]*\n        with:\n          name: native-1b-ios-private-process-diagnostics/);
});
