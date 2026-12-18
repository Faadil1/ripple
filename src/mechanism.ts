export type Condition =
  | { kind: "funding"; minAmount: number }
  | { kind: "roles"; requiredRoles: string[] }
  | { kind: "funding_roles"; minAmount: number; requiredRoles: string[] };

export type CommitmentStatus = "available" | "escrowed" | "settled" | "refunded";

export interface Commitment {
  id: string;
  participantId: string;
  participantLabel: string;
  roles: string[];
  beneficiary: string;
  groupId: string;
  asset: string;
  amount: number;
  conditions: Condition;
  expiresAt: number;
  status: CommitmentStatus;
  synthetic: boolean;
}

export interface CoalitionResult {
  feasible: boolean;
  reasons: string[];
  totalAmount: number;
  rolesPresent: string[];
  commitmentIds: string[];
}

export interface UnlockPath {
  addedCommitmentIds: string[];
  addedAmount: number;
  additionalParticipants: number;
  unlockedAmount: number;
  totalAmount: number;
  result: CoalitionResult;
}

export function validateCommitment(c: Commitment): string[] {
  const errors: string[] = [];
  if (!c.id.trim()) errors.push("Commitment ID is required.");
  if (!c.participantId.trim()) errors.push("Participant ID is required.");
  if (!c.beneficiary.trim()) errors.push("Beneficiary is required.");
  if (!c.groupId.trim()) errors.push("Cooperation group is required.");
  if (!Number.isSafeInteger(c.amount) || c.amount <= 0) errors.push("Amount must be a positive safe integer.");
  if (!Number.isSafeInteger(c.expiresAt) || c.expiresAt <= 0) errors.push("Expiration must be a positive Unix timestamp.");
  const condition = c.conditions;
  if ("minAmount" in condition && (!Number.isSafeInteger(condition.minAmount) || condition.minAmount <= 0)) {
    errors.push("Funding threshold must be a positive safe integer.");
  }
  if ("requiredRoles" in condition && (!condition.requiredRoles.length || new Set(condition.requiredRoles).size !== condition.requiredRoles.length)) {
    errors.push("Required roles must be non-empty and unique.");
  }
  return errors;
}

function conditionNeedsFunding(c: Condition): boolean {
  return c.kind === "funding" || c.kind === "funding_roles";
}

function conditionNeedsRoles(c: Condition): boolean {
  return c.kind === "roles" || c.kind === "funding_roles";
}

export function evaluateCoalition(input: Commitment[], now: number): CoalitionResult {
  const reasons: string[] = [];
  const ids = input.map((c) => c.id);
  const unique = new Set(ids);
  const commitments = [...input].sort((a, b) => a.id.localeCompare(b.id));
  const totalAmount = commitments.reduce((sum, c) => sum + c.amount, 0);
  const rolesPresent = [...new Set(commitments.flatMap((c) => c.roles))].sort();

  if (commitments.length === 0) reasons.push("No commitments selected.");
  if (unique.size !== ids.length) reasons.push("A commitment cannot appear more than once.");
  if (commitments.some((c) => validateCommitment(c).length > 0)) reasons.push("At least one commitment is malformed.");
  if (commitments.some((c) => c.status !== "available" && c.status !== "escrowed")) reasons.push("A selected commitment is no longer available for settlement.");
  if (commitments.some((c) => c.expiresAt <= now)) reasons.push("At least one commitment has expired.");

  const groupIds = new Set(commitments.map((c) => c.groupId));
  const assets = new Set(commitments.map((c) => c.asset));
  if (groupIds.size > 1) reasons.push("Commitments belong to different cooperation groups.");
  if (assets.size > 1) reasons.push("Commitments use different assets.");

  const roles = new Set(rolesPresent);
  for (const c of commitments) {
    if (c.conditions.kind !== "roles" && totalAmount < c.conditions.minAmount) {
      reasons.push(`${c.id} needs ${c.conditions.minAmount} total units; selected commitments provide ${totalAmount}.`);
    }
    if (c.conditions.kind !== "funding") {
      const missing = c.conditions.requiredRoles.filter((role) => !roles.has(role));
      if (missing.length) reasons.push(`${c.id} is waiting for role${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}.`);
    }
  }

  return { feasible: reasons.length === 0, reasons: [...new Set(reasons)], totalAmount, rolesPresent, commitmentIds: commitments.map((c) => c.id) };
}

export function findUnlockPaths(
  all: Commitment[], targetIds: string[], now: number, maxAdditional = 8,
): UnlockPath[] {
  const targets = targetIds.map((id) => all.find((c) => c.id === id)).filter((c): c is Commitment => Boolean(c));
  if (!targets.length || targets.length !== targetIds.length || targetIds.length !== new Set(targetIds).size) return [];
  const candidates = all
    .filter((c) => !targetIds.includes(c.id) && (c.status === "available" || c.status === "escrowed") && c.expiresAt > now)
    .filter((c) => c.groupId === targets[0].groupId && c.asset === targets[0].asset)
    .sort((a, b) => a.id.localeCompare(b.id));
  if (candidates.length > 16) throw new Error(`Bound exceeded: ${candidates.length} possible additions > 16.`);
  const max = Math.min(maxAdditional, candidates.length);
  const feasible: UnlockPath[] = [];

  function choose(start: number, selected: Commitment[]): void {
    const result = evaluateCoalition([...targets, ...selected], now);
    if (result.feasible) {
      feasible.push({
        addedCommitmentIds: selected.map((c) => c.id).sort(),
        addedAmount: selected.reduce((sum, c) => sum + c.amount, 0),
        additionalParticipants: new Set(selected.map((c) => c.participantId)).size,
        unlockedAmount: targets.reduce((sum, c) => sum + c.amount, 0),
        totalAmount: result.totalAmount,
        result,
      });
      return;
    }
    if (selected.length >= max) return;
    for (let i = start; i < candidates.length; i++) choose(i + 1, [...selected, candidates[i]]);
  }
  choose(0, []);

  const minimal = feasible.filter((path) => !feasible.some((other) =>
    other.addedCommitmentIds.length < path.addedCommitmentIds.length &&
    other.addedCommitmentIds.every((id) => path.addedCommitmentIds.includes(id))));
  return minimal.sort((a, b) =>
    a.addedAmount - b.addedAmount ||
    a.additionalParticipants - b.additionalParticipants ||
    a.addedCommitmentIds.length - b.addedCommitmentIds.length ||
    a.addedCommitmentIds.join(",").localeCompare(b.addedCommitmentIds.join(",")));
}

export function discoverFeasibleCoalitions(all: Commitment[], now: number, maxParticipants = 16): CoalitionResult[] {
  const candidates = all.filter((c) => (c.status === "available" || c.status === "escrowed") && c.expiresAt > now).sort((a, b) => a.id.localeCompare(b.id));
  if (candidates.length > maxParticipants) throw new Error(`Bound exceeded: ${candidates.length} commitments > ${maxParticipants}.`);
  const results: CoalitionResult[] = [];
  const total = 1 << candidates.length;
  for (let mask = 1; mask < total; mask++) {
    const coalition = candidates.filter((_, i) => mask & (1 << i));
    const result = evaluateCoalition(coalition, now);
    if (result.feasible) results.push(result);
  }
  return results.sort((a, b) => a.commitmentIds.length - b.commitmentIds.length || a.commitmentIds.join(",").localeCompare(b.commitmentIds.join(",")));
}
