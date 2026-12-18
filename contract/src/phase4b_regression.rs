//! Phase 4B adversarial tests R-01..R-07, ported to the Phase 4C contract API.
//! Originals: review/phase4b/original/adversarial.rs (baseline 7ebf5ce API).
//! R-01, R-02 and R-03 demonstrated defects; they are inverted here so the attack must
//! now be rejected.
extern crate std;

use super::test::{Fx, EXPIRY};
use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke},
    token::StellarAssetClient,
    vec, IntoVal,
};

/// R-01 (inverted). Baseline: an attacker's self-paying 40 satisfied a victim's
/// `Funding(100)` and the project received only 60. Now funding is recipient-specific,
/// self-payments are rejected, and unrelated payouts do not count.
#[test]
fn r01_sham_funding_is_rejected() {
    let fx = Fx::new();
    let victim = fx.funded(120);
    let attacker = fx.funded(40);
    let project = Address::generate(&fx.env);
    // The attacker is admitted to the group and even listed as a recipient: the strongest
    // version of the attack.
    let g = fx.group(&[&victim, &attacker], &[&project, &attacker]);
    let v = fx.register(
        &g,
        &victim,
        &project,
        60,
        1,
        fx.funding(&project, 100, FundingMeasure::Gross),
    );
    // 1. A self-paying commitment cannot be registered at all.
    assert_eq!(
        fx.client()
            .try_register(&attacker, &g, &attacker, &40, &EXPIRY, &2, &fx.always())
            .unwrap_err(),
        Ok(Error::SelfPayment)
    );
    // 2. Paying 40 to someone other than the project does not count toward it. Route it to
    //    a second attacker-controlled recipient: still rejected.
    let accomplice = Address::generate(&fx.env);
    let g2 = fx.group(&[&victim, &attacker], &[&project, &accomplice]);
    let v2 = fx.register(
        &g2,
        &victim,
        &project,
        60,
        3,
        fx.funding(&project, 100, FundingMeasure::Gross),
    );
    let sham = fx.register(&g2, &attacker, &accomplice, 40, 4, fx.always());
    assert_eq!(
        fx.client()
            .try_settle(&fx.canonical(&[&v2, &sham]))
            .unwrap_err(),
        Ok(Error::UnsatisfiedCondition)
    );
    // 3. Outsiders cannot even join the victim's group.
    let outsider = fx.funded(40);
    assert_eq!(
        fx.client()
            .try_register(&outsider, &g, &project, &40, &EXPIRY, &5, &fx.always())
            .unwrap_err(),
        Ok(Error::NotGroupParticipant)
    );
    assert_eq!(fx.balance(&project), 0);
    assert_eq!(fx.balance(&fx.contract), 160);
    let _ = v;
}

/// R-02 (inverted). Baseline: self-declared role bits (MEDIC|DRIVER) on a 1-stroop
/// self-payment unlocked a roles-conditioned donation. Roles are removed from the
/// executable language; the replacement is an explicit reference to the specific
/// commitment the donor depends on, which only its owner can create.
#[test]
fn r02_forged_role_claim_cannot_satisfy_a_reference() {
    let fx = Fx::new();
    let donor = fx.funded(25);
    let medic = fx.funded(10);
    let attacker = fx.funded(10);
    let clinic = Address::generate(&fx.env);
    let g = fx.group(&[&donor, &medic, &attacker], &[&clinic]);
    // The donor requires the medic's own shift commitment (synthetic label: an on-chain
    // reference proves the medic's key signed, not a real-world qualification).
    let medic_shift = fx.predict(&g, &medic, &clinic, 1, 1);
    let d = fx.register(&g, &donor, &clinic, 25, 9, fx.requires(&medic_shift));
    // The attacker registers the same terms under their own key: different ID.
    let forged = fx.register(&g, &attacker, &clinic, 1, 1, fx.always());
    assert_ne!(forged, medic_shift);
    assert_eq!(
        fx.client()
            .try_settle(&fx.canonical(&[&d, &forged]))
            .unwrap_err(),
        Ok(Error::UnsatisfiedCondition)
    );
    assert_eq!(fx.balance(&clinic), 0);
}

/// R-03 (inverted). Baseline: any caller could settle any feasible subset. Now every
/// owner in the coalition must authorise the exact coalition digest.
#[test]
fn r03_third_party_cannot_choose_the_coalition() {
    let fx = Fx::new();
    let env = &fx.env;
    let project = Address::generate(env);
    let owners: std::vec::Vec<Address> = (0..4).map(|_| fx.funded(50)).collect();
    let refs: std::vec::Vec<&Address> = owners.iter().collect();
    let g = fx.group(&refs, &[&project]);
    let ids: std::vec::Vec<BytesN<32>> = (0..4)
        .map(|i| {
            fx.register(
                &g,
                &owners[i],
                &project,
                50,
                i as u64,
                fx.funding(&project, 100, FundingMeasure::Gross),
            )
        })
        .collect();
    let subset = fx.canonical(&[&ids[0], &ids[1]]);
    // A third party with no owner signatures: rejected.
    env.set_auths(&[]);
    assert!(fx.client().try_settle(&subset).is_err());
    // Owners 0 and 1 signed a different coalition (all four): their signatures do not
    // authorise the subset.
    let all = fx.canonical(&[&ids[0], &ids[1], &ids[2], &ids[3]]);
    let digest_all = fx.client().settlement_digest(&g, &all);
    let args: Vec<Val> = vec![env, digest_all.into_val(env)];
    let inv = MockAuthInvoke {
        contract: &fx.contract,
        fn_name: "settle",
        args,
        sub_invokes: &[],
    };
    env.mock_auths(&[
        MockAuth {
            address: &owners[0],
            invoke: &inv,
        },
        MockAuth {
            address: &owners[1],
            invoke: &inv,
        },
    ]);
    assert!(fx.client().try_settle(&subset).is_err());
    assert_eq!(fx.balance(&project), 0);
    // With all four signatures on the full coalition it settles.
    env.mock_auths(&[
        MockAuth {
            address: &owners[0],
            invoke: &inv,
        },
        MockAuth {
            address: &owners[1],
            invoke: &inv,
        },
        MockAuth {
            address: &owners[2],
            invoke: &inv,
        },
        MockAuth {
            address: &owners[3],
            invoke: &inv,
        },
    ]);
    assert_eq!(fx.client().settle(&all), 200);
}

/// R-04 (unchanged expectation). A 13-member coalition is rejected; the TypeScript
/// engine now never proposes one (see src/phase4b-oracle.test.ts O-2, O-3).
#[test]
fn r04_thirteen_member_coalition_is_rejected() {
    let fx = Fx::new();
    let project = Address::generate(&fx.env);
    let owners: std::vec::Vec<Address> = (0..13).map(|_| fx.funded(1)).collect();
    let refs: std::vec::Vec<&Address> = owners.iter().collect();
    let g = fx.group(&refs, &[&project]);
    let ids: std::vec::Vec<BytesN<32>> = (0..13)
        .map(|i| fx.register(&g, &owners[i], &project, 1, 0, fx.always()))
        .collect();
    let r: std::vec::Vec<&BytesN<32>> = ids.iter().collect();
    assert_eq!(
        fx.client().try_settle(&fx.canonical(&r)).unwrap_err(),
        Ok(Error::TooManyCommitments)
    );
}

/// R-05 (fixed by construction). Baseline: predictable caller-chosen IDs could be
/// squatted. IDs are now derived from (group, owner, beneficiary, asset, amount, expiry,
/// nonce) and only the owner can register them.
#[test]
fn r05_commitment_ids_cannot_be_squatted() {
    let fx = Fx::new();
    let attacker = fx.funded(4);
    let victim = fx.funded(60);
    let r = Address::generate(&fx.env);
    let g = fx.group(&[&attacker, &victim], &[&r]);
    let victim_id = fx.predict(&g, &victim, &r, 60, 1);
    // Whatever the attacker registers gets an attacker-bound ID.
    for nonce in 0..4 {
        assert_ne!(
            fx.register(&g, &attacker, &r, 1, nonce, fx.always()),
            victim_id
        );
    }
    assert_eq!(fx.register(&g, &victim, &r, 60, 1, fx.always()), victim_id);
    // Group IDs are likewise bound to their creator.
    let creator = Address::generate(&fx.env);
    let other = Address::generate(&fx.env);
    assert_ne!(
        fx.client().group_id(&creator, &1),
        fx.client().group_id(&other, &1)
    );
}

/// R-06 (now asserted). Registration succeeds under a mainnet-like max TTL; the contract
/// extends to the network maximum instead of requesting an out-of-range value.
#[test]
fn r06_register_under_mainnet_like_max_ttl() {
    let fx = Fx::new();
    fx.env.ledger().with_mut(|l| {
        l.max_entry_ttl = 3_110_400;
        l.min_persistent_entry_ttl = 120_960;
    });
    let o = fx.funded(5);
    let r = Address::generate(&fx.env);
    let g = fx.group(&[&o], &[&r]);
    assert!(fx
        .client()
        .try_register(&o, &g, &r, &5, &EXPIRY, &1, &fx.always())
        .is_ok());
}

/// R-07 (now asserted). Commitment, group and instance TTLs are extended past the
/// 30-day maximum expiry (at 5 s ledgers, 30 days ≈ 518,400 ledgers).
#[test]
fn r07_entry_ttls_outlive_the_maximum_expiry() {
    let fx = Fx::new();
    let o = fx.funded(5);
    let r = Address::generate(&fx.env);
    let g = fx.group(&[&o], &[&r]);
    let id = fx.register(&g, &o, &r, 5, 1, fx.always());
    let env = &fx.env;
    let (c_ttl, g_ttl, i_ttl) = env.as_contract(&fx.contract, || {
        use soroban_sdk::testutils::storage::{Instance as _, Persistent as _};
        (
            env.storage()
                .persistent()
                .get_ttl(&DataKey::Commitment(id.clone())),
            env.storage()
                .persistent()
                .get_ttl(&DataKey::Group(g.clone())),
            env.storage().instance().get_ttl(),
        )
    });
    std::println!(
        "R-07 TTLs: commitment={} group={} instance={}",
        c_ttl,
        g_ttl,
        i_ttl
    );
    let thirty_days_ledgers = 30 * 24 * 60 * 60 / 5;
    assert!(c_ttl > thirty_days_ledgers);
    assert!(g_ttl > thirty_days_ledgers);
    assert!(i_ttl > thirty_days_ledgers);
    let _ = StellarAssetClient::new(env, &fx.token);
}
