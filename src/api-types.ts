// Shapes exchanged between the browser and the loopback testnet service (tools/testnet.ts).
import type { Letter } from "./core/scenario";

export interface ExecutionConfig {
  /** Key of C_VARIANTS. */
  cVariant: string;
  /** Letters removed (withdrawn or not offered). */
  removed: Letter[];
  /** Amended unit amounts for hypothetical commitments (1..99). */
  amended: Partial<Record<Letter, number>>;
}

export interface ServiceStatus {
  configured: boolean;
  network: "Stellar Testnet";
  contractId?: string;
  wasmSha256?: string;
  message: string;
  budget?: { perDay: number; remainingToday: number; perClientPerHour: number; busy: boolean };
}

export interface PreparedMember {
  letter: Letter;
  id: string;
  owner: string;
  beneficiary: string;
  amountStroops: string;
  status: string;
  condition: string;
  /** Complete registered condition, node by node (see conditionTerms in mechanism.ts). */
  conditionTerms: string[];
}

export interface PreparedRun {
  runId: string;
  groupId: string;
  expiresAt: string;
  ledgerTime: string;
  proposals: { letters: string; coalition: string[] }[];
  selected: { letters: string; coalition: string[]; members: PreparedMember[]; digest: string; digestVersion: string };
}

export interface ExecutionEvidence {
  network: "Stellar Testnet";
  localSimulation: false;
  contractId: string;
  runId: string;
  letters: string;
  coalition: string[];
  digest: string;
  /** The same digest from three sources, compared before any owner signed. */
  digestCheck: { prepared: string; fromRegisteredTerms: string; contractView: string; requestedInAuthEntries: string[] };
  groupId: string;
  groupTransactionHash: string;
  registrationHashes: Record<string, string>;
  settlementHash: string;
  settlementUrl: string;
  ledger: number;
  returnValueStroops: string;
  transfers: { letter: string; id: string; from: string; to: string; amountStroops: string }[];
  balancesBeforeSettlementStroops: Record<string, string>;
  balancesAfterStroops: Record<string, string>;
  statesAfter: Record<string, string>;
  events: unknown[];
  resources: unknown;
}
