import type { Commitment } from "./mechanism";

export const NOW = 1_798_080_000; // Fixed judging clock; deterministic scenario replay.

const anchorCondition = { kind: "funding_roles" as const, minAmount: 109, requiredRoles: ["steward"] };

export const scenarios: Record<string, { title: string; description: string; targetIds: string[]; commitments: Commitment[] }> = {
  estuary: {
    title: "Reopen the shared estuary dock",
    description: "A neighborhood dock can reopen when 100 units of repair commitments are joined by at least 9 more units and a steward.",
    targetIds: ["dock-60", "dock-40"],
    commitments: [
      { id: "dock-60", participantId: "synthetic-residents", participantLabel: "Residents (synthetic)", roles: ["resident"], beneficiary: "estuary-coop", groupId: "estuary-dock", asset: "TEST", amount: 60, conditions: anchorCondition, expiresAt: NOW + 86_400, status: "available", synthetic: true },
      { id: "dock-40", participantId: "synthetic-makers", participantLabel: "Makers (synthetic)", roles: ["maker"], beneficiary: "estuary-coop", groupId: "estuary-dock", asset: "TEST", amount: 40, conditions: anchorCondition, expiresAt: NOW + 86_400, status: "available", synthetic: true },
      { id: "steward-10", participantId: "synthetic-steward", participantLabel: "Steward (synthetic)", roles: ["steward"], beneficiary: "estuary-coop", groupId: "estuary-dock", asset: "TEST", amount: 10, conditions: anchorCondition, expiresAt: NOW + 86_400, status: "available", synthetic: true },
      { id: "safety-4", participantId: "synthetic-safety", participantLabel: "Safety crew (synthetic)", roles: ["steward"], beneficiary: "estuary-coop", groupId: "estuary-dock", asset: "TEST", amount: 4, conditions: anchorCondition, expiresAt: NOW + 86_400, status: "available", synthetic: true },
      { id: "inspection-5", participantId: "synthetic-inspector", participantLabel: "Inspector (synthetic)", roles: ["steward"], beneficiary: "estuary-coop", groupId: "estuary-dock", asset: "TEST", amount: 5, conditions: anchorCondition, expiresAt: NOW + 86_400, status: "available", synthetic: true },
    ],
  },
  repair: {
    title: "Repair the makers’ workshop",
    description: "Two repair pledges worth 100 TEST units are waiting for a funding threshold of 117. Discover the smaller bridge or the single-commitment route.",
    targetIds: ["shop-70", "shop-30"],
    commitments: [
      { id: "shop-70", participantId: "synthetic-makers", participantLabel: "Makers’ guild (synthetic)", roles: ["maker"], beneficiary: "makers-workshop", groupId: "repair-shop", asset: "TEST", amount: 70, conditions: { kind: "funding", minAmount: 117 }, expiresAt: NOW + 86_400, status: "available", synthetic: true },
      { id: "shop-30", participantId: "synthetic-neighbors", participantLabel: "Neighbors (synthetic)", roles: ["neighbor"], beneficiary: "makers-workshop", groupId: "repair-shop", asset: "TEST", amount: 30, conditions: { kind: "funding", minAmount: 117 }, expiresAt: NOW + 86_400, status: "available", synthetic: true },
      { id: "tool-bridge-17", participantId: "synthetic-toolmaker", participantLabel: "Toolmaker (synthetic)", roles: ["toolmaker"], beneficiary: "makers-workshop", groupId: "repair-shop", asset: "TEST", amount: 17, conditions: { kind: "funding", minAmount: 117 }, expiresAt: NOW + 86_400, status: "available", synthetic: true },
      { id: "lumber-7", participantId: "synthetic-lumber", participantLabel: "Lumber co-op (synthetic)", roles: ["supplier"], beneficiary: "makers-workshop", groupId: "repair-shop", asset: "TEST", amount: 7, conditions: { kind: "funding", minAmount: 117 }, expiresAt: NOW + 86_400, status: "available", synthetic: true },
      { id: "labor-10", participantId: "synthetic-carpenters", participantLabel: "Carpenters (synthetic)", roles: ["builder"], beneficiary: "makers-workshop", groupId: "repair-shop", asset: "TEST", amount: 10, conditions: { kind: "funding", minAmount: 117 }, expiresAt: NOW + 86_400, status: "available", synthetic: true },
    ],
  },
  clinic: {
    title: "Keep the clinic open after hours",
    description: "The evening care fund is already pledged. It needs a medic and a driver to form a workable shift. Compare a specialist team with one cross-trained commitment.",
    targetIds: ["care-25", "care-15"],
    commitments: [
      { id: "care-25", participantId: "synthetic-clinic", participantLabel: "Clinic fund (synthetic)", roles: ["coordinator"], beneficiary: "evening-clinic", groupId: "clinic-evening", asset: "TEST", amount: 25, conditions: { kind: "roles", requiredRoles: ["medic", "driver"] }, expiresAt: NOW + 86_400, status: "available", synthetic: true },
      { id: "care-15", participantId: "synthetic-patients", participantLabel: "Patient circle (synthetic)", roles: ["neighbor"], beneficiary: "evening-clinic", groupId: "clinic-evening", asset: "TEST", amount: 15, conditions: { kind: "roles", requiredRoles: ["medic", "driver"] }, expiresAt: NOW + 86_400, status: "available", synthetic: true },
      { id: "medic", participantId: "synthetic-medic", participantLabel: "Medic (synthetic)", roles: ["medic"], beneficiary: "evening-clinic", groupId: "clinic-evening", asset: "TEST", amount: 2, conditions: { kind: "roles", requiredRoles: ["medic", "driver"] }, expiresAt: NOW + 86_400, status: "available", synthetic: true },
      { id: "driver", participantId: "synthetic-driver", participantLabel: "Driver (synthetic)", roles: ["driver"], beneficiary: "evening-clinic", groupId: "clinic-evening", asset: "TEST", amount: 3, conditions: { kind: "roles", requiredRoles: ["medic", "driver"] }, expiresAt: NOW + 86_400, status: "available", synthetic: true },
      { id: "medic-driver", participantId: "synthetic-cross-trained", participantLabel: "Cross-trained volunteer (synthetic)", roles: ["medic", "driver"], beneficiary: "evening-clinic", groupId: "clinic-evening", asset: "TEST", amount: 8, conditions: { kind: "roles", requiredRoles: ["medic", "driver"] }, expiresAt: NOW + 86_400, status: "available", synthetic: true },
    ],
  },
};
