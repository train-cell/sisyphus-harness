/**
 * The demo's report, in plain text or as one JSON object (plan H12). Both carry the same words: the
 * REPLAY notice, the project, the checks, the cost units and the scores. Times stay under `timing`, the
 * only field that two runs may differ in. `failuresOf` decides alone whether the demo passed.
 */
import type { CostUnits } from "./cost.ts";
import type { PhaseResult } from "./story.ts";

export const NOTICE =
  "REPLAY, not a real model: the agent in this run plays recorded turns from a cassette. It shows that the harness works, not how well a model performs.";

export interface ScoreLine {
  candidate: string;
  grade: string;
  reasons: string[];
  expectedGrade: string;
  expectedReasons: string[];
  asExpected: boolean;
}

export interface DemoReport {
  project: { path: string; branch: string; contractRevision: number };
  phases: PhaseResult[];
  checks: Array<{ checkId: string; outcome: string; detail: string }>;
  cost: CostUnits;
  receipts: { count: number; valid: boolean; terminalState: string };
  turns: { played: number; total: number; outOfOrder: number };
  scores: ScoreLine[];
  /** The mock gateway of both candidates. `outgoing` says what tried to leave the machine, if anything. */
  channel: { mode: string; answers: number; delivered: number; outgoing: string | null };
  network: {
    requested: boolean;
    mechanism: string | null;
    external: string | null;
    loopback: string | null;
    passed: boolean | null;
  };
  /** Everything that is wrong. The demo passed when this list is empty. */
  failures: string[];
  timing: { wallMs: number };
}

/** What a complete demo must show. Each entry is one reason for exit code 1. */
export function failuresOf(report: Omit<DemoReport, "failures">): string[] {
  const failures: string[] = [];
  const need = (held: boolean, text: string): void => {
    if (!held) failures.push(text);
  };
  need(report.phases.map((phase) => phase.id).join("") === "abcd", "not all four phases ran");
  for (const phase of report.phases)
    for (const [name, held] of Object.entries(phase.checks))
      need(held, `phase ${phase.id}: ${name}`);
  need(report.checks.length > 0, "no acceptance check ran");
  for (const check of report.checks)
    need(check.outcome === "passed", `check ${check.checkId}: ${check.outcome}`);
  const { receipts, turns, channel, network } = report;
  need(receipts.count === 1, `${receipts.count} receipts instead of one`);
  need(receipts.valid, "the receipt is not valid");
  need(receipts.terminalState === "succeeded", `the run ended as ${receipts.terminalState}`);
  need(turns.outOfOrder === 0, `${turns.outOfOrder} turns played out of order`);
  need(turns.played === turns.total, `${turns.played} of ${turns.total} turns played`);
  need(report.scores.length > 0, "nothing was scored");
  for (const score of report.scores)
    need(score.asExpected, `${score.candidate} was not graded as expected`);
  need(channel.delivered === channel.answers, "an answer was not delivered");
  need(channel.outgoing === null, channel.outgoing ?? "");
  need(!network.requested || network.passed === true, "the network is not blocked");
  return failures;
}

function tokens(value: number | null): string {
  return value === null ? "unknown" : `${value} tokens`;
}

export function renderText(report: DemoReport): string {
  const lines: string[] = [NOTICE, ""];
  lines.push(
    `Project: ${report.project.path} · branch ${report.project.branch} · contract revision ${report.project.contractRevision}`,
  );
  lines.push("Phases:");
  for (const phase of report.phases) {
    lines.push(`  ${phase.id} ${phase.ok ? "ok  " : "FAIL"} ${phase.title}`);
  }
  lines.push("Answers:");
  for (const phase of report.phases) {
    lines.push(`  ${phase.id}: ${phase.answer.split("\n").join(" / ")}`);
  }
  for (const check of report.checks) {
    lines.push(`Checks: ${check.checkId} ${check.outcome} (${check.detail})`);
  }
  const unknown =
    report.cost.source === "local_unpriced"
      ? "the cassette has no price"
      : "a token count or its price is unknown";
  const costText =
    report.cost.usd === null
      ? `cost unknown (${unknown})`
      : `cost ${report.cost.usd} USD (${report.cost.source})`;
  lines.push(
    `Cost: input ${tokens(report.cost.input)} · fresh ${tokens(report.cost.fresh)} · cached ${tokens(report.cost.cached)} · output ${tokens(report.cost.output)} · ${costText}`,
  );
  lines.push(
    `Receipt: ${report.receipts.count} ResultReceipt, ${report.receipts.valid ? "valid" : "INVALID"}, terminal ${report.receipts.terminalState}`,
  );
  lines.push(
    `Turns: ${report.turns.played} of ${report.turns.total} played, ${report.turns.outOfOrder} out of order`,
  );
  lines.push(
    `Channel: ${report.channel.mode} gateway, ${report.channel.delivered} of ${report.channel.answers} answers delivered, ${report.channel.outgoing ?? "nothing tried to leave the machine"}`,
  );
  lines.push("Scoring:");
  for (const score of report.scores) {
    const reasons = score.reasons.length === 0 ? "no reasons" : score.reasons.join(", ");
    lines.push(
      `  ${score.candidate}: ${score.grade} (${reasons}) ${score.asExpected ? "as expected" : `NOT as expected: want ${score.expectedGrade} ${score.expectedReasons.join(", ") || "no reasons"}`}`,
    );
  }
  if (report.network.requested) {
    lines.push(
      `Network: external ${report.network.external ?? "not probed"}, loopback ${report.network.loopback ?? "not probed"} (${report.network.mechanism ?? "no mechanism"}) ${report.network.passed ? "ok" : "FAIL"}`,
    );
  } else {
    lines.push("Network: not checked (scripts/demo.sh --blocked-network runs the check)");
  }
  for (const failure of report.failures) lines.push(`FAIL ${failure}`);
  lines.push(`Result: ${report.failures.length === 0 ? "ok" : "FAILED"}`);
  return `${lines.join("\n")}\n`;
}

export function renderJson(report: DemoReport): string {
  const value = {
    notice: NOTICE,
    project: {
      path: report.project.path,
      branch: report.project.branch,
      contract_revision: report.project.contractRevision,
    },
    phases: report.phases.map((phase) => ({
      id: phase.id,
      title: phase.title,
      ok: phase.ok,
      checks: phase.checks,
      answer: phase.answer,
    })),
    checks: report.checks.map((check) => ({
      check_id: check.checkId,
      outcome: check.outcome,
      detail: check.detail,
    })),
    cost: {
      unit: "tokens",
      input: report.cost.input,
      fresh: report.cost.fresh,
      cached: report.cost.cached,
      output: report.cost.output,
      cost_usd: report.cost.usd,
      cost_source: report.cost.source,
    },
    receipts: {
      count: report.receipts.count,
      valid: report.receipts.valid,
      terminal_state: report.receipts.terminalState,
    },
    turns: {
      played: report.turns.played,
      total: report.turns.total,
      out_of_order: report.turns.outOfOrder,
    },
    scores: report.scores.map((score) => ({
      candidate: score.candidate,
      grade: score.grade,
      reasons: score.reasons,
      expected: { grade: score.expectedGrade, reasons: score.expectedReasons },
      as_expected: score.asExpected,
    })),
    channel: report.channel,
    network: {
      requested: report.network.requested,
      mechanism: report.network.mechanism,
      external: report.network.external,
      loopback: report.network.loopback,
      passed: report.network.passed,
    },
    ok: report.failures.length === 0,
    failures: report.failures,
    timing: { wall_ms: report.timing.wallMs },
  };
  return `${JSON.stringify(value, null, 2)}\n`;
}
