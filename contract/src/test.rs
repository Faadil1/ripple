//! Contract unit tests for the Phase 4C mechanism.
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger, MockAuth, MockAuthInvoke},
    token::StellarAssetClient,
    vec, IntoVal,
};

pub const NOW: u64 = 1_000;
pub const EXPIRY: u64 = NOW + 86_400;

pub struct Fx {
    pub env: Env,
    pub contract: Address,
    pub token: Address,
}

impl Fx {
    pub fn new() -> Fx {
        let env = crate::test_env();
        env.mock_all_auths();
        env.ledger().with_mut(|l| l.timestamp = NOW);
        let admin = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(admin).address();
        let contract = env.register(RippleEscrow, ());
        Fx {
            env,
            contract,
            token,
        }
    }

    pub fn client(&self) -> RippleEscrowClient<'_> {
        RippleEscrowClient::new(&self.env, &self.contract)
    }

    pub fn funded(&self, amount: i128) -> Address {
        let a = Address::generate(&self.env);
        StellarAssetClient::new(&self.env, &self.token).mint(&a, &amount);
        a
    }

    pub fn balance(&self, a: &Address) -> i128 {
        token::Client::new(&self.env, &self.token).balance(a)
    }

    pub fn group(&self, participants: &[&Address], recipients: &[&Address]) -> BytesN<32> {
        let creator = Address::generate(&self.env);
        let mut p = Vec::new(&self.env);
        for a in participants {
            p.push_back((*a).clone());
        }
        let mut r = Vec::new(&self.env);
        for a in recipients {
            r.push_back((*a).clone());
        }
        self.client()
            .create_group(&creator, &7, &self.token, &p, &r)
    }

    /// Predict the content-addressed ID for these terms.
    pub fn predict(
        &self,
        group: &BytesN<32>,
        owner: &Address,
        beneficiary: &Address,
        amount: i128,
        nonce: u64,
    ) -> BytesN<32> {
        self.client().commitment_id(
            group,
            owner,
            beneficiary,
            &self.token,
            &amount,
            &EXPIRY,
            &nonce,
        )
    }

    pub fn register(
        &self,
        group: &BytesN<32>,
        owner: &Address,
        beneficiary: &Address,
        amount: i128,
        nonce: u64,
        condition: Vec<Node>,
    ) -> BytesN<32> {
        self.client().register(
            owner,
            group,
            beneficiary,
            &amount,
            &EXPIRY,
            &nonce,
            &condition,
        )
    }

    pub fn canonical(&self, ids: &[&BytesN<32>]) -> Vec<BytesN<32>> {
        let mut v: std::vec::Vec<BytesN<32>> = ids.iter().map(|x| (*x).clone()).collect();
        v.sort();
        let mut out = Vec::new(&self.env);
        for x in v {
            out.push_back(x);
        }
        out
    }

    pub fn always(&self) -> Vec<Node> {
        vec![&self.env, Node::Always]
    }

    pub fn requires(&self, id: &BytesN<32>) -> Vec<Node> {
        vec![&self.env, Node::Requires(id.clone())]
    }

    pub fn funding(&self, recipient: &Address, min: i128, measure: FundingMeasure) -> Vec<Node> {
        vec![
            &self.env,
            Node::Funding(FundingReq {
                recipient: recipient.clone(),
                asset: self.token.clone(),
                min_amount: min,
                measure,
            }),
        ]
    }
}

/// Hidden Cooperation / 001 in the contract harness. Returns ids A..F (D, E, F registered).
pub struct Hidden {
    pub fx: Fx,
    pub ids: [BytesN<32>; 6],
    pub residents: Address,
    pub carpenter: Address,
    pub barge: Address,
    pub mill: Address,
    pub cannery: Address,
    #[allow(dead_code)]
    pub market: Address,
    #[allow(dead_code)]
    pub oyster: Address,
}

pub fn hidden_cooperation() -> Hidden {
    let fx = Fx::new();
    let residents = fx.funded(1_000);
    let carpenter = fx.funded(1_000);
    let barge = fx.funded(1_000);
    let mill = Address::generate(&fx.env);
    let cannery = fx.funded(1_000);
    let market = fx.funded(1_000);
    let oyster = fx.funded(1_000);
    let g = fx.group(
        &[&residents, &carpenter, &barge, &cannery, &market, &oyster],
        &[&carpenter, &barge, &mill],
    );
    let a = fx.predict(&g, &residents, &carpenter, 40, 1);
    let b = fx.predict(&g, &carpenter, &barge, 35, 2);
    let c = fx.predict(&g, &barge, &mill, 25, 3);
    let d = fx.predict(&g, &cannery, &barge, 10, 4);
    let e = fx.predict(&g, &market, &barge, 4, 5);
    let f = fx.predict(&g, &oyster, &barge, 5, 6);
    let env = &fx.env;
    // C: D OR (E AND F)
    let c_cond = vec![
        env,
        Node::Requires(d.clone()),
        Node::Requires(e.clone()),
        Node::Requires(f.clone()),
        Node::All(vec![env, 1, 2]),
        Node::Any(vec![env, 0, 3]),
    ];
    assert_eq!(
        fx.register(&g, &residents, &carpenter, 40, 1, fx.requires(&b)),
        a
    );
    assert_eq!(
        fx.register(&g, &carpenter, &barge, 35, 2, fx.requires(&c)),
        b
    );
    assert_eq!(fx.register(&g, &barge, &mill, 25, 3, c_cond), c);
    assert_eq!(fx.register(&g, &cannery, &barge, 10, 4, fx.requires(&a)), d);
    assert_eq!(fx.register(&g, &market, &barge, 4, 5, fx.requires(&a)), e);
    assert_eq!(fx.register(&g, &oyster, &barge, 5, 6, fx.requires(&a)), f);
    Hidden {
        fx,
        ids: [a, b, c, d, e, f],
        residents,
        carpenter,
        barge,
        mill,
        cannery,
        market,
        oyster,
    }
}

#[test]
fn hidden_cooperation_path_d_settles_cyclic_ring_across_three_beneficiaries() {
    let h = hidden_cooperation();
    let [a, b, c, d, _, _] = &h.ids;
    let fx = &h.fx;
    let coalition = fx.canonical(&[a, b, c, d]);
    assert_eq!(fx.client().settle(&coalition), 110);
    assert_eq!(fx.balance(&h.carpenter), 1_000 - 35 + 40);
    assert_eq!(fx.balance(&h.barge), 1_000 - 25 + 35 + 10);
    assert_eq!(fx.balance(&h.mill), 25);
    assert_eq!(fx.balance(&fx.contract), 9); // E and F remain escrowed
    for id in [a, b, c, d] {
        assert_eq!(
            fx.client().get_commitment(id).unwrap().status,
            Status::Settled
        );
    }
}

#[test]
fn hidden_cooperation_path_ef_settles_with_nine_additional_units() {
    let h = hidden_cooperation();
    let [a, b, c, _, e, f] = &h.ids;
    let fx = &h.fx;
    assert_eq!(fx.client().settle(&fx.canonical(&[a, b, c, e, f])), 109);
    assert_eq!(fx.balance(&h.mill), 25);
    assert_eq!(fx.balance(&h.barge), 1_000 - 25 + 35 + 4 + 5);
    assert_eq!(fx.balance(&fx.contract), 10); // D remains escrowed
}

#[test]
fn e_alone_f_alone_and_missing_members_cannot_unlock() {
    let h = hidden_cooperation();
    let [a, b, c, d, e, f] = &h.ids;
    let fx = &h.fx;
    let c_ = fx.client();
    for set in [
        fx.canonical(&[a, b, c]),
        fx.canonical(&[a, b, c, e]),
        fx.canonical(&[a, b, c, f]),
        fx.canonical(&[a, b, d]), // C removed: B unsatisfied
        fx.canonical(&[b, c, d]), // A removed: D unsatisfied
        fx.canonical(&[a, c, d]), // B removed: A unsatisfied
    ] {
        assert_eq!(
            c_.try_settle(&set).unwrap_err(),
            Ok(Error::UnsatisfiedCondition)
        );
    }
    assert_eq!(fx.balance(&fx.contract), 119);
}

#[test]
fn superset_with_both_alternatives_is_valid_but_not_minimal() {
    let h = hidden_cooperation();
    let fx = &h.fx;
    let all: std::vec::Vec<&BytesN<32>> = h.ids.iter().collect();
    assert_eq!(fx.client().settle(&fx.canonical(&all)), 119);
}

#[test]
fn and_or_semantics_and_partial_dependency_failure() {
    let fx = Fx::new();
    let env = &fx.env;
    let o1 = fx.funded(100);
    let o2 = fx.funded(100);
    let o3 = fx.funded(100);
    let r = Address::generate(env);
    let g = fx.group(&[&o1, &o2, &o3], &[&r]);
    let x2 = fx.predict(&g, &o2, &r, 5, 2);
    let x3 = fx.predict(&g, &o3, &r, 5, 3);
    // x1: x2 AND x3
    let and_cond = vec![
        env,
        Node::Requires(x2.clone()),
        Node::Requires(x3.clone()),
        Node::All(vec![env, 0, 1]),
    ];
    let x1 = fx.register(&g, &o1, &r, 5, 1, and_cond);
    fx.register(&g, &o2, &r, 5, 2, fx.always());
    fx.register(&g, &o3, &r, 5, 3, fx.always());
    assert_eq!(
        fx.client()
            .try_settle(&fx.canonical(&[&x1, &x2]))
            .unwrap_err(),
        Ok(Error::UnsatisfiedCondition)
    );
    assert_eq!(fx.client().settle(&fx.canonical(&[&x1, &x2, &x3])), 15);

    // OR: y1 needs y2 OR y3; either suffices.
    let fx = Fx::new();
    let env = &fx.env;
    let o1 = fx.funded(100);
    let o2 = fx.funded(100);
    let o3 = fx.funded(100);
    let r = Address::generate(env);
    let g = fx.group(&[&o1, &o2, &o3], &[&r]);
    let y2 = fx.predict(&g, &o2, &r, 5, 2);
    let y3 = fx.predict(&g, &o3, &r, 5, 3);
    let or_cond = vec![
        env,
        Node::Requires(y2.clone()),
        Node::Requires(y3.clone()),
        Node::Any(vec![env, 0, 1]),
    ];
    let y1 = fx.register(&g, &o1, &r, 5, 1, or_cond);
    fx.register(&g, &o2, &r, 5, 2, fx.always());
    fx.register(&g, &o3, &r, 5, 3, fx.always());
    assert_eq!(
        fx.client().try_settle(&fx.canonical(&[&y1])).unwrap_err(),
        Ok(Error::UnsatisfiedCondition)
    );
    assert_eq!(fx.client().settle(&fx.canonical(&[&y1, &y3])), 10);
}

#[test]
fn two_cycle_settles_and_a_lone_cycle_member_does_not() {
    let fx = Fx::new();
    let p = fx.funded(100);
    let q = fx.funded(100);
    let g = fx.group(&[&p, &q], &[&p, &q]);
    let pid = fx.predict(&g, &p, &q, 3, 1);
    let qid = fx.predict(&g, &q, &p, 4, 1);
    fx.register(&g, &p, &q, 3, 1, fx.requires(&qid));
    fx.register(&g, &q, &p, 4, 1, fx.requires(&pid));
    assert_eq!(
        fx.client().try_settle(&fx.canonical(&[&pid])).unwrap_err(),
        Ok(Error::UnsatisfiedCondition)
    );
    assert_eq!(fx.client().settle(&fx.canonical(&[&pid, &qid])), 7);
    assert_eq!(fx.balance(&p), 101);
    assert_eq!(fx.balance(&q), 99);
}

#[test]
fn gross_and_net_funding_are_distinct() {
    let fx = Fx::new();
    let donor = fx.funded(100);
    let project = fx.funded(100);
    let vendor = Address::generate(&fx.env);
    let g = fx.group(&[&donor, &project], &[&project, &vendor]);
    // donor: release 50 to project only if the project gets >= 50 NET from this settlement.
    let d = fx.register(
        &g,
        &donor,
        &project,
        50,
        1,
        fx.funding(&project, 50, FundingMeasure::Net),
    );
    // project pays 30 to a vendor in the same settlement.
    let v = fx.register(&g, &project, &vendor, 30, 2, fx.always());
    // Gross receipts 50 but net 20: rejected.
    assert_eq!(
        fx.client()
            .try_settle(&fx.canonical(&[&d, &v]))
            .unwrap_err(),
        Ok(Error::UnsatisfiedCondition)
    );
    // Alone: net 50.
    assert_eq!(fx.client().settle(&fx.canonical(&[&d])), 50);

    let fx = Fx::new();
    let donor = fx.funded(100);
    let project = fx.funded(100);
    let vendor = Address::generate(&fx.env);
    let g = fx.group(&[&donor, &project], &[&project, &vendor]);
    let d = fx.register(
        &g,
        &donor,
        &project,
        50,
        1,
        fx.funding(&project, 50, FundingMeasure::Gross),
    );
    let v = fx.register(&g, &project, &vendor, 30, 2, fx.always());
    assert_eq!(fx.client().settle(&fx.canonical(&[&d, &v])), 80);
}

#[test]
fn unrelated_payouts_never_count_toward_recipient_specific_funding() {
    let fx = Fx::new();
    let victim = fx.funded(100);
    let helper = fx.funded(100);
    let project = Address::generate(&fx.env);
    let other = Address::generate(&fx.env);
    let g = fx.group(&[&victim, &helper], &[&project, &other]);
    let v = fx.register(
        &g,
        &victim,
        &project,
        60,
        1,
        fx.funding(&project, 100, FundingMeasure::Gross),
    );
    let u = fx.register(&g, &helper, &other, 40, 2, fx.always());
    assert_eq!(
        fx.client()
            .try_settle(&fx.canonical(&[&v, &u]))
            .unwrap_err(),
        Ok(Error::UnsatisfiedCondition)
    );
    // A genuine payment to the project does count.
    let w = fx.register(&g, &helper, &project, 40, 3, fx.always());
    assert_eq!(fx.client().settle(&fx.canonical(&[&v, &w])), 100);
    assert_eq!(fx.balance(&project), 100);
}

#[test]
fn group_policy_is_authenticated_immutable_and_enforced() {
    let fx = Fx::new();
    let env = &fx.env;
    let creator = Address::generate(env);
    let owner = fx.funded(100);
    let outsider = fx.funded(100);
    let r = Address::generate(env);
    let p = vec![env, owner.clone()];
    let rs = vec![env, r.clone()];
    let g = fx.client().create_group(&creator, &1, &fx.token, &p, &rs);
    // The creator authorised creation.
    assert_eq!(env.auths()[0].0, creator);
    assert_eq!(g, fx.client().group_id(&creator, &1));
    // Same (creator, nonce) cannot be replaced.
    assert_eq!(
        fx.client()
            .try_create_group(&creator, &1, &fx.token, &p, &rs)
            .unwrap_err(),
        Ok(Error::GroupExists)
    );
    // Empty or duplicated member lists are rejected.
    assert_eq!(
        fx.client()
            .try_create_group(&creator, &2, &fx.token, &Vec::new(env), &rs)
            .unwrap_err(),
        Ok(Error::InvalidGroup)
    );
    assert_eq!(
        fx.client()
            .try_create_group(
                &creator,
                &3,
                &fx.token,
                &vec![env, owner.clone(), owner.clone()],
                &rs
            )
            .unwrap_err(),
        Ok(Error::InvalidGroup)
    );
    // Outsiders cannot register into the group.
    assert_eq!(
        fx.client()
            .try_register(&outsider, &g, &r, &5, &EXPIRY, &1, &fx.always())
            .unwrap_err(),
        Ok(Error::NotGroupParticipant)
    );
    // Beneficiary must be an allowed recipient; self-payment rejected.
    assert_eq!(
        fx.client()
            .try_register(&owner, &g, &outsider, &5, &EXPIRY, &1, &fx.always())
            .unwrap_err(),
        Ok(Error::RecipientNotAllowed)
    );
    let g2 = fx.client().create_group(
        &creator,
        &9,
        &fx.token,
        &vec![env, owner.clone()],
        &vec![env, owner.clone()],
    );
    assert_eq!(
        fx.client()
            .try_register(&owner, &g2, &owner, &5, &EXPIRY, &1, &fx.always())
            .unwrap_err(),
        Ok(Error::SelfPayment)
    );
    // Funding requirements must name an allowed recipient and the group asset.
    let other_asset = env
        .register_stellar_asset_contract_v2(Address::generate(env))
        .address();
    let bad_asset = vec![
        env,
        Node::Funding(FundingReq {
            recipient: r.clone(),
            asset: other_asset,
            min_amount: 1,
            measure: FundingMeasure::Gross,
        }),
    ];
    assert_eq!(
        fx.client()
            .try_register(&owner, &g, &r, &5, &EXPIRY, &1, &bad_asset)
            .unwrap_err(),
        Ok(Error::MixedAsset)
    );
    assert_eq!(
        fx.client()
            .try_register(
                &owner,
                &g,
                &r,
                &5,
                &EXPIRY,
                &1,
                &fx.funding(&outsider, 1, FundingMeasure::Gross)
            )
            .unwrap_err(),
        Ok(Error::RecipientNotAllowed)
    );
    assert_eq!(
        fx.client()
            .try_register(
                &owner,
                &fx.client().group_id(&creator, &77),
                &r,
                &5,
                &EXPIRY,
                &1,
                &fx.always()
            )
            .unwrap_err(),
        Ok(Error::UnknownGroup)
    );
}

#[test]
fn unauthorised_group_creation_and_registration_fail() {
    let env = crate::test_env();
    env.ledger().with_mut(|l| l.timestamp = NOW);
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let contract = env.register(RippleEscrow, ());
    let c = RippleEscrowClient::new(&env, &contract);
    let creator = Address::generate(&env);
    let owner = Address::generate(&env);
    let r = Address::generate(&env);
    assert!(c
        .try_create_group(
            &creator,
            &1,
            &token,
            &vec![&env, owner.clone()],
            &vec![&env, r.clone()]
        )
        .is_err());
    env.mock_all_auths();
    StellarAssetClient::new(&env, &token).mint(&owner, &10);
    let g = c.create_group(
        &creator,
        &1,
        &token,
        &vec![&env, owner.clone()],
        &vec![&env, r.clone()],
    );
    env.set_auths(&[]);
    assert!(c
        .try_register(&owner, &g, &r, &5, &EXPIRY, &1, &vec![&env, Node::Always])
        .is_err());
    assert_eq!(token::Client::new(&env, &token).balance(&contract), 0);
}

#[test]
fn settlement_requires_every_owner_to_authorise_the_exact_coalition() {
    let h = hidden_cooperation();
    let [a, b, c, d, e, f] = &h.ids;
    let fx = &h.fx;
    let env = &fx.env;
    let coalition = fx.canonical(&[a, b, c, d]);
    let digest = fx
        .client()
        .settlement_digest(&fx.client().get_commitment(a).unwrap().group, &coalition);

    // Only three of four owners sign: rejected, nothing moves.
    let args_d: Vec<Val> = vec![env, digest.clone().into_val(env)];
    let inv_d = MockAuthInvoke {
        contract: &fx.contract,
        fn_name: "settle",
        args: args_d,
        sub_invokes: &[],
    };
    env.mock_auths(&[
        MockAuth {
            address: &h.residents,
            invoke: &inv_d,
        },
        MockAuth {
            address: &h.carpenter,
            invoke: &inv_d,
        },
        MockAuth {
            address: &h.barge,
            invoke: &inv_d,
        },
    ]);
    assert!(fx.client().try_settle(&coalition).is_err());
    assert_eq!(fx.balance(&fx.contract), 119);

    // Owners who signed the E+F coalition cannot be used to settle the D coalition.
    let other = fx.canonical(&[a, b, c, e, f]);
    let other_digest = fx
        .client()
        .settlement_digest(&fx.client().get_commitment(a).unwrap().group, &other);
    assert_ne!(digest, other_digest);
    let args_o: Vec<Val> = vec![env, other_digest.clone().into_val(env)];
    let inv_o = MockAuthInvoke {
        contract: &fx.contract,
        fn_name: "settle",
        args: args_o,
        sub_invokes: &[],
    };
    env.mock_auths(&[
        MockAuth {
            address: &h.residents,
            invoke: &inv_o,
        },
        MockAuth {
            address: &h.carpenter,
            invoke: &inv_o,
        },
        MockAuth {
            address: &h.barge,
            invoke: &inv_o,
        },
        MockAuth {
            address: &h.cannery,
            invoke: &inv_d,
        },
    ]);
    assert!(fx.client().try_settle(&coalition).is_err());
    assert_eq!(fx.balance(&fx.contract), 119);

    // All four sign the exact digest: settles.
    env.mock_auths(&[
        MockAuth {
            address: &h.residents,
            invoke: &inv_d,
        },
        MockAuth {
            address: &h.carpenter,
            invoke: &inv_d,
        },
        MockAuth {
            address: &h.barge,
            invoke: &inv_d,
        },
        MockAuth {
            address: &h.cannery,
            invoke: &inv_d,
        },
    ]);
    assert_eq!(fx.client().settle(&coalition), 110);
}

#[test]
fn settle_records_one_authorisation_per_distinct_owner_bound_to_digest() {
    let h = hidden_cooperation();
    let [a, b, c, d, _, _] = &h.ids;
    let fx = &h.fx;
    let coalition = fx.canonical(&[a, b, c, d]);
    let group = fx.client().get_commitment(a).unwrap().group;
    let digest = fx.client().settlement_digest(&group, &coalition);
    fx.client().settle(&coalition);
    let auths = fx.env.auths();
    assert_eq!(auths.len(), 4);
    for (_, inv) in auths.iter() {
        match &inv.function {
            soroban_sdk::testutils::AuthorizedFunction::Contract((addr, name, args)) => {
                assert_eq!(addr, &fx.contract);
                assert_eq!(name, &Symbol::new(&fx.env, "settle"));
                let got: BytesN<32> = args.get(0).unwrap().into_val(&fx.env);
                assert_eq!(got, digest);
            }
            _ => panic!("unexpected auth"),
        }
    }
}

#[test]
fn canonical_ordering_duplicates_and_size_limits() {
    let h = hidden_cooperation();
    let [a, b, c, d, _, _] = &h.ids;
    let fx = &h.fx;
    let env = &fx.env;
    let mut sorted = fx.canonical(&[a, b, c, d]);
    let first = sorted.get(0).unwrap();
    let second = sorted.get(1).unwrap();
    let mut swapped = sorted.clone();
    swapped.set(0, second.clone());
    swapped.set(1, first.clone());
    assert_eq!(
        fx.client().try_settle(&swapped).unwrap_err(),
        Ok(Error::NonCanonicalCoalition)
    );
    sorted.set(1, first.clone());
    assert_eq!(
        fx.client().try_settle(&sorted).unwrap_err(),
        Ok(Error::DuplicateId)
    );
    assert_eq!(
        fx.client().try_settle(&Vec::new(env)).unwrap_err(),
        Ok(Error::EmptyCoalition)
    );
    let unknown = BytesN::from_array(env, &[0xff; 32]);
    assert_eq!(
        fx.client().try_settle(&vec![env, unknown]).unwrap_err(),
        Ok(Error::UnknownCommitment)
    );
}

#[test]
fn maximum_coalition_of_twelve_settles_and_thirteen_is_rejected() {
    let fx = Fx::new();
    let env = &fx.env;
    let r = Address::generate(env);
    let mut owners = std::vec::Vec::new();
    for _ in 0..13 {
        owners.push(fx.funded(10));
    }
    let refs: std::vec::Vec<&Address> = owners.iter().collect();
    let g = fx.group(&refs[..13], &[&r]);
    // Each commitment requires the next one (a 12-ring), the 13th is unconditional.
    let ids: std::vec::Vec<BytesN<32>> = (0..13)
        .map(|i| fx.predict(&g, &owners[i], &r, 1, i as u64))
        .collect();
    for i in 0..12 {
        let next = &ids[(i + 1) % 12];
        fx.register(&g, &owners[i], &r, 1, i as u64, fx.requires(next));
    }
    fx.register(&g, &owners[12], &r, 1, 12, fx.always());
    let twelve: std::vec::Vec<&BytesN<32>> = ids[..12].iter().collect();
    let all: std::vec::Vec<&BytesN<32>> = ids.iter().collect();
    assert_eq!(
        fx.client().try_settle(&fx.canonical(&all)).unwrap_err(),
        Ok(Error::TooManyCommitments)
    );
    env.cost_estimate().budget().reset_default();
    assert_eq!(fx.client().settle(&fx.canonical(&twelve)), 12);
    std::println!(
        "max coalition (12) settle budget: cpu={} mem={}",
        env.cost_estimate().budget().cpu_instruction_cost(),
        env.cost_estimate().budget().memory_bytes_cost()
    );
}

#[test]
fn malformed_and_excessive_conditions_are_rejected() {
    let fx = Fx::new();
    let env = &fx.env;
    let o = fx.funded(100);
    let r = Address::generate(env);
    let g = fx.group(&[&o], &[&r]);
    let id = |n: u8| BytesN::from_array(env, &[n; 32]);
    let self_id = fx.predict(&g, &o, &r, 5, 1);
    let try_reg = |cond: Vec<Node>| fx.client().try_register(&o, &g, &r, &5, &EXPIRY, &1, &cond);
    let bad: std::vec::Vec<Vec<Node>> = std::vec![
        Vec::new(env),                                    // empty
        vec![env, Node::All(Vec::new(env))],              // empty AND
        vec![env, Node::Any(vec![env, 0])],               // self/forward child
        vec![env, Node::Always, Node::All(vec![env, 5])], // out of range child
        vec![env, Node::Always, Node::Always],            // unreachable node
        vec![env, Node::Requires(self_id.clone())],       // self reference
        fx.funding(&r, 0, FundingMeasure::Gross),         // non-positive funding
        // depth 5
        vec![
            env,
            Node::Always,
            Node::All(vec![env, 0]),
            Node::All(vec![env, 1]),
            Node::All(vec![env, 2]),
            Node::All(vec![env, 3])
        ],
        // 9 children
        {
            let mut v = Vec::new(env);
            for n in 0..9u8 {
                v.push_back(Node::Requires(id(n + 1)));
            }
            v.push_back(Node::Any(vec![env, 0, 1, 2, 3, 4, 5, 6, 7, 8]));
            v
        },
        // 17 nodes
        {
            let mut v = Vec::new(env);
            for _ in 0..16u32 {
                v.push_back(Node::Always);
            }
            v.push_back(Node::All(vec![env, 0]));
            v
        },
    ];
    for (i, cond) in bad.into_iter().enumerate() {
        assert_eq!(
            try_reg(cond).unwrap_err(),
            Ok(Error::InvalidCondition),
            "case {}",
            i
        );
    }
    // 9 references spread across two OR nodes: exceeds MAX_REFS.
    let mut v = Vec::new(env);
    for n in 0..9u8 {
        v.push_back(Node::Requires(id(n + 1)));
    }
    v.push_back(Node::Any(vec![env, 0, 1, 2, 3, 4]));
    v.push_back(Node::Any(vec![env, 5, 6, 7, 8]));
    v.push_back(Node::All(vec![env, 9, 10]));
    assert_eq!(try_reg(v).unwrap_err(), Ok(Error::InvalidCondition));
    // Depth 4 with 8 refs is the accepted maximum.
    let mut v = Vec::new(env);
    for n in 0..8u8 {
        v.push_back(Node::Requires(id(n + 1)));
    }
    v.push_back(Node::Any(vec![env, 0, 1, 2, 3, 4, 5, 6, 7]));
    v.push_back(Node::All(vec![env, 8]));
    v.push_back(Node::Any(vec![env, 9]));
    assert!(try_reg(v).is_ok());
    assert_eq!(fx.balance(&fx.contract), 5);
}

#[test]
fn content_addressed_ids_prevent_squatting_and_substitution() {
    let fx = Fx::new();
    let owner = fx.funded(100);
    let attacker = fx.funded(100);
    let r = Address::generate(&fx.env);
    let g = fx.group(&[&owner, &attacker], &[&r]);
    // The victim's intended commitment ID is public before registration.
    let intended = fx.predict(&g, &owner, &r, 10, 1);
    // An attacker cannot produce that ID: registering the same terms yields its own ID.
    let squat = fx.register(&g, &attacker, &r, 10, 1, fx.always());
    assert_ne!(squat, intended);
    // A dependant referencing `intended` is not satisfied by the attacker's commitment.
    let dependant_owner = fx.funded(100);
    let g2 = fx.group(&[&owner, &attacker, &dependant_owner], &[&r]);
    let intended2 = fx.predict(&g2, &owner, &r, 10, 1);
    let dep = fx.register(&g2, &dependant_owner, &r, 7, 1, fx.requires(&intended2));
    let fake = fx.register(&g2, &attacker, &r, 10, 1, fx.always());
    assert_eq!(
        fx.client()
            .try_settle(&fx.canonical(&[&dep, &fake]))
            .unwrap_err(),
        Ok(Error::UnsatisfiedCondition)
    );
    // Same owner, different amount: different ID (terms are bound).
    assert_ne!(fx.predict(&g2, &owner, &r, 11, 1), intended2);
    // The real owner registers the intended terms and the ID matches.
    assert_eq!(fx.register(&g2, &owner, &r, 10, 1, fx.always()), intended2);
    assert_eq!(fx.client().settle(&fx.canonical(&[&dep, &intended2])), 17);
    // Duplicate registration of the same terms is rejected.
    assert_eq!(
        fx.client()
            .try_register(&owner, &g2, &r, &10, &EXPIRY, &1, &fx.always())
            .unwrap_err(),
        Ok(Error::DuplicateId)
    );
}

#[test]
fn mixed_groups_are_rejected() {
    let fx = Fx::new();
    let o = fx.funded(100);
    let r = Address::generate(&fx.env);
    let g1 = fx.group(&[&o], &[&r]);
    let creator = Address::generate(&fx.env);
    let g2 = fx.client().create_group(
        &creator,
        &2,
        &fx.token,
        &vec![&fx.env, o.clone()],
        &vec![&fx.env, r.clone()],
    );
    let x = fx.register(&g1, &o, &r, 5, 1, fx.always());
    let y = fx.register(&g2, &o, &r, 5, 1, fx.always());
    assert_eq!(
        fx.client()
            .try_settle(&fx.canonical(&[&x, &y]))
            .unwrap_err(),
        Ok(Error::MixedGroup)
    );
}

#[test]
fn expired_refunded_and_consumed_dependencies() {
    let h = hidden_cooperation();
    let [a, b, c, d, e, f] = &h.ids;
    let fx = &h.fx;
    // D withdraws (owner, before expiry): path D now fails with WrongStatus.
    assert_eq!(fx.client().refund(d), 10);
    assert_eq!(fx.balance(&h.cannery), 1_000);
    assert_eq!(
        fx.client()
            .try_settle(&fx.canonical(&[a, b, c, d]))
            .unwrap_err(),
        Ok(Error::WrongStatus)
    );
    // Path E+F still settles; members are consumed.
    assert_eq!(fx.client().settle(&fx.canonical(&[a, b, c, e, f])), 109);
    assert_eq!(
        fx.client()
            .try_settle(&fx.canonical(&[a, b, c, e, f]))
            .unwrap_err(),
        Ok(Error::WrongStatus)
    );
    assert_eq!(
        fx.client().try_refund(a).unwrap_err(),
        Ok(Error::WrongStatus)
    );
    assert_eq!(
        fx.client().try_refund(d).unwrap_err(),
        Ok(Error::WrongStatus)
    );

    // Expiry: a fresh scenario after the deadline cannot settle; anyone can refund.
    let h = hidden_cooperation();
    let [a, b, c, d, _, _] = &h.ids;
    let fx = &h.fx;
    fx.env.ledger().with_mut(|l| l.timestamp = EXPIRY);
    assert_eq!(
        fx.client()
            .try_settle(&fx.canonical(&[a, b, c, d]))
            .unwrap_err(),
        Ok(Error::Expired)
    );
    fx.env.set_auths(&[]);
    assert_eq!(fx.client().refund(a), 40);
    assert_eq!(fx.balance(&h.residents), 1_000);
}

#[test]
fn early_withdrawal_requires_owner_authorisation() {
    let h = hidden_cooperation();
    let fx = &h.fx;
    fx.env.set_auths(&[]);
    assert!(fx.client().try_refund(&h.ids[0]).is_err());
    assert_eq!(fx.balance(&fx.contract), 119);
}

#[test]
fn invalid_amounts_and_expiries_are_rejected() {
    let fx = Fx::new();
    let o = fx.funded(100);
    let r = Address::generate(&fx.env);
    let g = fx.group(&[&o], &[&r]);
    let c = fx.client();
    let cond = fx.always();
    assert_eq!(
        c.try_register(&o, &g, &r, &0, &EXPIRY, &1, &cond)
            .unwrap_err(),
        Ok(Error::InvalidAmount)
    );
    assert_eq!(
        c.try_register(&o, &g, &r, &(MAX_AMOUNT + 1), &EXPIRY, &1, &cond)
            .unwrap_err(),
        Ok(Error::InvalidAmount)
    );
    assert_eq!(
        c.try_register(&o, &g, &r, &5, &NOW, &1, &cond).unwrap_err(),
        Ok(Error::InvalidExpiry)
    );
    assert_eq!(
        c.try_register(&o, &g, &r, &5, &(NOW + MAX_EXPIRY_SECONDS + 1), &1, &cond)
            .unwrap_err(),
        Ok(Error::ExpiryTooFar)
    );
    // Insufficient balance: the SAC transfer fails and nothing is stored.
    assert!(c
        .try_register(&o, &g, &r, &500, &EXPIRY, &1, &cond)
        .is_err());
    assert_eq!(fx.balance(&fx.contract), 0);
}

#[test]
fn failed_later_transfer_rolls_back_everything() {
    let fx = Fx::new();
    let env = &fx.env;
    let o1 = Address::generate(env);
    let o2 = Address::generate(env);
    let r1 = Address::generate(env);
    let r2 = Address::generate(env);
    let g = fx.group(&[&o1, &o2], &[&r1, &r2]);
    let mk = |owner: &Address, ben: &Address, amount: i128, nonce: u64| {
        let id = fx.predict(&g, owner, ben, amount, nonce);
        Commitment {
            id: id.clone(),
            group: g.clone(),
            owner: owner.clone(),
            beneficiary: ben.clone(),
            asset: fx.token.clone(),
            amount,
            expires_at: EXPIRY,
            nonce,
            condition: fx.always(),
            status: Status::Escrowed,
        }
    };
    let x = mk(&o1, &r1, 5, 1);
    let y = mk(&o2, &r2, 1, 2);
    env.as_contract(&fx.contract, || {
        env.storage()
            .persistent()
            .set(&DataKey::Commitment(x.id.clone()), &x);
        env.storage()
            .persistent()
            .set(&DataKey::Commitment(y.id.clone()), &y);
    });
    // Corrupt escrow: the contract holds 5, not 6. Whichever transfer runs second fails.
    StellarAssetClient::new(env, &fx.token).mint(&fx.contract, &5);
    let set = fx.canonical(&[&x.id, &y.id]);
    // Ensure the 5-unit transfer runs first so the failing transfer is the later one.
    if set.get(0).unwrap() == x.id {
        assert!(fx.client().try_settle(&set).is_err());
    } else {
        // Swap amounts so the first transfer is the larger one.
        let x2 = Commitment {
            amount: 1,
            ..x.clone()
        };
        let y2 = Commitment {
            amount: 5,
            ..y.clone()
        };
        env.as_contract(&fx.contract, || {
            env.storage()
                .persistent()
                .set(&DataKey::Commitment(x.id.clone()), &x2);
            env.storage()
                .persistent()
                .set(&DataKey::Commitment(y.id.clone()), &y2);
        });
        assert!(fx.client().try_settle(&set).is_err());
    }
    assert_eq!(fx.balance(&fx.contract), 5);
    assert_eq!(fx.balance(&r1), 0);
    assert_eq!(fx.balance(&r2), 0);
    assert_eq!(
        fx.client().get_commitment(&x.id).unwrap().status,
        Status::Escrowed
    );
    assert_eq!(
        fx.client().get_commitment(&y.id).unwrap().status,
        Status::Escrowed
    );
}

#[test]
fn settlement_emits_event_with_digest_and_conserves_escrow() {
    let h = hidden_cooperation();
    let [a, b, c, d, _, _] = &h.ids;
    let fx = &h.fx;
    let before = fx.balance(&fx.contract);
    let set = fx.canonical(&[a, b, c, d]);
    fx.client().settle(&set);
    // Four SAC transfer events plus one CoalitionSettled event from this invocation.
    let events = fx.env.events().all();
    assert_eq!(events.events().len(), 5);
    assert_eq!(before - fx.balance(&fx.contract), 110);
}

#[test]
fn known_answer_ids_match_typescript() {
    // Fixed vectors shared with src/ids.test.ts.
    let env = crate::test_env();
    let creator = Address::from_str(
        &env,
        "GDTJRWILR4AI2H7DQJI77UBX67RV6OBVX6QJPV6RM7MOAAWKGMODJYOG",
    );
    let owner = Address::from_str(
        &env,
        "GDPFRDZH36ELL66ATAUEVQKRHHO4JRUGJWPLUM3OXDGPWRPFASKEBNS3",
    );
    let ben = Address::from_str(
        &env,
        "GDYDNZXUALEV4G2KHWKXWW7CCHI4GIRTQILK6BSQQ6Z7O245NJC5YDVI",
    );
    let asset = Address::from_str(
        &env,
        "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    );
    let g = group_id(&env, &creator, 42);
    let id = commitment_id(&env, &g, &owner, &ben, &asset, 4_000_000, 1_800_000_000, 1);
    let contract = Address::from_str(
        &env,
        "CAAHSPF5Z4UP3ECD5EPLH5PRH4JCHK5ZABKPVGE6YLYAQHHYMONDQV3I",
    );
    let digest = settlement_digest(&env, &contract, &g, &vec![&env, id.clone()]);
    let hex = |b: &BytesN<32>| {
        let mut s = std::string::String::new();
        for x in b.to_array() {
            s.push_str(&std::format!("{:02x}", x));
        }
        s
    };
    std::println!(
        "KAT group={} commitment={} digest={}",
        hex(&g),
        hex(&id),
        hex(&digest)
    );
    assert_eq!(hex(&g), include_str!("../../fixtures/kat-group.txt").trim());
    assert_eq!(
        hex(&id),
        include_str!("../../fixtures/kat-commitment.txt").trim()
    );
    assert_eq!(
        hex(&digest),
        include_str!("../../fixtures/kat-digest.txt").trim()
    );
}

#[test]
fn incompatible_coalition_fails_before_any_signature_is_needed() {
    let h = hidden_cooperation();
    let [a, b, c, _, e, _] = &h.ids;
    let fx = &h.fx;
    fx.env.set_auths(&[]);
    assert_eq!(
        fx.client()
            .try_settle(&fx.canonical(&[a, b, c, e]))
            .unwrap_err(),
        Ok(Error::UnsatisfiedCondition)
    );
}
