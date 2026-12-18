#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, Vec,
};

const MAX_COALITION_SIZE: u32 = 12;
const MAX_EXPIRY_SECONDS: u64 = 30 * 24 * 60 * 60;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    InvalidAmount = 1,
    InvalidExpiry = 2,
    ExpiryTooFar = 3,
    InvalidCondition = 4,
    DuplicateId = 5,
    UnknownCommitment = 6,
    WrongStatus = 7,
    Expired = 8,
    NotExpired = 9,
    TooManyCommitments = 10,
    MixedGroup = 11,
    MixedAsset = 12,
    UnsatisfiedFunding = 13,
    UnsatisfiedRoles = 14,
    AmountOverflow = 15,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Condition {
    Funding(i128),
    Roles(u32),
    FundingRoles(i128, u32),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CommitmentRegistered {
    #[topic]
    pub id: BytesN<32>,
    #[topic]
    pub owner: Address,
    pub amount: i128,
    pub expires_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CoalitionSettled {
    #[topic]
    pub group: BytesN<32>,
    pub ids: Vec<BytesN<32>>,
    pub total: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CommitmentRefunded {
    #[topic]
    pub id: BytesN<32>,
    #[topic]
    pub owner: Address,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Status {
    Escrowed,
    Settled,
    Refunded,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Commitment {
    pub id: BytesN<32>,
    pub group: BytesN<32>,
    pub owner: Address,
    pub beneficiary: Address,
    pub asset: Address,
    pub amount: i128,
    pub expires_at: u64,
    pub roles: u32,
    pub condition: Condition,
    pub status: Status,
}

#[contracttype]
enum DataKey {
    Commitment(BytesN<32>),
}

#[contract]
pub struct RippleEscrow;

#[contractimpl]
impl RippleEscrow {
    /// Register an authorized commitment and move its test asset into escrow.
    pub fn register(
        env: Env,
        id: BytesN<32>,
        group: BytesN<32>,
        owner: Address,
        beneficiary: Address,
        asset: Address,
        amount: i128,
        expires_at: u64,
        roles: u32,
        condition: Condition,
    ) -> Result<(), Error> {
        owner.require_auth();
        let now = env.ledger().timestamp();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if expires_at <= now {
            return Err(Error::InvalidExpiry);
        }
        if expires_at - now > MAX_EXPIRY_SECONDS {
            return Err(Error::ExpiryTooFar);
        }
        if !Self::valid_condition(&condition) {
            return Err(Error::InvalidCondition);
        }
        let key = DataKey::Commitment(id.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::DuplicateId);
        }

        token::Client::new(&env, &asset).transfer(&owner, &env.current_contract_address(), &amount);
        let item = Commitment {
            id: id.clone(),
            group,
            owner: owner.clone(),
            beneficiary,
            asset,
            amount,
            expires_at,
            roles,
            condition,
            status: Status::Escrowed,
        };
        env.storage().persistent().set(&key, &item);
        env.storage()
            .persistent()
            .extend_ttl(&key, 100_000, 6_000_000);
        CommitmentRegistered {
            id,
            owner,
            amount,
            expires_at,
        }
        .publish(&env);
        Ok(())
    }

    /// Independently validate every member and transfer all escrowed funds atomically.
    pub fn settle(env: Env, ids: Vec<BytesN<32>>) -> Result<i128, Error> {
        if ids.is_empty() || ids.len() > MAX_COALITION_SIZE {
            return Err(Error::TooManyCommitments);
        }
        let now = env.ledger().timestamp();
        let mut selected = Vec::<Commitment>::new(&env);
        let mut total = 0_i128;
        let mut roles = 0_u32;
        let mut first_group: Option<BytesN<32>> = None;
        let mut first_asset: Option<Address> = None;

        for i in 0..ids.len() {
            let id = ids.get(i).unwrap();
            for j in 0..i {
                if ids.get(j).unwrap() == id {
                    return Err(Error::DuplicateId);
                }
            }
            let key = DataKey::Commitment(id);
            let item: Commitment = env
                .storage()
                .persistent()
                .get(&key)
                .ok_or(Error::UnknownCommitment)?;
            if item.status != Status::Escrowed {
                return Err(Error::WrongStatus);
            }
            if item.expires_at <= now {
                return Err(Error::Expired);
            }
            if let Some(group) = &first_group {
                if group != &item.group {
                    return Err(Error::MixedGroup);
                }
            } else {
                first_group = Some(item.group.clone());
            }
            if let Some(asset) = &first_asset {
                if asset != &item.asset {
                    return Err(Error::MixedAsset);
                }
            } else {
                first_asset = Some(item.asset.clone());
            }
            total = total
                .checked_add(item.amount)
                .ok_or(Error::AmountOverflow)?;
            roles |= item.roles;
            selected.push_back(item);
        }

        for item in selected.iter() {
            match item.condition {
                Condition::Funding(min_total) if total < min_total => {
                    return Err(Error::UnsatisfiedFunding)
                }
                Condition::Roles(required_roles) if roles & required_roles != required_roles => {
                    return Err(Error::UnsatisfiedRoles)
                }
                Condition::FundingRoles(min_total, required_roles) => {
                    if total < min_total {
                        return Err(Error::UnsatisfiedFunding);
                    }
                    if roles & required_roles != required_roles {
                        return Err(Error::UnsatisfiedRoles);
                    }
                }
                _ => {}
            }
        }

        // Contract storage and SAC transfers share the transaction: any failed transfer
        // rolls back all token and status changes.
        for item in selected.iter() {
            token::Client::new(&env, &item.asset).transfer(
                &env.current_contract_address(),
                &item.beneficiary,
                &item.amount,
            );
        }
        for item in selected.iter() {
            let key = DataKey::Commitment(item.id.clone());
            let mut settled = item.clone();
            settled.status = Status::Settled;
            env.storage().persistent().set(&key, &settled);
        }
        CoalitionSettled {
            group: first_group.unwrap(),
            ids,
            total,
        }
        .publish(&env);
        Ok(total)
    }

    /// Return escrowed funds after expiry. Successful settlement cannot be refunded.
    pub fn refund(env: Env, id: BytesN<32>) -> Result<i128, Error> {
        let key = DataKey::Commitment(id.clone());
        let mut item: Commitment = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::UnknownCommitment)?;
        if item.status != Status::Escrowed {
            return Err(Error::WrongStatus);
        }
        if env.ledger().timestamp() < item.expires_at {
            return Err(Error::NotExpired);
        }
        token::Client::new(&env, &item.asset).transfer(
            &env.current_contract_address(),
            &item.owner,
            &item.amount,
        );
        item.status = Status::Refunded;
        env.storage().persistent().set(&key, &item);
        CommitmentRefunded {
            id,
            owner: item.owner,
            amount: item.amount,
        }
        .publish(&env);
        Ok(item.amount)
    }

    pub fn get_commitment(env: Env, id: BytesN<32>) -> Option<Commitment> {
        env.storage().persistent().get(&DataKey::Commitment(id))
    }

    fn valid_condition(condition: &Condition) -> bool {
        match condition {
            Condition::Funding(min_total) => *min_total > 0,
            Condition::Roles(required_roles) => *required_roles != 0,
            Condition::FundingRoles(min_total, required_roles) => {
                *min_total > 0 && *required_roles != 0
            }
        }
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Ledger},
        token::StellarAssetClient,
    };

    fn setup() -> (Env, Address, Address, Address, Address, Address) {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| l.timestamp = 100);
        let admin = Address::generate(&env);
        let owner_a = Address::generate(&env);
        let owner_b = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(admin);
        StellarAssetClient::new(&env, &token.address()).mint(&owner_a, &1000);
        StellarAssetClient::new(&env, &token.address()).mint(&owner_b, &1000);
        let contract = env.register(RippleEscrow, ());
        (
            env,
            contract,
            token.address(),
            owner_a,
            owner_b,
            beneficiary,
        )
    }

    fn id(env: &Env, n: u8) -> BytesN<32> {
        let mut bytes = [0_u8; 32];
        bytes[31] = n;
        BytesN::from_array(env, &bytes)
    }

    fn register(
        env: &Env,
        contract: &Address,
        token: &Address,
        owner: &Address,
        beneficiary: &Address,
        n: u8,
        amount: i128,
        role_mask: u32,
    ) {
        let client = RippleEscrowClient::new(env, contract);
        client.register(
            &id(env, n),
            &id(env, 99),
            owner,
            beneficiary,
            token,
            &amount,
            &200,
            &role_mask,
            &Condition::FundingRoles(100, 3),
        );
    }

    #[test]
    fn settles_coalition_atomically_and_blocks_replay() {
        let (env, contract, token, owner_a, owner_b, beneficiary) = setup();
        register(&env, &contract, &token, &owner_a, &beneficiary, 1, 60, 1);
        register(&env, &contract, &token, &owner_b, &beneficiary, 2, 40, 2);
        let client = RippleEscrowClient::new(&env, &contract);
        assert_eq!(
            client.settle(&Vec::from_array(&env, [id(&env, 1), id(&env, 2)])),
            100
        );
        assert_eq!(token::Client::new(&env, &token).balance(&beneficiary), 100);
        assert_eq!(
            client.get_commitment(&id(&env, 1)).unwrap().status,
            Status::Settled
        );
        assert_eq!(
            client
                .try_settle(&Vec::from_array(&env, [id(&env, 1), id(&env, 2)]))
                .unwrap_err(),
            Ok(Error::WrongStatus)
        );
    }

    #[test]
    fn rejects_unsatisfied_conditions_and_duplicate_ids() {
        let (env, contract, token, owner_a, _owner_b, beneficiary) = setup();
        register(&env, &contract, &token, &owner_a, &beneficiary, 3, 60, 1);
        let client = RippleEscrowClient::new(&env, &contract);
        assert_eq!(
            client
                .try_settle(&Vec::from_array(&env, [id(&env, 3)]))
                .unwrap_err(),
            Ok(Error::UnsatisfiedFunding)
        );
        assert_eq!(
            client
                .try_settle(&Vec::from_array(&env, [id(&env, 3), id(&env, 3)]))
                .unwrap_err(),
            Ok(Error::DuplicateId)
        );
        assert_eq!(
            client
                .try_register(
                    &id(&env, 3),
                    &id(&env, 99),
                    &owner_a,
                    &beneficiary,
                    &token,
                    &60,
                    &200,
                    &1,
                    &Condition::FundingRoles(100, 3)
                )
                .unwrap_err(),
            Ok(Error::DuplicateId)
        );
        assert_eq!(token::Client::new(&env, &token).balance(&contract), 60);
    }

    #[test]
    fn rejects_missing_roles_mixed_groups_and_mixed_assets() {
        let (env, contract, token, owner_a, owner_b, beneficiary) = setup();
        let client = RippleEscrowClient::new(&env, &contract);
        client.register(
            &id(&env, 9),
            &id(&env, 99),
            &owner_a,
            &beneficiary,
            &token,
            &100,
            &200,
            &1,
            &Condition::FundingRoles(100, 3),
        );
        assert_eq!(
            client
                .try_settle(&Vec::from_array(&env, [id(&env, 9)]))
                .unwrap_err(),
            Ok(Error::UnsatisfiedRoles)
        );

        client.register(
            &id(&env, 10),
            &id(&env, 98),
            &owner_b,
            &beneficiary,
            &token,
            &40,
            &200,
            &2,
            &Condition::FundingRoles(100, 3),
        );
        assert_eq!(
            client
                .try_settle(&Vec::from_array(&env, [id(&env, 9), id(&env, 10)]))
                .unwrap_err(),
            Ok(Error::MixedGroup)
        );

        let other_admin = Address::generate(&env);
        let other_asset = env
            .register_stellar_asset_contract_v2(other_admin)
            .address();
        StellarAssetClient::new(&env, &other_asset).mint(&owner_b, &40);
        client.register(
            &id(&env, 11),
            &id(&env, 99),
            &owner_b,
            &beneficiary,
            &other_asset,
            &40,
            &200,
            &2,
            &Condition::FundingRoles(100, 3),
        );
        assert_eq!(
            client
                .try_settle(&Vec::from_array(&env, [id(&env, 9), id(&env, 11)]))
                .unwrap_err(),
            Ok(Error::MixedAsset)
        );
    }

    #[test]
    fn funding_only_and_roles_only_templates_settle_together() {
        let (env, contract, token, owner_a, owner_b, beneficiary) = setup();
        let client = RippleEscrowClient::new(&env, &contract);
        client.register(
            &id(&env, 12),
            &id(&env, 99),
            &owner_a,
            &beneficiary,
            &token,
            &60,
            &200,
            &1,
            &Condition::Funding(60),
        );
        client.register(
            &id(&env, 13),
            &id(&env, 99),
            &owner_b,
            &beneficiary,
            &token,
            &40,
            &200,
            &2,
            &Condition::Roles(2),
        );
        assert_eq!(
            client.settle(&Vec::from_array(&env, [id(&env, 12), id(&env, 13)])),
            100
        );
        assert_eq!(token::Client::new(&env, &token).balance(&beneficiary), 100);
    }

    #[test]
    fn expired_commitment_refunds_once_and_cannot_settle() {
        let (env, contract, token, owner_a, _owner_b, beneficiary) = setup();
        register(&env, &contract, &token, &owner_a, &beneficiary, 4, 60, 1);
        let client = RippleEscrowClient::new(&env, &contract);
        assert_eq!(
            client.try_refund(&id(&env, 4)).unwrap_err(),
            Ok(Error::NotExpired)
        );
        env.ledger().with_mut(|l| l.timestamp = 201);
        assert_eq!(
            client
                .try_settle(&Vec::from_array(&env, [id(&env, 4)]))
                .unwrap_err(),
            Ok(Error::Expired)
        );
        assert_eq!(client.refund(&id(&env, 4)), 60);
        assert_eq!(token::Client::new(&env, &token).balance(&owner_a), 1000);
        assert_eq!(
            client.try_refund(&id(&env, 4)).unwrap_err(),
            Ok(Error::WrongStatus)
        );
        assert_eq!(
            client
                .try_settle(&Vec::from_array(&env, [id(&env, 4)]))
                .unwrap_err(),
            Ok(Error::WrongStatus)
        );
    }

    #[test]
    fn unauthorized_registration_and_insufficient_escrow_are_rejected() {
        let env = Env::default();
        env.ledger().with_mut(|l| l.timestamp = 100);
        let admin = Address::generate(&env);
        let owner = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let token = env.register_stellar_asset_contract_v2(admin);
        let token_address = token.address();
        let contract = env.register(RippleEscrow, ());
        let client = RippleEscrowClient::new(&env, &contract);
        let unauthorized = client.try_register(
            &id(&env, 5),
            &id(&env, 99),
            &owner,
            &beneficiary,
            &token_address,
            &60,
            &200,
            &1,
            &Condition::Funding(60),
        );
        assert!(unauthorized.is_err());

        env.mock_all_auths();
        let too_large = client.try_register(
            &id(&env, 6),
            &id(&env, 99),
            &owner,
            &beneficiary,
            &token_address,
            &60,
            &200,
            &1,
            &Condition::Funding(60),
        );
        assert!(too_large.is_err());
        assert!(client.get_commitment(&id(&env, 6)).is_none());
        assert_eq!(
            token::Client::new(&env, &token_address).balance(&contract),
            0
        );
    }

    #[test]
    fn failed_later_transfer_rolls_back_earlier_transfer_and_status_changes() {
        let (env, contract, token, owner_a, owner_b, beneficiary) = setup();
        let beneficiary_b = Address::generate(&env);
        let token_client = token::Client::new(&env, &token);
        let item_a = Commitment {
            id: id(&env, 7),
            group: id(&env, 99),
            owner: owner_a,
            beneficiary: beneficiary.clone(),
            asset: token.clone(),
            amount: 5,
            expires_at: 200,
            roles: 1,
            condition: Condition::Funding(1),
            status: Status::Escrowed,
        };
        let item_b = Commitment {
            id: id(&env, 8),
            group: id(&env, 99),
            owner: owner_b,
            beneficiary: beneficiary_b.clone(),
            asset: token.clone(),
            amount: 1,
            expires_at: 200,
            roles: 1,
            condition: Condition::Funding(1),
            status: Status::Escrowed,
        };
        env.as_contract(&contract, || {
            env.storage()
                .persistent()
                .set(&DataKey::Commitment(id(&env, 7)), &item_a);
            env.storage()
                .persistent()
                .set(&DataKey::Commitment(id(&env, 8)), &item_b);
        });
        // Simulate corrupted/incomplete escrow state. The first payout can be made,
        // while the second SAC transfer fails for lack of funds.
        token::StellarAssetClient::new(&env, &token).mint(&contract, &5);
        let client = RippleEscrowClient::new(&env, &contract);
        assert!(client
            .try_settle(&Vec::from_array(&env, [id(&env, 7), id(&env, 8)]))
            .is_err());
        assert_eq!(token_client.balance(&contract), 5);
        assert_eq!(token_client.balance(&beneficiary), 0);
        assert_eq!(token_client.balance(&beneficiary_b), 0);
        assert_eq!(
            client.get_commitment(&id(&env, 7)).unwrap().status,
            Status::Escrowed
        );
        assert_eq!(
            client.get_commitment(&id(&env, 8)).unwrap().status,
            Status::Escrowed
        );
    }
}
