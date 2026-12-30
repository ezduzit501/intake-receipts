//! # Intake SLA
//!
//! An on-chain speed-to-lead scorecard for small law firms.
//!
//! A firm registers with an SLA target in seconds (for example 300, five
//! minutes). The owner adds intake staff addresses. A staff member, or the
//! key the firm's phone system signs with, logs each new inquiry with
//! [`IntakeSla::log_lead`]. Only a 32-byte hash of the firm's own lead record
//! goes on chain, never a name, phone number or case detail.
//!
//! The contract stamps `received_at` from the ledger clock, so a lead can not
//! be backdated. The first [`IntakeSla::respond`] call fixes the response
//! time for good. If nobody answers in time, anyone can call
//! [`IntakeSla::mark_overdue`], so an ignored lead still counts as a breach.
//! Bookings and outcomes are recorded too. Every change updates the firm's
//! stats in place, so [`IntakeSla::scorecard`] is one cheap read.
//!
//! Firms, stats, staff, leads and indexes live in persistent storage. The
//! two id counters live in instance storage. TTLs are extended on every
//! touch so testnet entries stay alive.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, BytesN, Env,
    String, Vec,
};

/// Entries are bumped to this many ledgers when they drop below
/// [`TTL_THRESHOLD`].
const TTL_EXTEND_TO: u32 = 500_000;
const TTL_THRESHOLD: u32 = 100_000;
/// Largest page returned by [`IntakeSla::firm_leads`].
const MAX_PAGE: u32 = 25;
/// Shortest and longest SLA target a firm can set: 1 second to 7 days.
pub const MIN_SLA_SECONDS: u64 = 1;
pub const MAX_SLA_SECONDS: u64 = 7 * 24 * 60 * 60;
/// Longest firm name in bytes.
pub const MAX_NAME_LEN: u32 = 64;
/// Basis points in 100 percent.
const BPS: u64 = 10_000;

// ---------------------------------------------------------------- types

/// Where an inquiry came in.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LeadSource {
    Call,
    Web,
    Text,
    Referral,
}

/// What happened on the first response attempt.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ResponseOutcome {
    /// Stored on a lead until the first response. Rejected as an argument.
    None,
    /// Spoke with the person.
    Reached,
    /// Left a voicemail.
    Voicemail,
    /// Sent a text or email reply.
    Text,
    /// Called back, nobody picked up, no message left.
    NoAnswer,
}

/// How a lead ended.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CloseOutcome {
    /// Stored on a lead until it is closed. Rejected as an argument.
    None,
    Retained,
    NotAFit,
    Lost,
}

/// Where a lead is in the pipeline.
#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LeadStatus {
    /// Logged, nobody has responded yet.
    Waiting,
    /// First response recorded.
    Responded,
    /// Consultation booked.
    ConsultBooked,
    /// Final outcome recorded. No more changes.
    Closed,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Firm {
    pub id: u32,
    pub owner: Address,
    pub name: String,
    /// SLA target for leads logged from now on.
    pub sla_seconds: u64,
    pub created_at: u64,
    /// Staff added by the owner. The owner is always allowed and is not counted.
    pub staff_count: u32,
}

/// Running totals, updated on every lead event.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct FirmStats {
    pub total_leads: u32,
    pub responded: u32,
    pub within_sla: u32,
    /// Leads answered late, or flagged overdue while still waiting. Counted once per lead.
    pub breaches: u32,
    pub booked: u32,
    pub retained: u32,
    pub not_a_fit: u32,
    pub lost: u32,
    pub total_response_seconds: u64,
    /// Fastest and slowest first response. Zero until the first response.
    pub fastest_seconds: u64,
    pub slowest_seconds: u64,
}

/// What [`IntakeSla::scorecard`] returns: the stats plus derived rates.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Scorecard {
    pub firm_id: u32,
    pub name: String,
    pub sla_seconds: u64,
    pub stats: FirmStats,
    /// Leads with no response yet.
    pub waiting: u32,
    /// Leads whose SLA result is known: within_sla + breaches.
    pub decided: u32,
    /// within_sla / decided, in basis points (10000 = 100%). Zero when nothing is decided.
    pub sla_bps: u32,
    /// Average first-response time over responded leads. Zero when none.
    pub avg_response_seconds: u64,
    /// booked / total_leads, in basis points.
    pub booked_bps: u32,
    /// retained / total_leads, in basis points.
    pub retained_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Lead {
    pub id: u32,
    pub firm_id: u32,
    /// SHA-256 of the firm's own off-chain lead record, salted. Never raw client data.
    pub lead_hash: BytesN<32>,
    pub source: LeadSource,
    pub logged_by: Address,
    /// Ledger timestamp when the lead was logged. Not caller supplied.
    pub received_at: u64,
    /// SLA target in force when the lead was logged.
    pub sla_seconds: u64,
    pub status: LeadStatus,
    pub responded_at: u64,
    pub response_seconds: u64,
    pub responded_by: Option<Address>,
    /// `None` until the first response.
    pub response_outcome: ResponseOutcome,
    pub within_sla: bool,
    /// True once the lead counts as a breach (late response or flagged overdue).
    pub breached: bool,
    pub booked_at: u64,
    pub closed_at: u64,
    /// `None` until the lead is closed.
    pub close_outcome: CloseOutcome,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    FirmNotFound = 1,
    LeadNotFound = 2,
    NotStaff = 3,
    AlreadyStaff = 4,
    InvalidSla = 5,
    InvalidName = 6,
    InvalidHash = 7,
    DuplicateLead = 8,
    AlreadyResponded = 9,
    NotResponded = 10,
    AlreadyBooked = 11,
    AlreadyClosed = 12,
    NotOverdue = 13,
    AlreadyFlagged = 14,
    Overflow = 15,
    CannotRemoveOwner = 16,
    InvalidOutcome = 17,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    /// Instance: number of firms registered (last firm id).
    FirmCount,
    /// Instance: number of leads logged across all firms (last lead id).
    LeadCount,
    /// Persistent: firm by id.
    Firm(u32),
    /// Persistent: running stats for a firm.
    Stats(u32),
    /// Persistent: present while an address is staff for a firm.
    Staff(u32, Address),
    /// Persistent: lead by global id.
    Lead(u32),
    /// Persistent: a firm's n-th lead (0 based) to its global lead id.
    FirmLead(u32, u32),
    /// Persistent: lead hash to lead id, per firm. Blocks duplicates.
    LeadHash(u32, BytesN<32>),
}

// ---------------------------------------------------------------- events

/// Topics: `["firm_registered", firm_id]`.
#[contractevent(topics = ["firm_registered"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FirmRegisteredEvent {
    #[topic]
    pub firm_id: u32,
    pub owner: Address,
    pub name: String,
    pub sla_seconds: u64,
}

/// Topics: `["staff_added", firm_id, staff]`.
#[contractevent(topics = ["staff_added"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StaffAddedEvent {
    #[topic]
    pub firm_id: u32,
    #[topic]
    pub staff: Address,
}

/// Topics: `["staff_removed", firm_id, staff]`.
#[contractevent(topics = ["staff_removed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StaffRemovedEvent {
    #[topic]
    pub firm_id: u32,
    #[topic]
    pub staff: Address,
}

/// Topics: `["sla_changed", firm_id]`.
#[contractevent(topics = ["sla_changed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SlaChangedEvent {
    #[topic]
    pub firm_id: u32,
    pub old_sla_seconds: u64,
    pub new_sla_seconds: u64,
}

/// Topics: `["lead_logged", firm_id, lead_id]`.
#[contractevent(topics = ["lead_logged"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LeadLoggedEvent {
    #[topic]
    pub firm_id: u32,
    #[topic]
    pub lead_id: u32,
    pub lead_hash: BytesN<32>,
    pub source: LeadSource,
    pub staff: Address,
    pub received_at: u64,
    pub sla_seconds: u64,
}

/// Topics: `["lead_responded", firm_id, lead_id]`.
#[contractevent(topics = ["lead_responded"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LeadRespondedEvent {
    #[topic]
    pub firm_id: u32,
    #[topic]
    pub lead_id: u32,
    pub staff: Address,
    pub outcome: ResponseOutcome,
    pub response_seconds: u64,
    pub within_sla: bool,
}

/// Topics: `["lead_overdue", firm_id, lead_id]`. A lead passed its SLA
/// with no response and someone put that on the record.
#[contractevent(topics = ["lead_overdue"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LeadOverdueEvent {
    #[topic]
    pub firm_id: u32,
    #[topic]
    pub lead_id: u32,
    pub received_at: u64,
    pub sla_seconds: u64,
    pub flagged_at: u64,
}

/// Topics: `["lead_booked", firm_id, lead_id]`.
#[contractevent(topics = ["lead_booked"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LeadBookedEvent {
    #[topic]
    pub firm_id: u32,
    #[topic]
    pub lead_id: u32,
    pub staff: Address,
    pub booked_at: u64,
}

/// Topics: `["lead_closed", firm_id, lead_id]`.
#[contractevent(topics = ["lead_closed"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LeadClosedEvent {
    #[topic]
    pub firm_id: u32,
    #[topic]
    pub lead_id: u32,
    pub staff: Address,
    pub outcome: CloseOutcome,
    pub closed_at: u64,
}

// ---------------------------------------------------------------- storage helpers

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn bump(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn put<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &DataKey, value: &V) {
    env.storage().persistent().set(key, value);
    bump(env, key);
}

fn load_firm(env: &Env, firm_id: u32) -> Result<Firm, Error> {
    let key = DataKey::Firm(firm_id);
    let firm: Firm = env
        .storage()
        .persistent()
        .get(&key)
        .ok_or(Error::FirmNotFound)?;
    bump(env, &key);
    Ok(firm)
}

fn load_stats(env: &Env, firm_id: u32) -> FirmStats {
    let key = DataKey::Stats(firm_id);
    let stats: FirmStats = env.storage().persistent().get(&key).unwrap_or_default();
    if env.storage().persistent().has(&key) {
        bump(env, &key);
    }
    stats
}

fn load_lead(env: &Env, lead_id: u32) -> Result<Lead, Error> {
    let key = DataKey::Lead(lead_id);
    let lead: Lead = env
        .storage()
        .persistent()
        .get(&key)
        .ok_or(Error::LeadNotFound)?;
    bump(env, &key);
    Ok(lead)
}

fn staff_listed(env: &Env, firm_id: u32, who: &Address) -> bool {
    let key = DataKey::Staff(firm_id, who.clone());
    let listed = env.storage().persistent().has(&key);
    if listed {
        bump(env, &key);
    }
    listed
}

/// Staff check for writes. The owner is always allowed.
fn require_staff(env: &Env, firm: &Firm, who: &Address) -> Result<(), Error> {
    if &firm.owner == who || staff_listed(env, firm.id, who) {
        Ok(())
    } else {
        Err(Error::NotStaff)
    }
}

fn incr(v: u32) -> Result<u32, Error> {
    v.checked_add(1).ok_or(Error::Overflow)
}

fn next_id(env: &Env, key: &DataKey) -> Result<u32, Error> {
    let id = incr(env.storage().instance().get::<_, u32>(key).unwrap_or(0))?;
    env.storage().instance().set(key, &id);
    bump_instance(env);
    Ok(id)
}

/// `part / whole` in basis points, rounded down. Zero when `whole` is zero.
fn bps(part: u32, whole: u32) -> u32 {
    if whole == 0 {
        return 0;
    }
    // part <= whole in every call, so the result fits in u32.
    ((part as u64) * BPS / (whole as u64)) as u32
}

fn validate_sla(sla_seconds: u64) -> Result<(), Error> {
    if !(MIN_SLA_SECONDS..=MAX_SLA_SECONDS).contains(&sla_seconds) {
        return Err(Error::InvalidSla);
    }
    Ok(())
}

// ---------------------------------------------------------------- contract

#[contract]
pub struct IntakeSla;

#[contractimpl]
impl IntakeSla {
    // ------------------------------------------------------------ firm admin

    /// Registers a firm and returns its id (ids start at 1). The owner signs.
    pub fn register_firm(
        env: Env,
        owner: Address,
        name: String,
        sla_seconds: u64,
    ) -> Result<u32, Error> {
        owner.require_auth();
        if name.is_empty() || name.len() > MAX_NAME_LEN {
            return Err(Error::InvalidName);
        }
        validate_sla(sla_seconds)?;

        let firm_id = next_id(&env, &DataKey::FirmCount)?;
        let firm = Firm {
            id: firm_id,
            owner: owner.clone(),
            name: name.clone(),
            sla_seconds,
            created_at: env.ledger().timestamp(),
            staff_count: 0,
        };
        put(&env, &DataKey::Firm(firm_id), &firm);
        put(&env, &DataKey::Stats(firm_id), &FirmStats::default());

        FirmRegisteredEvent {
            firm_id,
            owner,
            name,
            sla_seconds,
        }
        .publish(&env);
        Ok(firm_id)
    }

    /// Owner adds an intake staff address (a person or a phone system key).
    pub fn add_staff(env: Env, firm_id: u32, staff: Address) -> Result<(), Error> {
        let mut firm = load_firm(&env, firm_id)?;
        firm.owner.require_auth();
        if staff == firm.owner || staff_listed(&env, firm_id, &staff) {
            return Err(Error::AlreadyStaff);
        }
        put(&env, &DataKey::Staff(firm_id, staff.clone()), &true);
        firm.staff_count = incr(firm.staff_count)?;
        put(&env, &DataKey::Firm(firm_id), &firm);
        bump_instance(&env);

        StaffAddedEvent { firm_id, staff }.publish(&env);
        Ok(())
    }

    /// Owner removes a staff address. Leads it already logged stay as they are.
    pub fn remove_staff(env: Env, firm_id: u32, staff: Address) -> Result<(), Error> {
        let mut firm = load_firm(&env, firm_id)?;
        firm.owner.require_auth();
        if staff == firm.owner {
            return Err(Error::CannotRemoveOwner);
        }
        if !staff_listed(&env, firm_id, &staff) {
            return Err(Error::NotStaff);
        }
        env.storage()
            .persistent()
            .remove(&DataKey::Staff(firm_id, staff.clone()));
        firm.staff_count = firm.staff_count.saturating_sub(1);
        put(&env, &DataKey::Firm(firm_id), &firm);
        bump_instance(&env);

        StaffRemovedEvent { firm_id, staff }.publish(&env);
        Ok(())
    }

    /// Owner changes the SLA target. Applies to leads logged after this call
    /// only. Every lead keeps the target it was logged under.
    pub fn set_sla(env: Env, firm_id: u32, sla_seconds: u64) -> Result<(), Error> {
        let mut firm = load_firm(&env, firm_id)?;
        firm.owner.require_auth();
        validate_sla(sla_seconds)?;
        let old_sla_seconds = firm.sla_seconds;
        firm.sla_seconds = sla_seconds;
        put(&env, &DataKey::Firm(firm_id), &firm);
        bump_instance(&env);

        SlaChangedEvent {
            firm_id,
            old_sla_seconds,
            new_sla_seconds: sla_seconds,
        }
        .publish(&env);
        Ok(())
    }

    // ------------------------------------------------------------ lead lifecycle

    /// Staff logs a new inquiry and gets back its lead id. `received_at` is
    /// the ledger time of this call. The same `lead_hash` can be logged only
    /// once per firm.
    pub fn log_lead(
        env: Env,
        firm_id: u32,
        staff: Address,
        lead_hash: BytesN<32>,
        source: LeadSource,
    ) -> Result<u32, Error> {
        staff.require_auth();
        let firm = load_firm(&env, firm_id)?;
        require_staff(&env, &firm, &staff)?;
        if lead_hash == BytesN::from_array(&env, &[0u8; 32]) {
            return Err(Error::InvalidHash);
        }
        let hash_key = DataKey::LeadHash(firm_id, lead_hash.clone());
        if env.storage().persistent().has(&hash_key) {
            return Err(Error::DuplicateLead);
        }

        let mut stats = load_stats(&env, firm_id);
        let index = stats.total_leads;
        stats.total_leads = incr(stats.total_leads)?;
        let lead_id = next_id(&env, &DataKey::LeadCount)?;
        let received_at = env.ledger().timestamp();

        let lead = Lead {
            id: lead_id,
            firm_id,
            lead_hash: lead_hash.clone(),
            source,
            logged_by: staff.clone(),
            received_at,
            sla_seconds: firm.sla_seconds,
            status: LeadStatus::Waiting,
            responded_at: 0,
            response_seconds: 0,
            responded_by: None,
            response_outcome: ResponseOutcome::None,
            within_sla: false,
            breached: false,
            booked_at: 0,
            closed_at: 0,
            close_outcome: CloseOutcome::None,
        };
        put(&env, &DataKey::Lead(lead_id), &lead);
        put(&env, &hash_key, &lead_id);
        put(&env, &DataKey::FirmLead(firm_id, index), &lead_id);
        put(&env, &DataKey::Stats(firm_id), &stats);

        LeadLoggedEvent {
            firm_id,
            lead_id,
            lead_hash,
            source,
            staff,
            received_at,
            sla_seconds: firm.sla_seconds,
        }
        .publish(&env);
        Ok(lead_id)
    }

    /// Staff records the first response. Only the first one counts. Returns
    /// the response time in seconds, measured on the ledger clock.
    pub fn respond(
        env: Env,
        lead_id: u32,
        staff: Address,
        outcome: ResponseOutcome,
    ) -> Result<u64, Error> {
        staff.require_auth();
        if outcome == ResponseOutcome::None {
            return Err(Error::InvalidOutcome);
        }
        let mut lead = load_lead(&env, lead_id)?;
        let firm = load_firm(&env, lead.firm_id)?;
        require_staff(&env, &firm, &staff)?;
        if lead.status != LeadStatus::Waiting {
            return Err(Error::AlreadyResponded);
        }

        let now = env.ledger().timestamp();
        let response_seconds = now.checked_sub(lead.received_at).ok_or(Error::Overflow)?;
        let within_sla = !lead.breached && response_seconds <= lead.sla_seconds;

        let mut stats = load_stats(&env, lead.firm_id);
        stats.responded = incr(stats.responded)?;
        stats.total_response_seconds = stats
            .total_response_seconds
            .checked_add(response_seconds)
            .ok_or(Error::Overflow)?;
        if stats.responded == 1 {
            stats.fastest_seconds = response_seconds;
            stats.slowest_seconds = response_seconds;
        } else {
            stats.fastest_seconds = stats.fastest_seconds.min(response_seconds);
            stats.slowest_seconds = stats.slowest_seconds.max(response_seconds);
        }
        if within_sla {
            stats.within_sla = incr(stats.within_sla)?;
        } else if !lead.breached {
            stats.breaches = incr(stats.breaches)?;
        }

        lead.status = LeadStatus::Responded;
        lead.responded_at = now;
        lead.response_seconds = response_seconds;
        lead.responded_by = Some(staff.clone());
        lead.response_outcome = outcome;
        lead.within_sla = within_sla;
        lead.breached = !within_sla;
        put(&env, &DataKey::Lead(lead_id), &lead);
        put(&env, &DataKey::Stats(lead.firm_id), &stats);
        bump_instance(&env);

        LeadRespondedEvent {
            firm_id: lead.firm_id,
            lead_id,
            staff,
            outcome,
            response_seconds,
            within_sla,
        }
        .publish(&env);
        Ok(response_seconds)
    }

    /// Anyone may call once a waiting lead is past its SLA target. The lead
    /// counts as a breach now, even if nobody ever responds. A later response
    /// is still recorded but is not counted as a second breach.
    pub fn mark_overdue(env: Env, lead_id: u32) -> Result<(), Error> {
        let mut lead = load_lead(&env, lead_id)?;
        if lead.status != LeadStatus::Waiting {
            return Err(Error::AlreadyResponded);
        }
        if lead.breached {
            return Err(Error::AlreadyFlagged);
        }
        let now = env.ledger().timestamp();
        let deadline = lead
            .received_at
            .checked_add(lead.sla_seconds)
            .ok_or(Error::Overflow)?;
        if now <= deadline {
            return Err(Error::NotOverdue);
        }

        let mut stats = load_stats(&env, lead.firm_id);
        stats.breaches = incr(stats.breaches)?;
        lead.breached = true;
        put(&env, &DataKey::Lead(lead_id), &lead);
        put(&env, &DataKey::Stats(lead.firm_id), &stats);
        bump_instance(&env);

        LeadOverdueEvent {
            firm_id: lead.firm_id,
            lead_id,
            received_at: lead.received_at,
            sla_seconds: lead.sla_seconds,
            flagged_at: now,
        }
        .publish(&env);
        Ok(())
    }

    /// Staff marks that a consultation was booked. The lead must have a response.
    pub fn book(env: Env, lead_id: u32, staff: Address) -> Result<(), Error> {
        staff.require_auth();
        let mut lead = load_lead(&env, lead_id)?;
        let firm = load_firm(&env, lead.firm_id)?;
        require_staff(&env, &firm, &staff)?;
        match lead.status {
            LeadStatus::Responded => {}
            LeadStatus::Waiting => return Err(Error::NotResponded),
            LeadStatus::ConsultBooked => return Err(Error::AlreadyBooked),
            LeadStatus::Closed => return Err(Error::AlreadyClosed),
        }

        let mut stats = load_stats(&env, lead.firm_id);
        stats.booked = incr(stats.booked)?;
        let now = env.ledger().timestamp();
        lead.status = LeadStatus::ConsultBooked;
        lead.booked_at = now;
        put(&env, &DataKey::Lead(lead_id), &lead);
        put(&env, &DataKey::Stats(lead.firm_id), &stats);
        bump_instance(&env);

        LeadBookedEvent {
            firm_id: lead.firm_id,
            lead_id,
            staff,
            booked_at: now,
        }
        .publish(&env);
        Ok(())
    }

    /// Staff records the final outcome. The lead must have a response. Final.
    pub fn close(
        env: Env,
        lead_id: u32,
        staff: Address,
        outcome: CloseOutcome,
    ) -> Result<(), Error> {
        staff.require_auth();
        if outcome == CloseOutcome::None {
            return Err(Error::InvalidOutcome);
        }
        let mut lead = load_lead(&env, lead_id)?;
        let firm = load_firm(&env, lead.firm_id)?;
        require_staff(&env, &firm, &staff)?;
        match lead.status {
            LeadStatus::Responded | LeadStatus::ConsultBooked => {}
            LeadStatus::Waiting => return Err(Error::NotResponded),
            LeadStatus::Closed => return Err(Error::AlreadyClosed),
        }

        let mut stats = load_stats(&env, lead.firm_id);
        match outcome {
            CloseOutcome::Retained => stats.retained = incr(stats.retained)?,
            CloseOutcome::NotAFit => stats.not_a_fit = incr(stats.not_a_fit)?,
            CloseOutcome::Lost => stats.lost = incr(stats.lost)?,
            CloseOutcome::None => return Err(Error::InvalidOutcome),
        }
        let now = env.ledger().timestamp();
        lead.status = LeadStatus::Closed;
        lead.closed_at = now;
        lead.close_outcome = outcome;
        put(&env, &DataKey::Lead(lead_id), &lead);
        put(&env, &DataKey::Stats(lead.firm_id), &stats);
        bump_instance(&env);

        LeadClosedEvent {
            firm_id: lead.firm_id,
            lead_id,
            staff,
            outcome,
            closed_at: now,
        }
        .publish(&env);
        Ok(())
    }

    // ------------------------------------------------------------ reads (anyone)

    /// One firm.
    pub fn firm(env: Env, firm_id: u32) -> Result<Firm, Error> {
        load_firm(&env, firm_id)
    }

    /// Raw running stats for a firm.
    pub fn stats(env: Env, firm_id: u32) -> Result<FirmStats, Error> {
        load_firm(&env, firm_id)?;
        Ok(load_stats(&env, firm_id))
    }

    /// Stats plus SLA %, average response time and conversion rates.
    pub fn scorecard(env: Env, firm_id: u32) -> Result<Scorecard, Error> {
        let firm = load_firm(&env, firm_id)?;
        let stats = load_stats(&env, firm_id);
        // within_sla + breaches <= total_leads, so this can not overflow.
        let decided = stats.within_sla + stats.breaches;
        let avg_response_seconds = if stats.responded == 0 {
            0
        } else {
            stats.total_response_seconds / stats.responded as u64
        };
        Ok(Scorecard {
            firm_id,
            name: firm.name,
            sla_seconds: firm.sla_seconds,
            waiting: stats.total_leads - stats.responded,
            decided,
            sla_bps: bps(stats.within_sla, decided),
            avg_response_seconds,
            booked_bps: bps(stats.booked, stats.total_leads),
            retained_bps: bps(stats.retained, stats.total_leads),
            stats,
        })
    }

    /// One lead by its global id.
    pub fn lead(env: Env, lead_id: u32) -> Result<Lead, Error> {
        load_lead(&env, lead_id)
    }

    /// A firm's leads in the order they were logged, from 0-based position
    /// `start`. `limit` is capped at 25.
    pub fn firm_leads(env: Env, firm_id: u32, start: u32, limit: u32) -> Result<Vec<Lead>, Error> {
        load_firm(&env, firm_id)?;
        let total = load_stats(&env, firm_id).total_leads;
        let end = start.saturating_add(limit.min(MAX_PAGE)).min(total);
        let mut out = Vec::new(&env);
        let mut i = start;
        while i < end {
            let key = DataKey::FirmLead(firm_id, i);
            if let Some(lead_id) = env.storage().persistent().get::<_, u32>(&key) {
                bump(&env, &key);
                out.push_back(load_lead(&env, lead_id)?);
            }
            i += 1;
        }
        Ok(out)
    }

    /// Finds a lead by its hash. Lets a firm show that a given inquiry was logged.
    pub fn lead_by_hash(env: Env, firm_id: u32, lead_hash: BytesN<32>) -> Result<Lead, Error> {
        let key = DataKey::LeadHash(firm_id, lead_hash);
        let lead_id: u32 = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(Error::LeadNotFound)?;
        bump(&env, &key);
        load_lead(&env, lead_id)
    }

    /// True for the owner and for every listed staff address.
    pub fn is_staff(env: Env, firm_id: u32, who: Address) -> Result<bool, Error> {
        let firm = load_firm(&env, firm_id)?;
        Ok(firm.owner == who || staff_listed(&env, firm_id, &who))
    }

    /// Number of firms registered (also the highest firm id).
    pub fn firm_count(env: Env) -> u32 {
        env.storage()
            .instance()
            .get::<_, u32>(&DataKey::FirmCount)
            .unwrap_or(0)
    }

    /// Number of leads logged across all firms (also the highest lead id).
    pub fn lead_count(env: Env) -> u32 {
        env.storage()
            .instance()
            .get::<_, u32>(&DataKey::LeadCount)
            .unwrap_or(0)
    }
}

#[cfg(test)]
mod test;
