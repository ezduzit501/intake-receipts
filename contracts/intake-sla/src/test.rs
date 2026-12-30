#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, AuthorizedFunction, Events as _, Ledger, MockAuth, MockAuthInvoke},
    Address, BytesN, Env, Event, IntoVal, String, Symbol,
};

const START: u64 = 1_750_000_000;
const SLA: u64 = 300;

struct Setup<'a> {
    env: Env,
    client: IntakeSlaClient<'a>,
    contract: Address,
    owner: Address,
    maya: Address,
    phone: Address,
    firm: u32,
}

/// Fictional firm with two staff keys: a person and a phone system key.
fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START);

    let contract = env.register(IntakeSla, ());
    let client = IntakeSlaClient::new(&env, &contract);

    let owner = Address::generate(&env);
    let maya = Address::generate(&env);
    let phone = Address::generate(&env);
    let firm = client.register_firm(
        &owner,
        &String::from_str(&env, "Harbor & Pine Law (fictional)"),
        &SLA,
    );
    client.add_staff(&firm, &maya);
    client.add_staff(&firm, &phone);

    Setup {
        env,
        client,
        contract,
        owner,
        maya,
        phone,
        firm,
    }
}

fn h(env: &Env, b: u8) -> BytesN<32> {
    BytesN::from_array(env, &[b; 32])
}

fn at(s: &Setup, t: u64) {
    s.env.ledger().set_timestamp(t);
}

fn log(s: &Setup, b: u8) -> u32 {
    s.client
        .log_lead(&s.firm, &s.phone, &h(&s.env, b), &LeadSource::Call)
}

// ---------------------------------------------------------------- firms and staff

#[test]
fn register_firm_stores_firm_and_empty_scorecard() {
    let s = setup();
    assert_eq!(s.firm, 1);
    assert_eq!(s.client.firm_count(), 1);
    let f = s.client.firm(&s.firm);
    assert_eq!(f.owner, s.owner);
    assert_eq!(f.sla_seconds, SLA);
    assert_eq!(f.created_at, START);
    assert_eq!(f.staff_count, 2);

    let sc = s.client.scorecard(&s.firm);
    assert_eq!(sc.stats, FirmStats::default());
    assert_eq!(sc.sla_bps, 0);
    assert_eq!(sc.decided, 0);
    assert_eq!(sc.avg_response_seconds, 0);
    assert_eq!(sc.waiting, 0);
}

#[test]
fn register_rejects_bad_name_and_sla() {
    let s = setup();
    let ok = String::from_str(&s.env, "Firm");
    let empty = String::from_str(&s.env, "");
    let long = String::from_str(&s.env, &"x".repeat(65));
    assert_eq!(
        s.client.try_register_firm(&s.owner, &empty, &SLA),
        Err(Ok(Error::InvalidName))
    );
    assert_eq!(
        s.client.try_register_firm(&s.owner, &long, &SLA),
        Err(Ok(Error::InvalidName))
    );
    assert_eq!(
        s.client.try_register_firm(&s.owner, &ok, &0),
        Err(Ok(Error::InvalidSla))
    );
    assert_eq!(
        s.client
            .try_register_firm(&s.owner, &ok, &(MAX_SLA_SECONDS + 1)),
        Err(Ok(Error::InvalidSla))
    );
    // Both bounds are accepted.
    let max_name = String::from_str(&s.env, &"x".repeat(64));
    assert_eq!(s.client.register_firm(&s.owner, &max_name, &1), 2);
    assert_eq!(s.client.register_firm(&s.owner, &ok, &MAX_SLA_SECONDS), 3);
    assert_eq!(s.client.firm_count(), 3);
}

#[test]
fn add_and_remove_staff_rules() {
    let s = setup();
    assert!(s.client.is_staff(&s.firm, &s.owner));
    assert!(s.client.is_staff(&s.firm, &s.maya));
    let stranger = Address::generate(&s.env);
    assert!(!s.client.is_staff(&s.firm, &stranger));

    assert_eq!(
        s.client.try_add_staff(&s.firm, &s.maya),
        Err(Ok(Error::AlreadyStaff))
    );
    assert_eq!(
        s.client.try_add_staff(&s.firm, &s.owner),
        Err(Ok(Error::AlreadyStaff))
    );
    assert_eq!(
        s.client.try_remove_staff(&s.firm, &stranger),
        Err(Ok(Error::NotStaff))
    );
    assert_eq!(
        s.client.try_remove_staff(&s.firm, &s.owner),
        Err(Ok(Error::CannotRemoveOwner))
    );

    s.client.remove_staff(&s.firm, &s.maya);
    assert!(!s.client.is_staff(&s.firm, &s.maya));
    assert_eq!(s.client.firm(&s.firm).staff_count, 1);
    // Can be added back.
    s.client.add_staff(&s.firm, &s.maya);
    assert_eq!(s.client.firm(&s.firm).staff_count, 2);
}

#[test]
fn unknown_firm_and_lead_fail() {
    let s = setup();
    let x = Address::generate(&s.env);
    assert_eq!(s.client.try_firm(&9), Err(Ok(Error::FirmNotFound)));
    assert_eq!(s.client.try_scorecard(&9), Err(Ok(Error::FirmNotFound)));
    assert_eq!(s.client.try_add_staff(&9, &x), Err(Ok(Error::FirmNotFound)));
    assert_eq!(
        s.client
            .try_log_lead(&9, &x, &h(&s.env, 1), &LeadSource::Web),
        Err(Ok(Error::FirmNotFound))
    );
    assert_eq!(s.client.try_lead(&1), Err(Ok(Error::LeadNotFound)));
    assert_eq!(
        s.client.try_respond(&1, &s.maya, &ResponseOutcome::Reached),
        Err(Ok(Error::LeadNotFound))
    );
    assert_eq!(s.client.try_mark_overdue(&1), Err(Ok(Error::LeadNotFound)));
}

// ---------------------------------------------------------------- happy path

#[test]
fn full_story_scorecard_moves() {
    let s = setup();

    // Five fictional inquiries over one morning.
    at(&s, START + 10);
    let a = s
        .client
        .log_lead(&s.firm, &s.phone, &h(&s.env, 1), &LeadSource::Call);
    at(&s, START + 20);
    let b = s
        .client
        .log_lead(&s.firm, &s.maya, &h(&s.env, 2), &LeadSource::Web);
    at(&s, START + 30);
    let c = s
        .client
        .log_lead(&s.firm, &s.phone, &h(&s.env, 3), &LeadSource::Text);
    at(&s, START + 40);
    let d = s
        .client
        .log_lead(&s.firm, &s.maya, &h(&s.env, 4), &LeadSource::Referral);
    at(&s, START + 50);
    let e = s
        .client
        .log_lead(&s.firm, &s.phone, &h(&s.env, 5), &LeadSource::Call);
    assert_eq!((a, b, c, d, e), (1, 2, 3, 4, 5));
    assert_eq!(s.client.scorecard(&s.firm).waiting, 5);

    // a: 90 s, b: 200 s, c: 300 s exactly (still inside), d: 1000 s (late).
    at(&s, START + 100);
    assert_eq!(s.client.respond(&a, &s.maya, &ResponseOutcome::Reached), 90);
    at(&s, START + 220);
    assert_eq!(s.client.respond(&b, &s.maya, &ResponseOutcome::Text), 200);
    at(&s, START + 330);
    assert_eq!(
        s.client.respond(&c, &s.owner, &ResponseOutcome::Voicemail),
        300
    );
    at(&s, START + 1040);
    assert_eq!(
        s.client.respond(&d, &s.maya, &ResponseOutcome::Reached),
        1000
    );
    // e is never answered. Anyone puts the breach on the record.
    s.client.mark_overdue(&e);

    s.client.book(&a, &s.maya);
    s.client.book(&d, &s.maya);
    s.client.close(&a, &s.maya, &CloseOutcome::Retained);
    s.client.close(&b, &s.maya, &CloseOutcome::NotAFit);
    s.client.close(&d, &s.owner, &CloseOutcome::Lost);

    let sc = s.client.scorecard(&s.firm);
    let st = &sc.stats;
    assert_eq!(st.total_leads, 5);
    assert_eq!(st.responded, 4);
    assert_eq!(st.within_sla, 3);
    assert_eq!(st.breaches, 2);
    assert_eq!(st.booked, 2);
    assert_eq!(st.retained, 1);
    assert_eq!(st.not_a_fit, 1);
    assert_eq!(st.lost, 1);
    assert_eq!(st.total_response_seconds, 90 + 200 + 300 + 1000);
    assert_eq!(st.fastest_seconds, 90);
    assert_eq!(st.slowest_seconds, 1000);
    assert_eq!(sc.waiting, 1);
    assert_eq!(sc.decided, 5);
    assert_eq!(sc.sla_bps, 6_000);
    assert_eq!(sc.avg_response_seconds, 397);
    assert_eq!(sc.booked_bps, 4_000);
    assert_eq!(sc.retained_bps, 2_000);
    assert_eq!(s.client.stats(&s.firm), sc.stats);

    let la = s.client.lead(&a);
    assert_eq!(la.status, LeadStatus::Closed);
    assert_eq!(la.received_at, START + 10);
    assert_eq!(la.responded_at, START + 100);
    assert_eq!(la.responded_by, Some(s.maya.clone()));
    assert_eq!(la.response_outcome, ResponseOutcome::Reached);
    assert!(la.within_sla && !la.breached);
    assert_eq!(la.booked_at, START + 1040);
    assert_eq!(la.close_outcome, CloseOutcome::Retained);
    let ld = s.client.lead(&d);
    assert!(!ld.within_sla && ld.breached);
    let le = s.client.lead(&e);
    assert_eq!(le.status, LeadStatus::Waiting);
    assert!(le.breached);
}

#[test]
fn received_at_is_ledger_time() {
    let s = setup();
    at(&s, START + 4_321);
    let id = log(&s, 9);
    let l = s.client.lead(&id);
    assert_eq!(l.received_at, START + 4_321);
    assert_eq!(l.sla_seconds, SLA);
    assert_eq!(l.logged_by, s.phone);
    assert_eq!(l.source, LeadSource::Call);
    assert_eq!(l.status, LeadStatus::Waiting);
    assert_eq!(l.responded_by, None);
    assert_eq!(l.response_outcome, ResponseOutcome::None);
    assert_eq!(l.close_outcome, CloseOutcome::None);
}

#[test]
fn placeholder_outcomes_are_rejected() {
    let s = setup();
    let id = log(&s, 1);
    assert_eq!(
        s.client.try_respond(&id, &s.maya, &ResponseOutcome::None),
        Err(Ok(Error::InvalidOutcome))
    );
    assert_eq!(s.client.lead(&id).status, LeadStatus::Waiting);
    s.client.respond(&id, &s.maya, &ResponseOutcome::Text);
    assert_eq!(
        s.client.try_close(&id, &s.maya, &CloseOutcome::None),
        Err(Ok(Error::InvalidOutcome))
    );
    assert_eq!(s.client.lead(&id).status, LeadStatus::Responded);
}

// ---------------------------------------------------------------- lead rules

#[test]
fn duplicate_hash_rejected_per_firm_only() {
    let s = setup();
    log(&s, 7);
    assert_eq!(
        s.client
            .try_log_lead(&s.firm, &s.maya, &h(&s.env, 7), &LeadSource::Web),
        Err(Ok(Error::DuplicateLead))
    );
    // A second firm may log the same hash. Firms do not see each other.
    let other_owner = Address::generate(&s.env);
    let other = s
        .client
        .register_firm(&other_owner, &String::from_str(&s.env, "Other"), &60);
    let id = s
        .client
        .log_lead(&other, &other_owner, &h(&s.env, 7), &LeadSource::Web);
    assert_eq!(s.client.lead(&id).firm_id, other);
    assert_eq!(s.client.scorecard(&s.firm).stats.total_leads, 1);
    assert_eq!(s.client.scorecard(&other).stats.total_leads, 1);
}

#[test]
fn zero_hash_rejected() {
    let s = setup();
    assert_eq!(
        s.client
            .try_log_lead(&s.firm, &s.phone, &h(&s.env, 0), &LeadSource::Call),
        Err(Ok(Error::InvalidHash))
    );
    assert_eq!(s.client.lead_count(), 0);
}

#[test]
fn non_staff_cannot_write() {
    let s = setup();
    let stranger = Address::generate(&s.env);
    assert_eq!(
        s.client
            .try_log_lead(&s.firm, &stranger, &h(&s.env, 1), &LeadSource::Call),
        Err(Ok(Error::NotStaff))
    );
    let id = log(&s, 1);
    assert_eq!(
        s.client
            .try_respond(&id, &stranger, &ResponseOutcome::Reached),
        Err(Ok(Error::NotStaff))
    );
    s.client.respond(&id, &s.maya, &ResponseOutcome::Reached);
    assert_eq!(s.client.try_book(&id, &stranger), Err(Ok(Error::NotStaff)));
    assert_eq!(
        s.client.try_close(&id, &stranger, &CloseOutcome::Lost),
        Err(Ok(Error::NotStaff))
    );
}

#[test]
fn staff_of_one_firm_cannot_touch_another() {
    let s = setup();
    let other_owner = Address::generate(&s.env);
    let other = s
        .client
        .register_firm(&other_owner, &String::from_str(&s.env, "Other"), &60);
    let theirs = s
        .client
        .log_lead(&other, &other_owner, &h(&s.env, 1), &LeadSource::Web);
    assert_eq!(
        s.client
            .try_respond(&theirs, &s.maya, &ResponseOutcome::Reached),
        Err(Ok(Error::NotStaff))
    );
    assert_eq!(
        s.client
            .try_log_lead(&other, &s.owner, &h(&s.env, 2), &LeadSource::Web),
        Err(Ok(Error::NotStaff))
    );
}

#[test]
fn removed_staff_lose_write_access() {
    let s = setup();
    let id = log(&s, 1);
    s.client.remove_staff(&s.firm, &s.phone);
    assert_eq!(
        s.client
            .try_respond(&id, &s.phone, &ResponseOutcome::Reached),
        Err(Ok(Error::NotStaff))
    );
    assert_eq!(
        s.client
            .try_log_lead(&s.firm, &s.phone, &h(&s.env, 2), &LeadSource::Call),
        Err(Ok(Error::NotStaff))
    );
    // The lead it logged is untouched and others can still work it.
    assert_eq!(s.client.lead(&id).logged_by, s.phone);
    s.client.respond(&id, &s.maya, &ResponseOutcome::Reached);
}

#[test]
fn only_first_response_counts() {
    let s = setup();
    let id = log(&s, 1);
    at(&s, START + 30);
    s.client.respond(&id, &s.maya, &ResponseOutcome::NoAnswer);
    let before = s.client.stats(&s.firm);
    at(&s, START + 60);
    assert_eq!(
        s.client
            .try_respond(&id, &s.owner, &ResponseOutcome::Reached),
        Err(Ok(Error::AlreadyResponded))
    );
    assert_eq!(s.client.stats(&s.firm), before);
    let l = s.client.lead(&id);
    assert_eq!(l.response_seconds, 30);
    assert_eq!(l.response_outcome, ResponseOutcome::NoAnswer);
}

#[test]
fn sla_boundary_is_inclusive() {
    let s = setup();
    let on_time = log(&s, 1);
    let late = s
        .client
        .log_lead(&s.firm, &s.maya, &h(&s.env, 2), &LeadSource::Web);
    at(&s, START + SLA);
    s.client
        .respond(&on_time, &s.maya, &ResponseOutcome::Reached);
    at(&s, START + SLA + 1);
    s.client.respond(&late, &s.maya, &ResponseOutcome::Reached);
    assert!(s.client.lead(&on_time).within_sla);
    assert!(!s.client.lead(&late).within_sla);
    let st = s.client.stats(&s.firm);
    assert_eq!((st.within_sla, st.breaches), (1, 1));
}

#[test]
fn instant_response_counts_as_zero_seconds() {
    let s = setup();
    let id = log(&s, 1);
    assert_eq!(s.client.respond(&id, &s.maya, &ResponseOutcome::Reached), 0);
    let st = s.client.stats(&s.firm);
    assert_eq!((st.fastest_seconds, st.slowest_seconds), (0, 0));
    assert_eq!(s.client.scorecard(&s.firm).sla_bps, 10_000);
}

#[test]
fn mark_overdue_timing_and_no_auth() {
    let s = setup();
    let id = log(&s, 1);
    at(&s, START + SLA);
    assert_eq!(s.client.try_mark_overdue(&id), Err(Ok(Error::NotOverdue)));
    at(&s, START + SLA + 1);
    // Clear every mocked signature: mark_overdue needs none.
    s.env.set_auths(&[]);
    s.client.mark_overdue(&id);
    assert_eq!(s.env.auths().len(), 0);
    assert_eq!(
        s.client.try_mark_overdue(&id),
        Err(Ok(Error::AlreadyFlagged))
    );
    let sc = s.client.scorecard(&s.firm);
    assert_eq!(sc.stats.breaches, 1);
    assert_eq!(sc.waiting, 1);
    assert_eq!(sc.sla_bps, 0);
}

#[test]
fn overdue_then_late_response_is_one_breach() {
    let s = setup();
    let id = log(&s, 1);
    at(&s, START + 900);
    s.client.mark_overdue(&id);
    at(&s, START + 1_200);
    assert_eq!(
        s.client.respond(&id, &s.maya, &ResponseOutcome::Voicemail),
        1_200
    );
    let st = s.client.stats(&s.firm);
    assert_eq!(st.breaches, 1);
    assert_eq!(st.within_sla, 0);
    assert_eq!(st.responded, 1);
    assert_eq!(
        s.client.try_mark_overdue(&id),
        Err(Ok(Error::AlreadyResponded))
    );
}

#[test]
fn sla_change_applies_to_new_leads_only() {
    let s = setup();
    let old = log(&s, 1);
    s.client.set_sla(&s.firm, &60);
    assert_eq!(s.client.firm(&s.firm).sla_seconds, 60);
    let new = log(&s, 2);
    assert_eq!(s.client.lead(&old).sla_seconds, SLA);
    assert_eq!(s.client.lead(&new).sla_seconds, 60);

    at(&s, START + 120);
    s.client.respond(&old, &s.maya, &ResponseOutcome::Reached);
    s.client.respond(&new, &s.maya, &ResponseOutcome::Reached);
    assert!(s.client.lead(&old).within_sla);
    assert!(!s.client.lead(&new).within_sla);
    assert_eq!(
        s.client.try_set_sla(&s.firm, &0),
        Err(Ok(Error::InvalidSla))
    );
}

#[test]
fn pipeline_order_is_enforced() {
    let s = setup();
    let id = log(&s, 1);
    assert_eq!(
        s.client.try_book(&id, &s.maya),
        Err(Ok(Error::NotResponded))
    );
    assert_eq!(
        s.client.try_close(&id, &s.maya, &CloseOutcome::Lost),
        Err(Ok(Error::NotResponded))
    );
    s.client.respond(&id, &s.maya, &ResponseOutcome::Reached);
    s.client.book(&id, &s.maya);
    assert_eq!(s.client.lead(&id).status, LeadStatus::ConsultBooked);
    assert_eq!(
        s.client.try_book(&id, &s.maya),
        Err(Ok(Error::AlreadyBooked))
    );
    s.client.close(&id, &s.maya, &CloseOutcome::Retained);
    assert_eq!(
        s.client.try_book(&id, &s.maya),
        Err(Ok(Error::AlreadyClosed))
    );
    assert_eq!(
        s.client.try_close(&id, &s.maya, &CloseOutcome::Lost),
        Err(Ok(Error::AlreadyClosed))
    );
    // Close straight from Responded, without a booking, is allowed.
    let other = log(&s, 2);
    s.client.respond(&other, &s.maya, &ResponseOutcome::Reached);
    s.client.close(&other, &s.maya, &CloseOutcome::NotAFit);
    let st = s.client.stats(&s.firm);
    assert_eq!((st.booked, st.retained, st.not_a_fit), (1, 1, 1));
}

#[test]
fn firm_leads_pages_in_order_and_caps() {
    let s = setup();
    for b in 1..=30u8 {
        log(&s, b);
    }
    let page = s.client.firm_leads(&s.firm, &0, &100);
    assert_eq!(page.len(), MAX_PAGE);
    assert_eq!(page.get(0).unwrap().id, 1);
    let tail = s.client.firm_leads(&s.firm, &25, &25);
    assert_eq!(tail.len(), 5);
    assert_eq!(tail.get(4).unwrap().lead_hash, h(&s.env, 30));
    assert_eq!(s.client.firm_leads(&s.firm, &30, &10).len(), 0);
    assert_eq!(s.client.firm_leads(&s.firm, &u32::MAX, &u32::MAX).len(), 0);
    assert_eq!(s.client.lead_count(), 30);
}

#[test]
fn lead_by_hash_finds_logged_inquiry() {
    let s = setup();
    let id = log(&s, 42);
    assert_eq!(s.client.lead_by_hash(&s.firm, &h(&s.env, 42)).id, id);
    assert_eq!(
        s.client.try_lead_by_hash(&s.firm, &h(&s.env, 43)),
        Err(Ok(Error::LeadNotFound))
    );
}

// ---------------------------------------------------------------- events

#[test]
fn respond_emits_event_with_measured_time() {
    let s = setup();
    let id = log(&s, 1);
    at(&s, START + 75);
    s.client.respond(&id, &s.maya, &ResponseOutcome::Reached);
    let last = s.env.events().all().events().last().unwrap().clone();
    let expected = LeadRespondedEvent {
        firm_id: s.firm,
        lead_id: id,
        staff: s.maya.clone(),
        outcome: ResponseOutcome::Reached,
        response_seconds: 75,
        within_sla: true,
    };
    assert_eq!(last, expected.to_xdr(&s.env, &s.contract));
}

#[test]
fn log_and_overdue_emit_events() {
    let s = setup();
    at(&s, START + 5);
    let id = log(&s, 3);
    let last = s.env.events().all().events().last().unwrap().clone();
    let logged = LeadLoggedEvent {
        firm_id: s.firm,
        lead_id: id,
        lead_hash: h(&s.env, 3),
        source: LeadSource::Call,
        staff: s.phone.clone(),
        received_at: START + 5,
        sla_seconds: SLA,
    };
    assert_eq!(last, logged.to_xdr(&s.env, &s.contract));

    at(&s, START + 5 + SLA + 10);
    s.client.mark_overdue(&id);
    let last = s.env.events().all().events().last().unwrap().clone();
    let overdue = LeadOverdueEvent {
        firm_id: s.firm,
        lead_id: id,
        received_at: START + 5,
        sla_seconds: SLA,
        flagged_at: START + 5 + SLA + 10,
    };
    assert_eq!(last, overdue.to_xdr(&s.env, &s.contract));
}

// ---------------------------------------------------------------- auth

#[test]
fn auth_is_recorded_for_each_role() {
    let s = setup();
    let new_staff = Address::generate(&s.env);
    s.client.add_staff(&s.firm, &new_staff);
    let auths = s.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, s.owner);

    let id = s
        .client
        .log_lead(&s.firm, &s.phone, &h(&s.env, 1), &LeadSource::Call);
    let auths = s.env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, s.phone);
    match &auths[0].1.function {
        AuthorizedFunction::Contract((addr, func, args)) => {
            assert_eq!(addr, &s.contract);
            assert_eq!(func, &Symbol::new(&s.env, "log_lead"));
            let expected: soroban_sdk::Vec<soroban_sdk::Val> =
                (s.firm, s.phone.clone(), h(&s.env, 1), LeadSource::Call).into_val(&s.env);
            assert_eq!(args, &expected);
        }
        _ => panic!("unexpected auth"),
    }

    s.client.respond(&id, &s.maya, &ResponseOutcome::Reached);
    assert_eq!(s.env.auths()[0].0, s.maya);
    s.client.book(&id, &new_staff);
    assert_eq!(s.env.auths()[0].0, new_staff);
    s.client.close(&id, &s.maya, &CloseOutcome::Retained);
    assert_eq!(s.env.auths()[0].0, s.maya);
    s.client.set_sla(&s.firm, &120);
    assert_eq!(s.env.auths()[0].0, s.owner);
}

#[test]
fn register_without_owner_signature_fails() {
    // No mocked auths at all.
    let env = Env::default();
    let contract = env.register(IntakeSla, ());
    let client = IntakeSlaClient::new(&env, &contract);
    let r = client.try_register_firm(
        &Address::generate(&env),
        &String::from_str(&env, "Firm"),
        &SLA,
    );
    assert!(r.is_err());
    assert_eq!(client.firm_count(), 0);
}

#[test]
fn staff_cannot_do_owner_actions() {
    let s = setup();
    let newcomer = Address::generate(&s.env);
    // Only maya signs. The owner's signature is missing.
    let r = s
        .client
        .mock_auths(&[MockAuth {
            address: &s.maya,
            invoke: &MockAuthInvoke {
                contract: &s.contract,
                fn_name: "add_staff",
                args: (s.firm, newcomer.clone()).into_val(&s.env),
                sub_invokes: &[],
            },
        }])
        .try_add_staff(&s.firm, &newcomer);
    assert!(r.is_err());
    assert!(!s.client.is_staff(&s.firm, &newcomer));

    let r = s
        .client
        .mock_auths(&[MockAuth {
            address: &s.maya,
            invoke: &MockAuthInvoke {
                contract: &s.contract,
                fn_name: "set_sla",
                args: (s.firm, 1u64).into_val(&s.env),
                sub_invokes: &[],
            },
        }])
        .try_set_sla(&s.firm, &1);
    assert!(r.is_err());
    assert_eq!(s.client.firm(&s.firm).sla_seconds, SLA);
}

#[test]
fn impostor_cannot_log_or_respond_as_staff() {
    let s = setup();
    let impostor = Address::generate(&s.env);
    // The impostor signs, but names the phone key as the staff member.
    let r = s
        .client
        .mock_auths(&[MockAuth {
            address: &impostor,
            invoke: &MockAuthInvoke {
                contract: &s.contract,
                fn_name: "log_lead",
                args: (s.firm, s.phone.clone(), h(&s.env, 1), LeadSource::Call).into_val(&s.env),
                sub_invokes: &[],
            },
        }])
        .try_log_lead(&s.firm, &s.phone, &h(&s.env, 1), &LeadSource::Call);
    assert!(r.is_err());
    assert_eq!(s.client.lead_count(), 0);

    let id = log(&s, 2);
    let r = s
        .client
        .mock_auths(&[MockAuth {
            address: &impostor,
            invoke: &MockAuthInvoke {
                contract: &s.contract,
                fn_name: "respond",
                args: (id, s.maya.clone(), ResponseOutcome::Reached).into_val(&s.env),
                sub_invokes: &[],
            },
        }])
        .try_respond(&id, &s.maya, &ResponseOutcome::Reached);
    assert!(r.is_err());
    assert_eq!(s.client.lead(&id).status, LeadStatus::Waiting);
}

// ---------------------------------------------------------------- compiled wasm

fn run_wasm_smoke(file: &str) {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../artifacts")
        .join(file);
    let Ok(wasm) = std::fs::read(&path) else {
        std::println!("skipping: {} not built", path.display());
        return;
    };
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START);
    let contract = env.register(wasm.as_slice(), ());
    let client = IntakeSlaClient::new(&env, &contract);

    let owner = Address::generate(&env);
    let firm = client.register_firm(&owner, &String::from_str(&env, "Wasm Firm"), &SLA);
    let a = client.log_lead(&firm, &owner, &h(&env, 1), &LeadSource::Web);
    let b = client.log_lead(&firm, &owner, &h(&env, 2), &LeadSource::Call);
    env.ledger().set_timestamp(START + 45);
    assert_eq!(client.respond(&a, &owner, &ResponseOutcome::Reached), 45);
    env.ledger().set_timestamp(START + SLA + 1);
    client.mark_overdue(&b);
    client.book(&a, &owner);
    client.close(&a, &owner, &CloseOutcome::Retained);
    assert_eq!(
        client.try_respond(&a, &owner, &ResponseOutcome::Reached),
        Err(Ok(Error::AlreadyResponded))
    );
    let sc = client.scorecard(&firm);
    assert_eq!(sc.sla_bps, 5_000);
    assert_eq!(sc.stats.retained, 1);
    assert_eq!(client.firm_leads(&firm, &0, &10).len(), 2);
}

/// Runs the committed soroban-sdk 30 release wasm.
#[test]
fn compiled_wasm_smoke() {
    run_wasm_smoke("intake_sla.wasm");
}

/// Runs the committed soroban-sdk 27 build of the same source.
#[test]
fn compiled_sdk27_wasm_smoke() {
    run_wasm_smoke("intake_sla.sdk27.wasm");
}
