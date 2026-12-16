import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const workspace = path.resolve(".");
const sqliteOnlyFiles = [
  "tests/super-admin-recovery.test.ts",
  "tests/public-website-workflow.test.ts",
  "tests/public-website-restore.test.ts",
  "tests/clean-install-migrations.test.ts"
] as const;

describe("Financial contract setup", () => {
  const readWorkflow = () => readFileSync(
    path.join(workspace, ".github", "workflows", "student-items-prior-year-concessions.yml"), "utf8",
  ).replace(/\r\n/g, "\n");

  it("uses the runner's Ubuntu indexes for both financial providers", () => {
    const workflow = readWorkflow();
    expect(workflow).toContain("provider: [sqlite, postgresql]");
    const step = workflow.split("\n      - name: Install genuine document font and PostgreSQL client\n")[1]
      .split("\n      - ")[0];
    expect(step).not.toMatch(/^\s*(?:if|continue-on-error):/m);
    expect(step).toContain("shell: bash\n        run: |\n          set -euo pipefail");
    expect(step).toContain('ubuntu_sources=/etc/apt/sources.list.d/ubuntu.sources\n          test -s "$ubuntu_sources"');
    expect(step.match(/ubuntu_apt=\(([^)]+)\)/)?.[1].trim().split(/\s+/)).toEqual([
      "-o", '"Dir::Etc::sourcelist=$ubuntu_sources"', "-o", "Dir::Etc::sourceparts=/dev/null",
    ]);
    expect(step.split("\n").filter(line => line.includes("apt-get")).map(line => line.trim())).toEqual([
      'sudo apt-get "${ubuntu_apt[@]}" -o APT::Update::Error-Mode=any -o APT::Get::List-Cleanup=false update',
      'sudo apt-get "${ubuntu_apt[@]}" install -y cabextract fontconfig curl postgresql-client',
    ]);
  });

  it("keeps genuine fonts, financial tests and required restore evidence in order", () => {
    const workflow = readWorkflow();
    const ordered = [
      "APT::Get::List-Cleanup=false update",
      "sudo debconf-set-selections",
      "install -y cabextract fontconfig curl postgresql-client",
      "sudo -n python3 tests/document-font-bootstrap.test.py",
      "python3 scripts/bootstrap-document-fonts.py prepare",
      "pnpm exec tsx scripts/qa-shared-document-fonts.ts",
      "pnpm exec vitest run tests/student-items-prior-year-concessions.test.ts tests/prior-year-concession-api.test.ts tests/recovery-backup-compatibility.test.ts",
      "path: tmp/recovery-1c/restore-matrix-${{ matrix.provider }}.json",
      "if-no-files-found: error",
      "python3 scripts/bootstrap-document-fonts.py cleanup",
    ].map(marker => workflow.indexOf(marker));
    expect(ordered.every((at, i) => at >= 0 && (i === 0 || at > ordered[i - 1]))).toBe(true);
  });
});

describe("PostgreSQL application regression partition", () => {
  it("excludes only the four intrinsically SQLite copied-file suites", () => {
    const packageJson = JSON.parse(readFileSync(path.join(workspace, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    const command = packageJson.scripts["test:postgres"];
    const exclusions = [...command.matchAll(/--exclude\s+(\S+)/g)].map((match) => match[1]);

    expect(exclusions).toEqual(sqliteOnlyFiles);
    expect(command).not.toContain("--passWithNoTests");
    expect(command).not.toContain("--allowOnly");

    for (const relativePath of sqliteOnlyFiles) {
      const source = readFileSync(path.join(workspace, relativePath), "utf8");
      expect(source).toMatch(/file:|migration:fresh-check|migration:restore-check/);
    }
  });

  it("keeps the full suite in SQLite CI and the bounded partition in PostgreSQL CI", () => {
    const workflow = readFileSync(path.join(workspace, ".github", "workflows", "postgres-readiness.yml"), "utf8");
    const sqliteJob = workflow.match(/  sqlite-release-gate:[\s\S]+?(?=\n  postgres-schema-migrations:)/)?.[0];
    const postgresJob = workflow.match(/  postgres-application-regression:[\s\S]+?(?=\n  cross-provider-parity-recovery:)/)?.[0];
    const crossProviderJob = workflow.match(/  cross-provider-parity-recovery:[\s\S]+$/)?.[0];
    const crossProviderJobEnv = crossProviderJob?.match(/\n    env:[\s\S]+?(?=\n    steps:)/)?.[0];
    const syntheticSqliteSeed = readFileSync(path.join(workspace, "scripts", "postgres", "synthetic-sqlite-seed.ts"), "utf8");
    const portabilityAudit = readFileSync(path.join(workspace, "scripts", "postgres", "portability-audit.mjs"), "utf8");
    const evidenceWriters = ["qa.ts", "roles-contract.ts", "performance-contract.ts", "concurrency-contract.ts"]
      .map((file) => readFileSync(path.join(workspace, "scripts", "postgres", file), "utf8"));
    expect(workflow).not.toContain("Configure ephemeral synthetic seed credentials");
    expect(workflow).not.toContain("SEED_DIRECTOR_PASSWORD");
    expect(workflow.match(/pnpm exec tsx scripts\/postgres\/synthetic-sqlite-seed\.ts/g)).toHaveLength(2);
    expect(syntheticSqliteSeed).toContain("assertSyntheticSqliteTransfer()");
    expect(syntheticSqliteSeed).toContain('randomBytes(24).toString("hex")');
    expect(portabilityAudit).toContain('relative.replaceAll("\\\\", "/") !== outputRelative');
    expect(workflow.match(/Install governed QA utilities and report fonts/g)).toHaveLength(2);
    expect(workflow.match(/poppler-utils ripgrep cabextract fontconfig curl/g)).toHaveLength(2);
    expect(workflow.match(/python3 scripts\/bootstrap-document-fonts\.py prepare/g)).toHaveLength(2);
    expect(workflow.match(/pnpm exec tsx scripts\/qa-shared-document-fonts\.ts/g)).toHaveLength(2);
    expect(workflow.match(/REPORT_CARD_FONT_DIR: \/usr\/share\/fonts\/truetype\/msttcorefonts/g)).toHaveLength(2);
    expect(crossProviderJob).toContain("restored_table_count=");
    expect(crossProviderJob).toContain("table_schema='public'");
    expect(crossProviderJob).toContain('test "$restored_table_count" = "375"');
    for (const source of evidenceWriters) {
      expect(source).toMatch(/mkdirSync\(path\.dirname\(output(?:Path)?\), \{ recursive: true \}\)/);
    }
    expect(sqliteJob).toContain("pnpm exec tsx scripts/postgres/synthetic-sqlite-seed.ts");
    expect(sqliteJob).toContain("RELEASE_CI_SYNTHETIC_OPT_IN=true pnpm exec tsx scripts/prepare-release-ci-synthetic.ts");
    expect(sqliteJob).toContain("cp tmp/release-ci/synthetic.db prisma/dev.db");
    expect(sqliteJob?.indexOf("cp tmp/release-ci/synthetic.db prisma/dev.db")).toBeLessThan(
      sqliteJob?.indexOf("- run: pnpm test") ?? -1
    );
    expect(sqliteJob).toMatch(/^\s*- run: pnpm test\s*$/m);
    expect(sqliteJob).not.toContain("pnpm test:postgres");
    expect(postgresJob).toMatch(/^\s*- run: pnpm test:postgres\s*$/m);
    expect(postgresJob).not.toMatch(/^\s*- run: pnpm test\s*$/m);
    expect(crossProviderJobEnv).not.toContain("POSTGRES_CONTAINER_ID");
    expect(workflow).toMatch(
      /- name: Physical dump and restore\s+env:\s+POSTGRES_CONTAINER_ID:\s*\$\{\{ job\.services\.postgres\.id \}\}/
    );
  });
});
