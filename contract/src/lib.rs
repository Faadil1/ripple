#![no_std]
//! Ripple escrow, Phase 4C.
//!
//! Commitments are content-addressed, owner-authorised escrows inside an
//! authenticated group. Each commitment carries a bounded positive condition
//! (unconditional, explicit references to other commitments, recipient-specific
//! funding, AND, OR). A coalition settles only when every member's owner has
//! authorised the exact canonical coalition and every member's condition holds
//! against that same coalition. All transfers happen in one invocation.
//!
//! See `docs/mechanism.md` for the full specification.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, xdr::ToXdr, Address,
    BytesN, Env, IntoVal, Symbol, Val, Vec,
};

/// Maximum commitments in one settlement. Mirrored by `LIMITS.maxCoalition` in TypeScript.
pub const MAX_COALITION: u32 = 12;
/// Maximum nodes in one condition.
pub const MAX_NODES: u32 = 16;
/// Maximum children of one AND / OR node.
pub const MAX_CHILDREN: u32 = 8;
/// Maximum condition depth (a leaf has depth 1).
pub const MAX_DEPTH: u32 = 4;
/// Maximum commitment references in one condition.
pub const MAX_REFS: u32 = 8;
/// Maximum funding requirements in one condition.
pub const MAX_FUNDING: u32 = 4;
/// Maximum participants and recipients in one group policy.
pub const MAX_GROUP_MEMBERS: u32 = 16;
/// Maximum expiry distance from registration time.
pub const MAX_EXPIRY_SECONDS: u64 = 30 * 24 * 60 * 60;
/// Largest single commitment amount. Keeps every coalition sum far inside i128.
pub const MAX_AMOUNT: i128 = i64::MAX as i128;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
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
    UnsatisfiedCondition = 13,
    AmountOverflow = 14,
    InvalidGroup = 15,
    GroupExists = 16,
    UnknownGroup = 17,
    NotGroupParticipant = 18,
    RecipientNotAllowed = 19,
    SelfPayment = 20,
    NonCanonicalCoalition = 21,
    EmptyCoalition = 22,
}

/// How a funding requirement measures what a recipient gets from a settlement.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FundingMeasure {
    /// Sum of coalition transfers whose beneficiary is the recipient.
    Gross,
    /// Gross receipts minus coalition transfers the recipient itself pays out.
    Net,
}

/// The recipient must receive at least `min_amount` of `asset` from this settlement,
/// measured as gross receipts or net funding. Self-payments cannot exist (rejected at
/// registration), so funds a party routes to itself never count.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FundingReq {
    pub recipient: Address,
    pub asset: Address,
    pub min_amount: i128,
    pub measure: FundingMeasure,
}

/// One node of a condition. A condition is a non-empty `Vec<Node>` whose last element
/// is the root; AND / OR children are indices of earlier nodes.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Node {
    /// Always satisfied (an unconditional commitment).
    Always,
    /// Satisfied when the referenced commitment is a member of the same settlement.
    Requires(BytesN<32>),
    /// Satisfied when the recipient-specific funding requirement holds for the settlement.
    Funding(FundingReq),
    /// Every child is satisfied.
    All(Vec<u32>),
    /// At least one child is satisfied.
    Any(Vec<u32>),
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    Escrowed,
    Settled,
    Refunded,
}

/// Immutable group policy. Its ID is derived from the creator and a nonce, so only the
/// creator can create it, and it can never be replaced.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Group {
    pub id: BytesN<32>,
    pub creator: Address,
    pub asset: Address,
    /// Owners allowed to register commitments in this group.
    pub participants: Vec<Address>,
    /// Beneficiaries (and funding-requirement recipients) allowed in this group.
    pub recipients: Vec<Address>,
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
    pub nonce: u64,
    pub condition: Vec<Node>,
    pub status: Status,
}

#[contracttype]
enum DataKey {
    Group(BytesN<32>),
    Commitment(BytesN<32>),
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GroupCreated {
    #[topic]
    pub group: BytesN<32>,
    #[topic]
    pub creator: Address,
    pub asset: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CommitmentRegistered {
    #[topic]
    pub id: BytesN<32>,
    #[topic]
    pub owner: Address,
    pub group: BytesN<32>,
    pub beneficiary: Address,
    pub amount: i128,
    pub expires_at: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CoalitionSettled {
    #[topic]
    pub group: BytesN<32>,
    pub digest: BytesN<32>,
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
    /// true when the owner withdrew before expiry, false for a post-expiry refund.
    pub withdrawn: bool,
}

fn contains(list: &Vec<Address>, item: &Address) -> bool {
    for x in list.iter() {
        if &x == item {
            return true;
        }
    }
    false
}

fn distinct(list: &Vec<Address>) -> bool {
    for i in 0..list.len() {
        for j in 0..i {
            if list.get_unchecked(i) == list.get_unchecked(j) {
                return false;
            }
        }
    }
    true
}

fn extend(env: &Env, key: &DataKey) {
    let max = env.storage().max_ttl();
    env.storage().persistent().extend_ttl(key, max / 2, max);
    env.storage().instance().extend_ttl(max / 2, max);
}

/// Content address of a group: binds creator and nonce.
pub fn group_id(env: &Env, creator: &Address, nonce: u64) -> BytesN<32> {
    let preimage = (Symbol::new(env, "ripple_group_v1"), creator.clone(), nonce);
    env.crypto().sha256(&preimage.to_xdr(env)).to_bytes()
}

/// Content address of a commitment: binds every payment term. The condition is
/// deliberately excluded so that commitments can reference each other cyclically.
#[allow(clippy::too_many_arguments)]
pub fn commitment_id(
    env: &Env,
    group: &BytesN<32>,
    owner: &Address,
    beneficiary: &Address,
    asset: &Address,
    amount: i128,
    expires_at: u64,
    nonce: u64,
) -> BytesN<32> {
    let preimage = (
        Symbol::new(env, "ripple_commitment_v1"),
        group.clone(),
        owner.clone(),
        beneficiary.clone(),
        asset.clone(),
        amount,
        expires_at,
        nonce,
    );
    env.crypto().sha256(&preimage.to_xdr(env)).to_bytes()
}

/// Domain tag of the settlement digest. Version 2 binds every member's registered
/// condition; the version 1 tag (IDs only) is no longer accepted anywhere, so consent
/// given under it can never authorise a settlement.
pub const SETTLE_DOMAIN: &str = "ripple_settle_v2";

/// Digest every owner signs to authorise one exact coalition under its exact conditional
/// terms. `members` lists `(commitment ID, registered condition)` pairs in canonical
/// (strictly ascending ID) order. The preimage is the XDR of
/// `("ripple_settle_v2", contract, group, members)`, so each condition is bound to the
/// ID it is registered under, and the payment terms are bound through the content-addressed
/// IDs. Conditions are encoded exactly as registered (their `Vec<Node>` XDR); two
/// different node lists give different digests even if they mean the same thing.
pub fn settlement_digest(
    env: &Env,
    contract: &Address,
    group: &BytesN<32>,
    members: &Vec<(BytesN<32>, Vec<Node>)>,
) -> BytesN<32> {
    let preimage = (
        Symbol::new(env, SETTLE_DOMAIN),
        contract.clone(),
        group.clone(),
        members.clone(),
    );
    env.crypto().sha256(&preimage.to_xdr(env)).to_bytes()
}

/// A coalition is at most `MAX_COALITION` IDs in strictly ascending byte order.
fn check_canonical(ids: &Vec<BytesN<32>>) -> Result<(), Error> {
    if ids.len() > MAX_COALITION {
        return Err(Error::TooManyCommitments);
    }
    for i in 1..ids.len() {
        let prev = ids.get_unchecked(i - 1);
        let cur = ids.get_unchecked(i);
        if prev == cur {
            return Err(Error::DuplicateId);
        }
        if prev > cur {
            return Err(Error::NonCanonicalCoalition);
        }
    }
    Ok(())
}

/// Canonical consent terms of loaded coalition members (same order as the members).
fn bound_terms(env: &Env, members: &Vec<Commitment>) -> Vec<(BytesN<32>, Vec<Node>)> {
    let mut out = Vec::new(env);
    for m in members.iter() {
        out.push_back((m.id.clone(), m.condition.clone()));
    }
    out
}

/// Structural validation of a condition against its own commitment and group.
pub fn validate_condition(
    self_id: &BytesN<32>,
    group: &Group,
    nodes: &Vec<Node>,
) -> Result<(), Error> {
    let n = nodes.len();
    if n == 0 || n > MAX_NODES {
        return Err(Error::InvalidCondition);
    }
    let mut depth = [0_u32; MAX_NODES as usize];
    let mut used = [false; MAX_NODES as usize];
    let mut refs = 0_u32;
    let mut funding = 0_u32;
    for i in 0..n {
        let d = match nodes.get_unchecked(i) {
            Node::Always => 1,
            Node::Requires(id) => {
                refs += 1;
                if refs > MAX_REFS || &id == self_id {
                    return Err(Error::InvalidCondition);
                }
                1
            }
            Node::Funding(req) => {
                funding += 1;
                if funding > MAX_FUNDING
                    || req.min_amount <= 0
                    || req.min_amount > MAX_AMOUNT.saturating_mul(MAX_COALITION as i128)
                {
                    return Err(Error::InvalidCondition);
                }
                if req.asset != group.asset {
                    return Err(Error::MixedAsset);
                }
                if !contains(&group.recipients, &req.recipient) {
                    return Err(Error::RecipientNotAllowed);
                }
                1
            }
            Node::All(children) | Node::Any(children) => {
                if children.is_empty() || children.len() > MAX_CHILDREN {
                    return Err(Error::InvalidCondition);
                }
                let mut max_child = 0;
                for c in children.iter() {
                    if c >= i {
                        return Err(Error::InvalidCondition);
                    }
                    used[c as usize] = true;
                    max_child = max_child.max(depth[c as usize]);
                }
                max_child + 1
            }
        };
        if d > MAX_DEPTH {
            return Err(Error::InvalidCondition);
        }
        depth[i as usize] = d;
    }
    // Canonical form: every node except the root (last) must be reachable from a parent.
    for i in 0..n - 1 {
        if !used[i as usize] {
            return Err(Error::InvalidCondition);
        }
    }
    Ok(())
}

fn funding_of(members: &Vec<Commitment>, req: &FundingReq) -> Result<i128, Error> {
    let mut received = 0_i128;
    let mut paid = 0_i128;
    for m in members.iter() {
        if m.asset != req.asset {
            continue;
        }
        // Self-payments are rejected at registration; the guard keeps the rule explicit.
        if m.beneficiary == req.recipient && m.owner != req.recipient {
            received = received
                .checked_add(m.amount)
                .ok_or(Error::AmountOverflow)?;
        }
        if m.owner == req.recipient && m.beneficiary != req.recipient {
            paid = paid.checked_add(m.amount).ok_or(Error::AmountOverflow)?;
        }
    }
    match req.measure {
        FundingMeasure::Gross => Ok(received),
        FundingMeasure::Net => received.checked_sub(paid).ok_or(Error::AmountOverflow),
    }
}

/// Evaluate a validated condition against a coalition (ids sorted, members aligned).
pub fn evaluate(
    nodes: &Vec<Node>,
    ids: &Vec<BytesN<32>>,
    members: &Vec<Commitment>,
) -> Result<bool, Error> {
    let n = nodes.len();
    let mut value = [false; MAX_NODES as usize];
    for i in 0..n {
        let v = match nodes.get_unchecked(i) {
            Node::Always => true,
            Node::Requires(id) => ids.binary_search(&id).is_ok(),
            Node::Funding(req) => funding_of(members, &req)? >= req.min_amount,
            Node::All(children) => children.iter().all(|c| value[c as usize]),
            Node::Any(children) => children.iter().any(|c| value[c as usize]),
        };
        value[i as usize] = v;
    }
    Ok(value[(n - 1) as usize])
}

#[contract]
pub struct RippleEscrow;

#[contractimpl]
impl RippleEscrow {
    /// Create an immutable group policy. Only `creator` can create the group whose ID is
    /// derived from (creator, nonce), so group IDs cannot be squatted.
    pub fn create_group(
        env: Env,
        creator: Address,
        nonce: u64,
        asset: Address,
        participants: Vec<Address>,
        recipients: Vec<Address>,
    ) -> Result<BytesN<32>, Error> {
        creator.require_auth();
        if participants.is_empty()
            || recipients.is_empty()
            || participants.len() > MAX_GROUP_MEMBERS
            || recipients.len() > MAX_GROUP_MEMBERS
            || !distinct(&participants)
            || !distinct(&recipients)
        {
            return Err(Error::InvalidGroup);
        }
        let id = group_id(&env, &creator, nonce);
        let key = DataKey::Group(id.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::GroupExists);
        }
        let group = Group {
            id: id.clone(),
            creator: creator.clone(),
            asset: asset.clone(),
            participants,
            recipients,
        };
        env.storage().persistent().set(&key, &group);
        extend(&env, &key);
        GroupCreated {
            group: id.clone(),
            creator,
            asset,
        }
        .publish(&env);
        Ok(id)
    }

    /// Register an owner-authorised commitment and move its amount into escrow.
    /// Returns its content-addressed ID.
    #[allow(clippy::too_many_arguments)]
    pub fn register(
        env: Env,
        owner: Address,
        group: BytesN<32>,
        beneficiary: Address,
        amount: i128,
        expires_at: u64,
        nonce: u64,
        condition: Vec<Node>,
    ) -> Result<BytesN<32>, Error> {
        owner.require_auth();
        let policy: Group = env
            .storage()
            .persistent()
            .get(&DataKey::Group(group.clone()))
            .ok_or(Error::UnknownGroup)?;
        if !contains(&policy.participants, &owner) {
            return Err(Error::NotGroupParticipant);
        }
        if !contains(&policy.recipients, &beneficiary) {
            return Err(Error::RecipientNotAllowed);
        }
        if owner == beneficiary {
            return Err(Error::SelfPayment);
        }
        if amount <= 0 || amount > MAX_AMOUNT {
            return Err(Error::InvalidAmount);
        }
        let now = env.ledger().timestamp();
        if expires_at <= now {
            return Err(Error::InvalidExpiry);
        }
        if expires_at - now > MAX_EXPIRY_SECONDS {
            return Err(Error::ExpiryTooFar);
        }
        let id = commitment_id(
            &env,
            &group,
            &owner,
            &beneficiary,
            &policy.asset,
            amount,
            expires_at,
            nonce,
        );
        validate_condition(&id, &policy, &condition)?;
        let key = DataKey::Commitment(id.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::DuplicateId);
        }

        token::Client::new(&env, &policy.asset).transfer(
            &owner,
            env.current_contract_address(),
            &amount,
        );
        let item = Commitment {
            id: id.clone(),
            group: group.clone(),
            owner: owner.clone(),
            beneficiary: beneficiary.clone(),
            asset: policy.asset,
            amount,
            expires_at,
            nonce,
            condition,
            status: Status::Escrowed,
        };
        env.storage().persistent().set(&key, &item);
        extend(&env, &key);
        CommitmentRegistered {
            id: id.clone(),
            owner,
            group,
            beneficiary,
            amount,
            expires_at,
        }
        .publish(&env);
        Ok(id)
    }

    /// Settle one canonical coalition (IDs strictly ascending). Every distinct owner must
    /// authorise `settlement_digest(contract, group, [(id, registered condition)...])`, so
    /// nobody can settle a coalition, or a coalition under conditional terms, that a
    /// member did not choose. Every member's condition is re-evaluated here
    /// against the submitted set; the off-chain solver is never trusted.
    pub fn settle(env: Env, ids: Vec<BytesN<32>>) -> Result<i128, Error> {
        if ids.is_empty() {
            return Err(Error::EmptyCoalition);
        }
        check_canonical(&ids)?;
        let now = env.ledger().timestamp();
        let mut members = Vec::<Commitment>::new(&env);
        let mut total = 0_i128;
        for id in ids.iter() {
            let item: Commitment = env
                .storage()
                .persistent()
                .get(&DataKey::Commitment(id))
                .ok_or(Error::UnknownCommitment)?;
            if item.status != Status::Escrowed {
                return Err(Error::WrongStatus);
            }
            if item.expires_at <= now {
                return Err(Error::Expired);
            }
            if let Some(first) = members.first() {
                if first.group != item.group {
                    return Err(Error::MixedGroup);
                }
                if first.asset != item.asset {
                    return Err(Error::MixedAsset);
                }
            }
            total = total
                .checked_add(item.amount)
                .ok_or(Error::AmountOverflow)?;
            members.push_back(item);
        }
        let group = members.get_unchecked(0).group;
        // Computed here from the registered conditions, never taken from the caller.
        let digest = settlement_digest(
            &env,
            &env.current_contract_address(),
            &group,
            &bound_terms(&env, &members),
        );

        // Conditions are checked before authorisation so that an incompatible coalition
        // fails without consuming any signature nonce. Both happen before any transfer.
        for m in members.iter() {
            if !evaluate(&m.condition, &ids, &members)? {
                return Err(Error::UnsatisfiedCondition);
            }
        }

        // Consent: each distinct owner authorises this exact coalition once.
        let args: Vec<Val> = Vec::from_array(&env, [digest.clone().into_val(&env)]);
        for i in 0..members.len() {
            let owner = members.get_unchecked(i).owner;
            let mut seen = false;
            for j in 0..i {
                if members.get_unchecked(j).owner == owner {
                    seen = true;
                    break;
                }
            }
            if !seen {
                owner.require_auth_for_args(args.clone());
            }
        }

        // Storage writes and SAC transfers share the invocation: any failed transfer
        // rolls back every transfer and status change.
        for m in members.iter() {
            token::Client::new(&env, &m.asset).transfer(
                &env.current_contract_address(),
                &m.beneficiary,
                &m.amount,
            );
        }
        for m in members.iter() {
            let key = DataKey::Commitment(m.id.clone());
            let mut settled = m.clone();
            settled.status = Status::Settled;
            env.storage().persistent().set(&key, &settled);
            extend(&env, &key);
        }
        CoalitionSettled {
            group,
            digest,
            ids,
            total,
        }
        .publish(&env);
        Ok(total)
    }

    /// Return escrow to the owner. Before expiry only the owner may withdraw; at or after
    /// expiry anyone may trigger the refund. A settled commitment can never be refunded.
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
        let withdrawn = env.ledger().timestamp() < item.expires_at;
        if withdrawn {
            item.owner.require_auth();
        }
        token::Client::new(&env, &item.asset).transfer(
            &env.current_contract_address(),
            &item.owner,
            &item.amount,
        );
        item.status = Status::Refunded;
        env.storage().persistent().set(&key, &item);
        extend(&env, &key);
        CommitmentRefunded {
            id,
            owner: item.owner,
            amount: item.amount,
            withdrawn,
        }
        .publish(&env);
        Ok(item.amount)
    }

    pub fn get_commitment(env: Env, id: BytesN<32>) -> Option<Commitment> {
        env.storage().persistent().get(&DataKey::Commitment(id))
    }

    pub fn get_group(env: Env, id: BytesN<32>) -> Option<Group> {
        env.storage().persistent().get(&DataKey::Group(id))
    }

    /// Pure helper: the ID a commitment with these terms would receive.
    #[allow(clippy::too_many_arguments)]
    pub fn commitment_id(
        env: Env,
        group: BytesN<32>,
        owner: Address,
        beneficiary: Address,
        asset: Address,
        amount: i128,
        expires_at: u64,
        nonce: u64,
    ) -> BytesN<32> {
        commitment_id(
            &env,
            &group,
            &owner,
            &beneficiary,
            &asset,
            amount,
            expires_at,
            nonce,
        )
    }

    /// Pure helper: the group ID (creator, nonce) would receive.
    pub fn group_id(env: Env, creator: Address, nonce: u64) -> BytesN<32> {
        group_id(&env, &creator, nonce)
    }

    /// Pure helper: the digest owners authorise for a coalition with the given
    /// `(id, condition)` terms in canonical order, e.g. before hypothetical members are
    /// registered. It does not read storage; `settle` recomputes it from storage.
    pub fn consent_digest(
        env: Env,
        group: BytesN<32>,
        members: Vec<(BytesN<32>, Vec<Node>)>,
    ) -> BytesN<32> {
        settlement_digest(&env, &env.current_contract_address(), &group, &members)
    }

    /// The digest `settle` will require for these registered commitments, computed from
    /// their stored conditions (for independent checking before signing).
    pub fn settlement_digest(env: Env, ids: Vec<BytesN<32>>) -> Result<BytesN<32>, Error> {
        if ids.is_empty() {
            return Err(Error::EmptyCoalition);
        }
        check_canonical(&ids)?;
        let mut members = Vec::<Commitment>::new(&env);
        for id in ids.iter() {
            let item: Commitment = env
                .storage()
                .persistent()
                .get(&DataKey::Commitment(id))
                .ok_or(Error::UnknownCommitment)?;
            members.push_back(item);
        }
        let group = members.get_unchecked(0).group;
        Ok(settlement_digest(
            &env,
            &env.current_contract_address(),
            &group,
            &bound_terms(&env, &members),
        ))
    }
}

/// Test environment without on-disk snapshots (thousands of generated cases).
#[cfg(test)]
pub(crate) fn test_env() -> Env {
    Env::new_with_config(soroban_sdk::testutils::EnvTestConfig {
        capture_snapshot_at_drop: false,
    })
}

#[cfg(test)]
mod consent;
#[cfg(test)]
mod equivalence;
#[cfg(test)]
mod phase4b_regression;
#[cfg(test)]
mod test;
