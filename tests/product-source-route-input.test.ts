import {expect, it} from "vitest";
import {safeRelative, safeSourceRelative, type SourceFile} from "../scripts/portable/product-input-contract";
import {sourceTree} from "../scripts/portable/product-build-scan";

// Git object IDs from the app/(public)/news subtree of 52b21d09.
// This test uses no checkout, signer, external tool or production policy.
const news = "app/(public)/news/";
const routes = [
  news + "[slug]/page.tsx",
  "app/docs/[...path]/page.tsx",
  "app/api/budgets/[id]/revisions/[revisionId]/workflow/route.ts",
];

it("ROUTE-INPUT preserves the committed news subtree and distinct raw route names", () => {
  const files: SourceFile[] = [
    {path: routes[0], mode: "100644", gitBlob: "01362e7282c2f336d063b886d72d95bf2e9e8fd0", sha256: "0".repeat(64)},
    {path: news + "page.tsx", mode: "100644", gitBlob: "8d191a3c14571dd84844fbba2637122959f46b7e", sha256: "0".repeat(64)},
  ];
  for (const file of files) safeSourceRelative(file.path);
  // Git stores paths relative to the tree object being compared.
  const subtree = files.map(file => ({...file, path: file.path.slice(news.length)}));
  expect(sourceTree(subtree)).toBe("f4a1ce3b8951ac54351ec37ef490d64c65374692");
  const original = sourceTree(files);
  for (const path of [news + "slug/page.tsx", news + "[Slug]/page.tsx", "app/public/news/[slug]/page.tsx"]) {
    expect(sourceTree([{...files[0], path}, files[1]])).not.toBe(original);
  }
});

it("ROUTE-INPUT accepts the committed directory forms and preserves ordinary paths", () => {
  for (const path of [...routes, "app/(public)/_public-page.tsx", "app/api/[item2]/route.ts",
    "Dockerfile", ".dockerignore", "scripts/portable/product-build-scan.ts"]) {
    expect(() => safeSourceRelative(path)).not.toThrow();
  }
});

it("ROUTE-INPUT keeps the material and evidence path rules separate", () => {
  for (const path of routes) expect(() => safeRelative(path)).toThrow("INPUT_PATH_INVALID");
  expect(() => safeRelative("tools/buildkit/bin/buildctl")).not.toThrow();
});

function refuse(paths: unknown[]) {
  for (const path of paths) expect(() => safeSourceRelative(path), String(path)).toThrow("INPUT_PATH_INVALID");
}

it("ROUTE-INPUT limits route syntax to complete directory segments below app", () => {
  refuse(["[id]/route.ts", "apps/[id]/route.ts", "App/[id]/route.ts", "tmp/app/[id]/route.ts",
    "app/[id]", "app/(public)", "app/[id].tsx", "app/(other)/page.tsx", "app/(Public)/page.tsx",
    "app/docs/(public)/page.tsx", "app/(public)/(public)/page.tsx", "app/x[id]/route.ts",
    "app/[id]x/route.ts", "app/id]/route.ts", "app/[id/route.ts"]);
});

it("ROUTE-INPUT refuses malformed identifiers and alternate catch-all locations", () => {
  refuse(["app/[]/page.tsx", "app/[[id]]/page.tsx", "app/[1id]/page.tsx", "app/[a-b]/page.tsx",
    "app/[a_b]/page.tsx", "app/[a.b]/page.tsx", "app/[\u00e9]/page.tsx", "app/[...path]/page.tsx",
    "app/docs/[[...path]]/page.tsx", "app/docs/[...slug]/page.tsx", "app/docs/[...path]/route.ts",
    "app/docs/[...path]/nested/page.tsx"]);
});

it("ROUTE-INPUT retains traversal, alias, reserved name and type refusals", () => {
  refuse([null, 12, {}, "", "/app/[id]/route.ts", "app//[id]/route.ts", "app/[id]/",
    "app/[id]/../route.ts", "app/./[id]/route.ts", "app/aux/[id]/route.ts", "app/[id]/COM1.txt",
    "app/x./[id]/route.ts", "app/[id]/page.tsx.", "app/[id]/a\\b", "app/[id]/a:b",
    "app/[id]/%2e%2e/file", "app/[id]/a\u0000b", "app/[id]/file\n", "app/[id]/file "]);
});

it("ROUTE-INPUT enforces the original length budget across all segments", () => {
  const prefix = "app/(public)/[id]/";
  const boundary = prefix + "x".repeat(240 - prefix.length);
  expect(() => safeSourceRelative(boundary)).not.toThrow();
  refuse([boundary + "x"]);
});
