import { expect, it } from "vitest";
import { Android, appId, center, control, nodes } from "./android";
import { androidState } from "./diagnostics";
// SOURCE_ONLY: XML/transport boundary tests, never emulator evidence.
it("selects only the intended package's unique enabled action and real bounds", () => {
  const t = nodes(`<hierarchy><node package="${appId}" text="Unlock app" clickable="true" enabled="true" bounds="[20,30][100,70]"/><node package="other.app" text="Unlock app" clickable="true" enabled="true" bounds="[0,0][1,1]"/></hierarchy>`);
  expect(center(control(t, "Unlock app"))).toEqual(["60", "50"]);
  expect(() => control([...t, t[0]], "Unlock app")).toThrow("ANDROID_CONTROL_NOT_UNIQUE");
  expect(() => control([{ ...t[0], enabled: "false" }], "Unlock app")).toThrow("ANDROID_CONTROL_DISABLED");
  expect(() => center({bounds:"[0,0][0,1]"})).toThrow("ANDROID_CONTROL_NOT_VISIBLE");
});
it("refuses absent/stale hierarchy and decodes accessible labels", () => {
  expect(() => nodes("old plain output")).toThrow("ANDROID_ACCESSIBILITY_TREE_INVALID");
  expect(nodes('<hierarchy><node text="Security &amp; device"/></hierarchy>')[0].text).toBe("Security & device");
});

// UNIT_OR_CONTRACT: static accessibility fixtures only; never a device verdict.
const staticNode = (text: string, extra: Record<string, string> = {}) => ({package: appId, class: "android.widget.TextView", text, ...extra});
const heading = staticNode("Recent drafts");
const queueCases: [string, Record<string, string>[], "UNKNOWN"|"ZERO"|"NONZERO"|"AMBIGUOUS"][] = [
  ["zero text", [heading, staticNode("0 items")], "ZERO"],
  ["zero description", [heading, staticNode("", {class: "android.view.View", "content-desc": "0 items"})], "ZERO"],
  ["duplicate text and description", [heading, staticNode("0 items", {"content-desc": "0 items"})], "ZERO"],
  ...["1", "10", "20", "100"].map(count => [count + " items", [heading, staticNode(count + " items")], "NONZERO"] as [string, Record<string, string>[], "NONZERO"]),
  ["embedded zero", [heading, staticNode("draft 0 items archived")], "UNKNOWN"],
  ["leading zero", [heading, staticNode("00 items")], "UNKNOWN"],
  ["private prefix", [heading, staticNode("fixture-private 0 items")], "UNKNOWN"],
  ["editable zero", [heading, staticNode("0 items", {editable: "true"})], "UNKNOWN"],
  ["input zero", [heading, staticNode("0 items", {class: "android.widget.EditText"})], "UNKNOWN"],
  ["password zero", [heading, staticNode("0 items", {password: "true"})], "UNKNOWN"],
  ["foreign zero", [heading, staticNode("0 items", {package: "foreign.app"})], "UNKNOWN"],
  ["foreign heading", [staticNode("Recent drafts", {package: "foreign.app"}), staticNode("0 items")], "UNKNOWN"],
  ["editable heading", [staticNode("Recent drafts", {editable: "true"}), staticNode("0 items")], "UNKNOWN"],
  ["absent heading", [staticNode("0 items")], "UNKNOWN"],
  ["split labels", [heading, staticNode("0"), staticNode(" items")], "UNKNOWN"],
  ["conflicting counts", [heading, staticNode("0 items"), staticNode("10 items")], "AMBIGUOUS"],
  ["conflicting same-node labels", [heading, staticNode("0 items", {"content-desc": "20 items"})], "AMBIGUOUS"],
];
it.each(queueCases)("accepts the empty queue only from a complete scoped zero counter: %s", (_name, tree, category) => {
  const adapter = new Android("fixture-only-adb", "emulator-5580", ".");
  expect(adapter.has(tree, "0 items")).toBe(category === "ZERO");
  const projected = androidState(tree);
  expect(projected.queueCount).toBe(category);
  expect(projected.states.EMPTY_QUEUE).toBe(category === "ZERO");
  expect(JSON.stringify(projected)).not.toContain("fixture-private");
});
