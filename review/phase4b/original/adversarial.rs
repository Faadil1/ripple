#[cfg(test)]
mod review_adversarial {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Ledger},
        token::StellarAssetClient,
    };

    fn id(env: &Env, n: u8) -> BytesN<32> {
        let mut b = [0_u8; 32];
        b[0] = 0xAA;
        b[31] = n;
        BytesN::from_array(env, &b)
    }

    fn env_with_token() -> (Env, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| l.timestamp = 100);
        let admin = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(admin).address();
        let contract = env.register(RippleEscrow, ());
        (env, contract, token)
    }

    /// R-01: an outsider satisfies a victim's funding threshold with money that
    /// flows straight back to the outsider (beneficiary = attacker).
    #[test]
    fn r01_sham_funding_self_beneficiary_satisfies_victim_threshold() {
        let (env, contract, token) = env_with_token();
        let victim = Address::generate(&env);
        let project = Address::generate(&env);
        let attacker = Address::generate(&env);
        StellarAssetClient::new(&env, &token).mint(&victim, &60);
        StellarAssetClient::new(&env, &token).mint(&attacker, &40);
        let c = RippleEscrowClient::new(&env, &contract);
        let group = id(&env, 99);
        // Victim: "release my 60 to the project only if the coalition totals >= 100".
        c.register(&id(&env, 1), &group, &victim, &project, &token, &60, &200, &0, &Condition::Funding(100));
        // Attacker: same public group id, beneficiary is the attacker, trivial condition.
        c.register(&id(&env, 2), &group, &attacker, &attacker, &token, &40, &200, &0, &Condition::Funding(1));
        let total = c.settle(&Vec::from_array(&env, [id(&env, 1), id(&env, 2)]));
        let t = token::Client::new(&env, &token);
        assert_eq!(total, 100); // contract believes the 100 threshold was met
        assert_eq!(t.balance(&project), 60); // project actually receives only 60
        assert_eq!(t.balance(&attacker), 40); // attacker's "contribution" came back
        assert_eq!(t.balance(&victim), 0);
    }

    /// R-02: role masks are self-declared; anyone can claim any role for 1 stroop.
    #[test]
    fn r02_forged_role_bits_unlock_roles_condition() {
        let (env, contract, token) = env_with_token();
        let donor = Address::generate(&env);
        let clinic = Address::generate(&env);
        let attacker = Address::generate(&env);
        StellarAssetClient::new(&env, &token).mint(&donor, &25);
        StellarAssetClient::new(&env, &token).mint(&attacker, &1);
        let c = RippleEscrowClient::new(&env, &contract);
        let group = id(&env, 98);
        const MEDIC: u32 = 1;
        const DRIVER: u32 = 2;
        c.register(&id(&env, 3), &group, &donor, &clinic, &token, &25, &200, &0, &Condition::Roles(MEDIC | DRIVER));
        c.register(&id(&env, 4), &group, &attacker, &attacker, &token, &1, &200, &(MEDIC | DRIVER), &Condition::Funding(1));
        c.settle(&Vec::from_array(&env, [id(&env, 3), id(&env, 4)]));
        assert_eq!(token::Client::new(&env, &token).balance(&clinic), 25);
        assert_eq!(token::Client::new(&env, &token).balance(&attacker), 1);
    }

    /// R-03: any third party chooses which feasible subset settles; willing
    /// pledgers can be excluded and the beneficiary receives the minimum.
    #[test]
    fn r03_third_party_settles_minimal_subset_excluding_willing_pledgers() {
        let (env, contract, token) = env_with_token();
        let project = Address::generate(&env);
        let c = RippleEscrowClient::new(&env, &contract);
        let group = id(&env, 97);
        let mut owners = std::vec::Vec::new();
        for n in 0..4u8 {
            let o = Address::generate(&env);
            StellarAssetClient::new(&env, &token).mint(&o, &50);
            c.register(&id(&env, 10 + n), &group, &o, &project, &token, &50, &200, &0, &Condition::Funding(100));
            owners.push(o);
        }
        // Random caller (no auth needed) settles only two of four willing pledges.
        c.settle(&Vec::from_array(&env, [id(&env, 10), id(&env, 11)]));
        assert_eq!(token::Client::new(&env, &token).balance(&project), 100);
        // The remaining two can no longer reach 100 with each other? They can (50+50).
        // But with three pledgers a lone leftover would be stranded until expiry.
    }

    /// R-04: a TypeScript proposal larger than 12 commitments is rejected on chain.
    #[test]
    fn r04_thirteen_member_coalition_is_rejected() {
        let (env, contract, token) = env_with_token();
        let project = Address::generate(&env);
        let c = RippleEscrowClient::new(&env, &contract);
        let mut ids = Vec::new(&env);
        for n in 0..13u8 {
            let o = Address::generate(&env);
            StellarAssetClient::new(&env, &token).mint(&o, &1);
            c.register(&id(&env, 30 + n), &id(&env, 96), &o, &project, &token, &1, &200, &0, &Condition::Funding(1));
            ids.push_back(id(&env, 30 + n));
        }
        assert_eq!(c.try_settle(&ids).unwrap_err(), Ok(Error::TooManyCommitments));
    }

    /// R-05: predictable IDs can be squatted, so a later legitimate registration fails.
    #[test]
    fn r05_commitment_id_squatting_blocks_registration() {
        let (env, contract, token) = env_with_token();
        let attacker = Address::generate(&env);
        let victim = Address::generate(&env);
        StellarAssetClient::new(&env, &token).mint(&attacker, &1);
        StellarAssetClient::new(&env, &token).mint(&victim, &60);
        let c = RippleEscrowClient::new(&env, &contract);
        c.register(&id(&env, 50), &id(&env, 95), &attacker, &attacker, &token, &1, &200, &0, &Condition::Funding(1));
        assert_eq!(
            c.try_register(&id(&env, 50), &id(&env, 95), &victim, &victim, &token, &60, &200, &0, &Condition::Funding(1)).unwrap_err(),
            Ok(Error::DuplicateId)
        );
    }

    /// R-06: register's extend_ttl(…, 6_000_000) against a network whose max entry TTL is lower.
    #[test]
    fn r06_register_under_mainnet_like_max_ttl() {
        let (env, contract, token) = env_with_token();
        env.ledger().with_mut(|l| {
            l.max_entry_ttl = 3_110_400;
            l.min_persistent_entry_ttl = 120_960;
        });
        let o = Address::generate(&env);
        StellarAssetClient::new(&env, &token).mint(&o, &5);
        let c = RippleEscrowClient::new(&env, &contract);
        let r = c.try_register(&id(&env, 60), &id(&env, 94), &o, &o, &token, &5, &200, &0, &Condition::Funding(1));
        std::println!("R-06 register with max_entry_ttl=3_110_400 -> {:?}", r.is_ok());
    }

    /// R-07: an archived (TTL-expired) persistent commitment.
    #[test]
    fn r07_commitment_entry_ttl_after_register() {
        let (env, contract, token) = env_with_token();
        let o = Address::generate(&env);
        StellarAssetClient::new(&env, &token).mint(&o, &5);
        let c = RippleEscrowClient::new(&env, &contract);
        c.register(&id(&env, 70), &id(&env, 93), &o, &o, &token, &5, &200, &0, &Condition::Funding(1));
        let ttl = env.as_contract(&contract, || {
            use soroban_sdk::testutils::storage::Persistent as _;
            env.storage().persistent().get_ttl(&DataKey::Commitment(id(&env, 70)))
        });
        std::println!("R-07 commitment TTL after register = {} ledgers", ttl);
    }
}
