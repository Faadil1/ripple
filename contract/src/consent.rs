//! Phase 4D: consent integrity. Owners authorise a digest that binds every coalition
//! member's registered condition to its commitment ID, so consent collected for one set
//! of conditional terms can never settle a coalition registered under different ones.
extern crate std;

use super::*;
use crate::test::{Fx, EXPIRY};
use soroban_sdk::{
    testutils::{Address as _, MockAuth, MockAuthInvoke},
    vec, IntoVal,
};

/// A four-member ring A -> B -> C -> D -> A across three beneficiaries, with every ID
/// predicted (content-addressed) but nothing registered yet, so consent can be collected
/// on prepared terms first, as the service does for hypothetical members.
struct Ring {
    fx: Fx,
    group: BytesN<32>,
    owners: [Address; 4],
    beneficiaries: [Address; 4],
    amounts: [i128; 4],
    ids: [BytesN<32>; 4],
    /// Spare ID (E) for substitution attacks: same group, different owner.
    spare: BytesN<32>,
    spare_owner: Address,
}

impl Ring {
    fn new() -> Ring {
        let fx = Fx::new();
        let residents = fx.funded(1_000);
        let carpenter = fx.funded(1_000);
        let barge = fx.funded(1_000);
        let mill = Address::generate(&fx.env);
        let cannery = fx.funded(1_000);
        let market = fx.funded(1_000);
        let group = fx.group(
            &[&residents, &carpenter, &barge, &cannery, &market],
            &[&carpenter, &barge, &mill],
        );
        let owners = [
            residents.clone(),
            carpenter.clone(),
            barge.clone(),
            cannery.clone(),
        ];
        let beneficiaries = [carpenter.clone(), barge.clone(), mill, barge.clone()];
        let amounts = [40, 35, 25, 10];
        let ids = [0, 1, 2, 3].map(|i| {
            fx.predict(
                &group,
                &owners[i],
                &beneficiaries[i],
                amounts[i],
                i as u64 + 1,
            )
        });
        let spare = fx.predict(&group, &market, &barge, 4, 5);
        Ring {
            fx,
            group,
            owners,
            beneficiaries,
            amounts,
            ids,
            spare,
            spare_owner: market,
        }
    }

    /// Prepared conditions: A requires B, B requires C, C requires D, D requires A.
    fn prepared(&self, i: usize) -> Vec<Node> {
        self.fx.requires(&self.ids[(i + 1) % 4])
    }

    fn coalition(&self) -> Vec<BytesN<32>> {
        self.fx
            .canonical(&[&self.ids[0], &self.ids[1], &self.ids[2], &self.ids[3]])
    }

    /// `(id, condition)` pairs in canonical order for the given conditions.
    fn terms(&self, conds: &[Vec<Node>; 4]) -> Vec<(BytesN<32>, Vec<Node>)> {
        let mut out = Vec::new(&self.fx.env);
        for id in self.coalition().iter() {
            let i = self.ids.iter().position(|x| *x == id).unwrap();
            out.push_back((id.clone(), conds[i].clone()));
        }
        out
    }

    fn prepared_conds(&self) -> [Vec<Node>; 4] {
        [0, 1, 2, 3].map(|i| self.prepared(i))
    }

    /// The digest owners sign off-chain for the given terms, via the pure helper.
    fn consent(&self, conds: &[Vec<Node>; 4]) -> BytesN<32> {
        self.fx
            .client()
            .consent_digest(&self.group, &self.terms(conds))
    }

    /// Register all four members with the given conditions (owners authorise registration).
    fn register(&self, conds: &[Vec<Node>; 4]) {
        self.fx.env.mock_all_auths();
        for i in 0..4 {
            let id = self.fx.register(
                &self.group,
                &self.owners[i],
                &self.beneficiaries[i],
                self.amounts[i],
                i as u64 + 1,
                conds[i].clone(),
            );
            assert_eq!(
                id, self.ids[i],
                "payment ID does not depend on the condition"
            );
        }
    }

    /// Attempt settlement where each distinct owner has authorised exactly `digest`.
    fn settle_with(&self, digest: &BytesN<32>) -> bool {
        let env = &self.fx.env;
        let args: Vec<Val> = vec![env, digest.clone().into_val(env)];
        let inv = MockAuthInvoke {
            contract: &self.fx.contract,
            fn_name: "settle",
            args,
            sub_invokes: &[],
        };
        let auths: std::vec::Vec<MockAuth> = self
            .owners
            .iter()
            .map(|a| MockAuth {
                address: a,
                invoke: &inv,
            })
            .collect();
        env.mock_auths(&auths);
        self.fx.client().try_settle(&self.coalition()).is_ok()
    }

    fn all_escrowed(&self) -> bool {
        self.ids
            .iter()
            .all(|id| self.fx.client().get_commitment(id).unwrap().status == Status::Escrowed)
    }
}

/// A condition with the same meaning as `requires(x)` but a different encoding.
fn requires_wrapped(env: &Env, x: &BytesN<32>) -> Vec<Node> {
    vec![
        env,
        Node::Requires(x.clone()),
        Node::Always,
        Node::All(vec![env, 0, 1]),
    ]
}

/// The retired version 1 digest (contract, group, IDs only), reproduced here to prove
/// that consent given under it is refused.
fn legacy_v1_digest(
    env: &Env,
    contract: &Address,
    group: &BytesN<32>,
    ids: &Vec<BytesN<32>>,
) -> BytesN<32> {
    let preimage = (
        Symbol::new(env, "ripple_settle_v1"),
        contract.clone(),
        group.clone(),
        ids.clone(),
    );
    env.crypto().sha256(&preimage.to_xdr(env)).to_bytes()
}

#[test]
fn identical_payment_terms_with_different_conditions_keep_the_id_but_change_the_digest() {
    let r = Ring::new();
    let env = &r.fx.env;
    // The ID is a function of payment terms only: the condition is not an input.
    let id_a = r.fx.client().commitment_id(
        &r.group,
        &r.owners[0],
        &r.beneficiaries[0],
        &r.fx.token,
        &40,
        &EXPIRY,
        &1,
    );
    assert_eq!(id_a, r.ids[0]);
    let base = r.prepared_conds();
    let mut alt = r.prepared_conds();
    alt[0] = requires_wrapped(env, &r.ids[1]);
    assert_ne!(r.consent(&base), r.consent(&alt));
    // Registering under the alternative condition yields the same payment ID.
    r.register(&alt);
    assert_eq!(r.fx.client().get_commitment(&r.ids[0]).unwrap().id, id_a);
    // The authoritative digest is computed from what was registered.
    assert_eq!(
        r.fx.client().settlement_digest(&r.coalition()),
        r.consent(&alt)
    );
}

#[test]
fn consent_for_one_condition_cannot_authorise_an_alternative_condition() {
    let r = Ring::new();
    let env = &r.fx.env;
    let prepared = r.prepared_conds();
    let consent = r.consent(&prepared);
    // D's owner registers the same payment under a different (looser) condition.
    let mut registered = r.prepared_conds();
    registered[3] = r.fx.always();
    r.register(&registered);
    let before = r.fx.balance(&r.fx.contract);
    assert!(!r.settle_with(&consent));
    assert_eq!(r.fx.balance(&r.fx.contract), before);
    assert!(r.all_escrowed());
    // Consent on the registered terms does settle: the cycle remains executable.
    assert!(r.settle_with(&r.consent(&registered)));
    assert_eq!(r.fx.balance(&r.fx.contract), before - 110);
    let _ = env;
}

#[test]
fn changing_any_members_condition_invalidates_collected_consent() {
    for i in 0..4 {
        let r = Ring::new();
        let consent = r.consent(&r.prepared_conds());
        let mut registered = r.prepared_conds();
        // Same meaning, different registered encoding: still not what was signed.
        registered[i] = requires_wrapped(&r.fx.env, &r.ids[(i + 1) % 4]);
        r.register(&registered);
        assert!(
            !r.settle_with(&consent),
            "member {i}: stale consent must not settle"
        );
        assert!(r.all_escrowed());
        assert!(r.settle_with(&r.consent(&registered)));
    }
}

#[test]
fn every_member_condition_change_yields_a_distinct_digest() {
    let r = Ring::new();
    let base = r.consent(&r.prepared_conds());
    let mut seen = std::vec![base.clone()];
    for i in 0..4 {
        let mut c = r.prepared_conds();
        c[i] = requires_wrapped(&r.fx.env, &r.ids[(i + 1) % 4]);
        let d = r.consent(&c);
        assert!(!seen.contains(&d));
        seen.push(d);
    }
}

#[test]
fn forward_reference_substitution_cannot_reuse_consent() {
    let r = Ring::new();
    let env = &r.fx.env;
    // Prepared: C requires D (a forward reference to a not-yet-registered commitment).
    let consent = r.consent(&r.prepared_conds());
    // Malicious registration: C instead requires D OR the spare commitment E, which the
    // signers never agreed to. The coalition's IDs and payments are unchanged.
    let mut registered = r.prepared_conds();
    registered[2] = vec![
        env,
        Node::Requires(r.ids[3].clone()),
        Node::Requires(r.spare.clone()),
        Node::Any(vec![env, 0, 1]),
    ];
    r.register(&registered);
    assert!(!r.settle_with(&consent));
    assert!(r.all_escrowed());

    // A substituted reference to a different commitment is likewise refused, even if
    // that commitment is then registered and included.
    let r2 = Ring::new();
    let consent2 = r2.consent(&r2.prepared_conds());
    let mut sub = r2.prepared_conds();
    sub[2] = r2.fx.requires(&r2.spare);
    r2.register(&sub);
    r2.fx.env.mock_all_auths();
    r2.fx.register(
        &r2.group,
        &r2.spare_owner,
        &r2.beneficiaries[3],
        4,
        5,
        r2.fx.requires(&r2.ids[0]),
    );
    assert!(!r2.settle_with(&consent2));
    assert!(r2.all_escrowed());
}

#[test]
fn swapped_or_reordered_condition_bindings_do_not_verify() {
    let r = Ring::new();
    let env = &r.fx.env;
    let prepared = r.prepared_conds();
    let honest = r.terms(&prepared);
    // Same IDs and same multiset of conditions, but two conditions swapped between members.
    let mut swapped = honest.clone();
    let (id0, c0) = honest.get(0).unwrap();
    let (id1, c1) = honest.get(1).unwrap();
    swapped.set(0, (id0, c1));
    swapped.set(1, (id1, c0));
    let d_honest = r.fx.client().consent_digest(&r.group, &honest);
    let d_swapped = r.fx.client().consent_digest(&r.group, &swapped);
    assert_ne!(d_honest, d_swapped);
    // Same pairs in a different order: a different digest, which settle never computes.
    let mut reversed = Vec::new(env);
    for t in honest.iter().rev() {
        reversed.push_back(t);
    }
    let d_reversed = r.fx.client().consent_digest(&r.group, &reversed);
    assert_ne!(d_honest, d_reversed);

    r.register(&prepared);
    assert!(!r.settle_with(&d_swapped));
    assert!(!r.settle_with(&d_reversed));
    // A non-canonical ID order is rejected outright.
    let mut rev_ids = Vec::new(env);
    for id in r.coalition().iter().rev() {
        rev_ids.push_back(id);
    }
    env.mock_all_auths();
    assert_eq!(
        r.fx.client().try_settle(&rev_ids).unwrap_err(),
        Ok(Error::NonCanonicalCoalition)
    );
    assert!(r.all_escrowed());
    assert!(r.settle_with(&d_honest));
}

#[test]
fn consent_under_the_retired_v1_digest_is_refused() {
    let r = Ring::new();
    let env = &r.fx.env;
    let prepared = r.prepared_conds();
    r.register(&prepared);
    let v1 = legacy_v1_digest(env, &r.fx.contract, &r.group, &r.coalition());
    assert_ne!(v1, r.consent(&prepared));
    assert!(!r.settle_with(&v1));
    assert!(r.all_escrowed());
    assert!(r.settle_with(&r.consent(&prepared)));
}

#[test]
fn consent_is_replay_safe_after_settlement() {
    let r = Ring::new();
    let prepared = r.prepared_conds();
    let consent = r.consent(&prepared);
    r.register(&prepared);
    assert!(r.settle_with(&consent));
    // The same consent cannot settle the same coalition again.
    r.fx.env.mock_all_auths();
    assert_eq!(
        r.fx.client().try_settle(&r.coalition()).unwrap_err(),
        Ok(Error::WrongStatus)
    );
}

#[test]
fn settlement_digest_view_rejects_bad_input() {
    let r = Ring::new();
    r.register(&r.prepared_conds());
    let env = &r.fx.env;
    assert_eq!(
        r.fx.client()
            .try_settlement_digest(&Vec::new(env))
            .unwrap_err(),
        Ok(Error::EmptyCoalition)
    );
    let mut unknown = r.coalition();
    unknown.push_back(BytesN::from_array(env, &[0xff; 32]));
    assert_eq!(
        r.fx.client().try_settlement_digest(&unknown).unwrap_err(),
        Ok(Error::UnknownCommitment)
    );
}

// ---------------------------------------------------------------------------
// Known-answer vectors shared with TypeScript (fixtures/kat-consent.json). The
// TypeScript suite checks the same vectors with the SDK encoder and with an
// independent hand-written XDR encoder.

fn kat_node(env: &Env, j: &serde_json::Value) -> Node {
    let s = |k: &str| j[k].as_str().unwrap();
    match s("kind") {
        "always" => Node::Always,
        "requires" => Node::Requires(hex32(env, s("id"))),
        "funding" => Node::Funding(FundingReq {
            recipient: Address::from_str(env, s("recipient")),
            asset: Address::from_str(env, s("asset")),
            min_amount: s("minAmount").parse().unwrap(),
            measure: if s("measure") == "gross" {
                FundingMeasure::Gross
            } else {
                FundingMeasure::Net
            },
        }),
        k => {
            let mut children = Vec::new(env);
            for c in j["children"].as_array().unwrap() {
                children.push_back(c.as_u64().unwrap() as u32);
            }
            if k == "all" {
                Node::All(children)
            } else {
                Node::Any(children)
            }
        }
    }
}

fn hex32(env: &Env, h: &str) -> BytesN<32> {
    let mut b = [0u8; 32];
    for (i, byte) in b.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&h[2 * i..2 * i + 2], 16).unwrap();
    }
    BytesN::from_array(env, &b)
}

fn to_hex(b: &BytesN<32>) -> std::string::String {
    b.to_array()
        .iter()
        .map(|x| std::format!("{:02x}", x))
        .collect()
}

#[test]
fn known_answer_consent_digests_match_fixture() {
    let env = crate::test_env();
    let doc: serde_json::Value =
        serde_json::from_str(include_str!("../../fixtures/kat-consent.json")).unwrap();
    let mut checked = 0;
    for v in doc["vectors"].as_array().unwrap() {
        let contract = Address::from_str(&env, v["contract"].as_str().unwrap());
        let group = hex32(&env, v["group"].as_str().unwrap());
        let mut members = Vec::new(&env);
        for m in v["members"].as_array().unwrap() {
            let mut cond = Vec::new(&env);
            for n in m["condition"].as_array().unwrap() {
                cond.push_back(kat_node(&env, n));
            }
            members.push_back((hex32(&env, m["id"].as_str().unwrap()), cond));
        }
        let got = to_hex(&settlement_digest(&env, &contract, &group, &members));
        assert_eq!(
            got,
            v["digest"].as_str().unwrap(),
            "vector {}",
            v["name"].as_str().unwrap()
        );
        checked += 1;
    }
    let legacy = &doc["legacyV1"];
    let contract = Address::from_str(&env, legacy["contract"].as_str().unwrap());
    let group = hex32(&env, legacy["group"].as_str().unwrap());
    let mut ids = Vec::new(&env);
    for id in legacy["ids"].as_array().unwrap() {
        ids.push_back(hex32(&env, id.as_str().unwrap()));
    }
    assert_eq!(
        to_hex(&legacy_v1_digest(&env, &contract, &group, &ids)),
        legacy["digest"].as_str().unwrap()
    );
    std::println!("KAT consent vectors checked: {checked} (+1 legacy v1)");
}
