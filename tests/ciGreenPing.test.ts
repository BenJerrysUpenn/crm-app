import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The CI green ping (.github/workflows/ci-green-ping.yml) is a copy of
// withers-ventures-home's green-ping.yml job, whose own tests cannot reach this
// file. These drive the copy's step script under bash with `gh` replaced by a
// stub on PATH: no network, no token. The stub serves fixture JSON per
// endpoint and applies the script's own --jq filter with real jq, so what is
// asserted is what the script DID: whether it posted, and what it said.

const WORKFLOWS = resolve(__dirname, "..", ".github", "workflows");
const PING = join(WORKFLOWS, "ci-green-ping.yml");
const HEAD = "0123456789abcdef0123456789abcdef01234567";
const OLD = "fedcba9876543210fedcba9876543210fedcba98";
const MARKER = `<!-- ci-green-ping sha=${HEAD} -->`;
const CLEAR_TEXT =
  "CI green on `0123456`: all 2 checks passed, review clear. " +
  `Ready to merge if the door is two-way.\n\n${MARKER}`;

const hasJq = spawnSync("jq", ["--version"]).status === 0;

const STUB = `#!/usr/bin/env bash
filter=""; post=""; body=""; args=("$@")
for ((i = 0; i < \${#args[@]}; i++)); do
  case "\${args[i]}" in
    --jq) filter="\${args[i + 1]}" ;;
    -X) post="\${args[i + 1]}" ;;
    -f) body="\${args[i + 1]#body=}" ;;
  esac
done
if [ "$post" = POST ]; then n=$(ls "$POSTED".* 2>/dev/null | wc -l | tr -d ' '); printf '%s' "$body" > "$POSTED.$n"; echo '{}'; exit 0; fi
case "$*" in
  *"/commits/"*"/pulls"*) file=commit_pulls ;;
  *"actions/runs"*) file=runs ;;
  *"/check-runs"*) file=checks ;;
  *"/status"*) file=status ;;
  *"/reviews"*) file=reviews ;;
  *"/compare/"*) file=compare ;;
  *"/comments"*) file=comments ;;
  *"/pulls/"*) file=pr ;;
  *) echo "unexpected gh call: $*" >&2; exit 9 ;;
esac
jq -r "$filter" "$FIXTURES/$file.json"
`;

/** The step's `run: |` block, dedented: the script the runner executes. */
function stepScript(): string {
  const lines = readFileSync(PING, "utf8").split("\n");
  const start = lines.findIndex((l) => /^\s*run: \|\s*$/.test(l));
  const runIndent = lines[start].search(/\S/);
  const block: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== "" && line.search(/\S/) <= runIndent) break;
    block.push(line);
  }
  const indent = block.find((l) => l.trim() !== "")!.search(/\S/);
  return block.map((l) => l.slice(indent)).join("\n");
}

function stepEnv(name: string): string {
  const match = readFileSync(PING, "utf8").match(new RegExp(`^\\s*${name}: (.+)$`, "m"));
  return match![1].trim();
}

const check = (name: string, conclusion: string | null = "success", suite = 1) => ({
  name,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  check_suite: { id: suite },
});

const summary = (head = HEAD, questions = 0) => ({
  body: `factory-review: head=${head} door=two-way commits=0 questions=${questions} cycle=1/10\n\nprose`,
});

const GREEN: Record<string, unknown> = {
  commit_pulls: [{ number: 7 }],
  runs: {
    workflow_runs: [
      { name: "agent reviews", status: "completed", check_suite_id: 1 },
      { name: "CI green ping", status: "in_progress", check_suite_id: 9 },
    ],
  },
  checks: {
    check_runs: [check("review / fire"), check("Vercel", "success", 2), check("ping", null, 9)],
  },
  status: { statuses: [{ context: "Vercel", state: "success" }] },
  comments: [{ body: "looks fine" }],
  pr: { state: "open", draft: false, head: { sha: HEAD } },
  reviews: [{ body: "a person's review" }, summary()],
  compare: { behind_by: 0, commits: [] },
};

let sandbox: string;

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "ci-green-ping-"));
  mkdirSync(join(sandbox, "bin"));
  mkdirSync(join(sandbox, "fixtures"));
  writeFileSync(join(sandbox, "bin", "gh"), STUB);
  chmodSync(join(sandbox, "bin", "gh"), 0o755);
  writeFileSync(join(sandbox, "step.sh"), stepScript());
});

afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

function ping(overrides: Record<string, unknown> = {}): { out: string; posted: string[] } {
  for (const [name, data] of Object.entries({ ...GREEN, ...overrides })) {
    writeFileSync(join(sandbox, "fixtures", `${name}.json`), JSON.stringify(data));
  }
  const out = execFileSync("bash", [join(sandbox, "step.sh")], {
    cwd: sandbox,
    encoding: "utf8",
    timeout: 60_000,
    env: {
      NODE_ENV: "test",
      PATH: `${join(sandbox, "bin")}:${process.env.PATH}`,
      POSTED: join(sandbox, "posted"),
      FIXTURES: join(sandbox, "fixtures"),
      GH_TOKEN: "gh-test",
      REPO: "BenJerrysUpenn/crm-app",
      HEAD_SHA: HEAD,
      PR_NUMBERS: "7",
      GITHUB_WORKFLOW: "CI green ping",
      REVIEW_REQUIRED: stepEnv("REVIEW_REQUIRED"),
      LENSES: stepEnv("LENSES"),
    },
  });
  const posted = readdirSync(sandbox)
    .filter((f) => f.startsWith("posted."))
    .sort()
    .map((f) => readFileSync(join(sandbox, f), "utf8"));
  return { out, posted };
}

describe.skipIf(!hasJq)("CI green ping", () => {
  it("posts one comment naming the commit when every check is green and the review is clear", () => {
    const { out, posted } = ping();
    expect(posted).toEqual([CLEAR_TEXT]);
    expect(out).toContain("#7: pinged for 0123456");
  });

  it("waits for a review summary before pinging, however green the checks", () => {
    const { out, posted } = ping({ reviews: [{ body: "a person's review" }] });
    expect(posted).toEqual([]);
    expect(out).toContain("#7: no review summary yet");
  });

  it("names the open questions when the current summary has some", () => {
    const { posted } = ping({ reviews: [summary(HEAD, 2)] });
    expect(posted).toEqual([
      "CI green on `0123456`: all 2 checks passed, review has 2 open question(s). " +
        `Answer them, then merge if the door is two-way.\n\n<!-- ci-green-ping sha=${HEAD} questions=2 -->`,
    ]);
  });

  it("posts nothing while a check is red", () => {
    const { out, posted } = ping({
      checks: { check_runs: [check("review / fire"), check("Vercel", "failure", 2)] },
    });
    expect(posted).toEqual([]);
    expect(out).toContain("not green on 0123456: Vercel=failure");
  });

  it("treats a summary for an older head as current when only review-lens commits follow it", () => {
    const compare = (message: string) => ({ behind_by: 0, commits: [{ commit: { message } }] });
    const { posted } = ping({
      reviews: [summary(OLD)],
      compare: compare("Tidy\n\nAgent-Review: documentation"),
    });
    expect(posted).toEqual([CLEAR_TEXT]);
  });

  it("does not ping on a summary for an older head when the implementer pushed after it", () => {
    const { out, posted } = ping({
      reviews: [summary(OLD)],
      compare: { behind_by: 0, commits: [{ commit: { message: "Implementer work" } }] },
    });
    expect(posted).toEqual([]);
    expect(out).toContain("#7: review is for fedcba9, not current");
  });

  it("does not ping twice for the same commit", () => {
    const { out, posted } = ping({ comments: [{ body: `CI green on \`0123456\`\n\n${MARKER}` }] });
    expect(posted).toEqual([]);
    expect(out).toContain("#7: already pinged for 0123456");
  });
});

it("fires on a workflow this repository actually has, so the review fire wakes it", () => {
  // The workflow file is itself the artefact: a renamed agent-reviews.yml
  // would leave the ping listening for a run that never comes.
  const names = readdirSync(WORKFLOWS)
    .filter((f) => f.endsWith(".yml"))
    .map((f) => readFileSync(join(WORKFLOWS, f), "utf8").match(/^name: (.+)$/m)![1].trim());
  const listened = readFileSync(PING, "utf8").match(/^\s*workflows: \[(.+)\]$/m)![1];
  const workflows = [...listened.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  expect(workflows).toEqual(["agent reviews"]);
  for (const workflow of workflows) expect(names).toContain(workflow);
});
