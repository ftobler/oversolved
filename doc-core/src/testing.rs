//! The seeded document fuzz harness and the shared test helpers.
//!
//! The harness is generic over any `Document`; the test kind pins it with fifty
//! seeds of two hundred steps. Invariants: undo restores the exact hash, redo
//! re-applies it, a refusal changes nothing, and every snapshot re-validates and
//! round-trips through JSON without a written `null`.

use serde_json::Value;

use crate::document::{Document, Mutation};
use crate::hash::doc_hash_of;
use crate::prng::Prng;
use crate::session::Session;
/// The pinned fuzz seeds. A moved pin is a finding, not a table edit.
pub const FUZZ_SEEDS: [u32; 50] = [
    0x5eed_0000,
    0x5eed_0001,
    0x5eed_0002,
    0x5eed_0003,
    0x5eed_0004,
    0x5eed_0005,
    0x5eed_0006,
    0x5eed_0007,
    0x5eed_0008,
    0x5eed_0009,
    0x5eed_000a,
    0x5eed_000b,
    0x5eed_000c,
    0x5eed_000d,
    0x5eed_000e,
    0x5eed_000f,
    0x5eed_0010,
    0x5eed_0011,
    0x5eed_0012,
    0x5eed_0013,
    0x5eed_0014,
    0x5eed_0015,
    0x5eed_0016,
    0x5eed_0017,
    0x5eed_0018,
    0x5eed_0019,
    0x5eed_001a,
    0x5eed_001b,
    0x5eed_001c,
    0x5eed_001d,
    0x5eed_001e,
    0x5eed_001f,
    0x5eed_0020,
    0x5eed_0021,
    0x5eed_0022,
    0x5eed_0023,
    0x5eed_0024,
    0x5eed_0025,
    0x5eed_0026,
    0x5eed_0027,
    0x5eed_0028,
    0x5eed_0029,
    0x5eed_002a,
    0x5eed_002b,
    0x5eed_002c,
    0x5eed_002d,
    0x5eed_002e,
    0x5eed_002f,
    0x5eed_0030,
    0x5eed_0031,
];

pub const FUZZ_STEPS: usize = 200;

/// A document kind the fuzz can drive: how to start, what context to give the
/// reducers, and how to generate one random mutation from the current state.
pub trait FuzzDocument: Document {
    type FuzzMutation: Mutation<Self> + Clone;

    fn seed_doc() -> Self;

    fn context() -> Self::Context;

    fn random_mutation(doc: &Self, rng: &mut Prng) -> Self::FuzzMutation;
}

/// Find every written `null` in a serialised document. An optional field must
/// be omitted with `skip_serializing_if`, because `JSON.stringify` drops
/// `undefined` and a written `null` would change the document hash.
pub fn assert_no_json_nulls(value: &Value) -> Result<(), String> {
    match value {
        Value::Null => Err("a serialised document contains a null".to_string()),
        Value::Array(items) => {
            for item in items {
                assert_no_json_nulls(item)?;
            }
            Ok(())
        }
        Value::Object(map) => {
            for (key, item) in map {
                assert_no_json_nulls(item).map_err(|error| format!("{key}: {error}"))?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn snapshot_is_valid<D: FuzzDocument>(doc: &D, ctx: &D::Context, seed: u32, step: usize) {
    let json = serde_json::to_value(doc).expect("a document serialises");
    assert_no_json_nulls(&json).expect("no null in a serialised document");
    let restored: D = serde_json::from_value(json).expect("a document round-trips");
    assert!(
        restored == *doc,
        "seed {seed} step {step}: a document round-trips through JSON"
    );
    assert!(
        doc.validate(ctx).is_empty(),
        "seed {seed} step {step}: every snapshot re-validates: {:?}",
        doc.validate(ctx)
    );
}

/// Run one seeded random operation sequence against a document kind.
pub fn run_document_fuzz<D: FuzzDocument>(seed: u32, steps: usize) {
    let mut rng = Prng::new(seed);
    let mut session = Session::<D, D::FuzzMutation>::with_cap(D::seed_doc(), D::context(), seed, 8);

    for step in 0..steps {
        match rng.next_u32() % 100 {
            0..=44 => fuzz_execute(&mut session, &mut rng, seed, step),
            45..=54 => fuzz_group(&mut session, &mut rng, seed, step),
            55..=69 => fuzz_move(&mut session, &mut rng, seed, step),
            70..=84 => fuzz_preview(&mut session, &mut rng, seed, step),
            _ => fuzz_edit(&mut session, &mut rng, seed, step),
        }
        snapshot_is_valid(session.doc(), session.context(), seed, step);
        assert!(
            session.transactions().is_empty(),
            "seed {seed} step {step}: a fuzz branch left a transaction open"
        );
    }
}

fn fuzz_execute<D: FuzzDocument>(
    session: &mut Session<D, D::FuzzMutation>,
    rng: &mut Prng,
    seed: u32,
    step: usize,
) {
    let before_hash = doc_hash_of(session.doc());
    let before_version = session.version();
    let before_labels = session.undo_labels();
    let mutation = D::random_mutation(session.doc(), rng);
    let idempotent = mutation.idempotent();

    match session.execute(&mutation) {
        Err(refusal) => {
            assert!(!refusal.message.is_empty(), "seed {seed} step {step}");
            assert_eq!(
                doc_hash_of(session.doc()),
                before_hash,
                "seed {seed} step {step}"
            );
            assert_eq!(session.version(), before_version, "seed {seed} step {step}");
            assert_eq!(
                session.undo_labels(),
                before_labels,
                "seed {seed} step {step}"
            );
        }
        Ok(applied) => {
            for id in applied.created.iter().chain(&applied.touched) {
                assert!(!id.is_empty(), "seed {seed} step {step}: an empty id");
            }
            let after_hash = doc_hash_of(session.doc());
            if after_hash != before_hash || !idempotent {
                assert!(
                    session.version() > before_version,
                    "seed {seed} step {step}: a recorded apply bumps the version"
                );
                // A recorded apply is exactly the one an undo must restore to
                // the pre-apply hash, and a redo must put back.
                assert!(session.undo(), "seed {seed} step {step}");
                assert_eq!(
                    doc_hash_of(session.doc()),
                    before_hash,
                    "seed {seed} step {step}: undo restores the exact hash"
                );
                assert!(session.redo(), "seed {seed} step {step}");
                assert_eq!(
                    doc_hash_of(session.doc()),
                    after_hash,
                    "seed {seed} step {step}: redo re-applies"
                );
            }
        }
    }
}

fn fuzz_group<D: FuzzDocument>(
    session: &mut Session<D, D::FuzzMutation>,
    rng: &mut Prng,
    seed: u32,
    step: usize,
) {
    let before_hash = doc_hash_of(session.doc());
    let before_version = session.version();
    let before_labels = session.undo_labels();
    let count = 2 + (rng.next_u32() % 2);
    let mutations: Vec<D::FuzzMutation> = (0..count)
        .map(|_| D::random_mutation(session.doc(), rng))
        .collect();
    let all_idempotent = mutations.iter().all(|mutation| mutation.idempotent());
    let applied = match session.execute_group(&mutations) {
        Err(refusal) => {
            assert!(!refusal.message.is_empty(), "seed {seed} step {step}");
            assert_eq!(
                doc_hash_of(session.doc()),
                before_hash,
                "seed {seed} step {step}"
            );
            assert_eq!(session.version(), before_version, "seed {seed} step {step}");
            assert_eq!(
                session.undo_labels(),
                before_labels,
                "seed {seed} step {step}"
            );
            return;
        }
        Ok(applied) => applied,
    };
    for id in applied.created.iter().chain(&applied.touched) {
        assert!(!id.is_empty(), "seed {seed} step {step}: an empty id");
    }
    let after_hash = doc_hash_of(session.doc());
    if after_hash != before_hash || !all_idempotent {
        assert!(session.undo(), "seed {seed} step {step}");
        assert_eq!(
            doc_hash_of(session.doc()),
            before_hash,
            "seed {seed} step {step}: a group's undo is all or nothing"
        );
        assert!(session.redo(), "seed {seed} step {step}");
        assert_eq!(
            doc_hash_of(session.doc()),
            after_hash,
            "seed {seed} step {step}: a group re-applies"
        );
    }
}

fn fuzz_move<D: FuzzDocument>(
    session: &mut Session<D, D::FuzzMutation>,
    _rng: &mut Prng,
    seed: u32,
    step: usize,
) {
    let before_hash = doc_hash_of(session.doc());
    let before_version = session.version();
    let can_undo = session.can_undo();
    let moved = session.undo();
    assert_eq!(moved, can_undo, "seed {seed} step {step}");
    if !moved {
        assert_eq!(session.version(), before_version, "seed {seed} step {step}");
        return;
    }
    assert!(
        session.version() > before_version,
        "seed {seed} step {step}"
    );
    assert!(session.can_redo(), "seed {seed} step {step}");
    assert!(session.redo(), "seed {seed} step {step}");
    assert_eq!(
        doc_hash_of(session.doc()),
        before_hash,
        "seed {seed} step {step}: redo re-applies the same document"
    );
}

fn fuzz_preview<D: FuzzDocument>(
    session: &mut Session<D, D::FuzzMutation>,
    rng: &mut Prng,
    seed: u32,
    step: usize,
) {
    let baseline_hash = doc_hash_of(session.doc());
    let baseline_version = session.version();
    let id = session
        .begin(crate::session::TransactionKind::Preview)
        .expect("a preview opens on a session with no other transaction");

    for _ in 0..(rng.next_u32() % 4) {
        let mutation = D::random_mutation(session.doc(), rng);
        let _ = session.apply_preview(&mutation);
    }
    let changed = doc_hash_of(session.doc()) != baseline_hash;

    if rng.next_u32() % 2 == 0 {
        session
            .commit(&id, Some("preview gesture"), None)
            .expect("the open preview commits");
        if changed {
            assert!(
                session.undo_labels().last().map(String::as_str) == Some("preview gesture"),
                "seed {seed} step {step}: a changed preview lands one entry"
            );
            assert!(
                session.version() > baseline_version,
                "seed {seed} step {step}"
            );
        }
    } else {
        session.cancel(&id).expect("the open preview cancels");
        assert_eq!(
            doc_hash_of(session.doc()),
            baseline_hash,
            "seed {seed} step {step}: cancel restores the exact hash"
        );
    }
}

fn fuzz_edit<D: FuzzDocument>(
    session: &mut Session<D, D::FuzzMutation>,
    rng: &mut Prng,
    seed: u32,
    step: usize,
) {
    let baseline_hash = doc_hash_of(session.doc());
    let baseline_labels = session.undo_labels();
    let id = session
        .begin(crate::session::TransactionKind::Edit)
        .expect("an edit session opens on a session with no other transaction");
    for _ in 0..2 {
        let mutation = D::random_mutation(session.doc(), rng);
        let _ = session.execute(&mutation);
    }
    if session.can_undo() && rng.next_u32() % 2 == 0 {
        assert!(session.undo(), "seed {seed} step {step}");
        assert_eq!(
            session.transactions().len(),
            1,
            "seed {seed} step {step}: an in-session undo keeps the transaction"
        );
    }
    if rng.next_u32() % 2 == 0 {
        session
            .commit(&id, None, None)
            .expect("the edit session commits");
    } else {
        session.cancel(&id).expect("the edit session cancels");
        assert_eq!(
            doc_hash_of(session.doc()),
            baseline_hash,
            "seed {seed} step {step}: cancel rewinds even after an in-session undo"
        );
        assert_eq!(
            session.undo_labels(),
            baseline_labels,
            "seed {seed} step {step}: cancel restores the pre-session stacks"
        );
    }
}

#[cfg(test)]
mod test_doc {
    use super::*;
    use crate::test_kind::{TestDoc, TestFeature, TestMutation};

    impl FuzzDocument for TestDoc {
        type FuzzMutation = TestMutation;

        fn seed_doc() -> Self {
            TestDoc::new()
        }

        fn context() -> Self::Context {}

        fn random_mutation(doc: &Self, rng: &mut Prng) -> Self::FuzzMutation {
            match rng.next_u32() % 6 {
                0 => TestMutation::Add {
                    id: fresh_id(doc, rng),
                    label: format!("feature {}", rng.next_u32() % 10),
                },
                1 => TestMutation::Set {
                    id: existing_id(doc, rng),
                    value: rng.next_u32() % 10,
                },
                2 => TestMutation::Delete {
                    id: existing_id(doc, rng),
                },
                3 => TestMutation::Rename {
                    id: existing_id(doc, rng),
                    label: format!("renamed {}", rng.next_u32() % 10),
                },
                4 => TestMutation::Bump {
                    by: rng.next_u32() % 3,
                },
                _ => TestMutation::Noop,
            }
        }
    }

    fn fresh_id(doc: &TestDoc, rng: &mut Prng) -> String {
        loop {
            let candidate = format!("f{:08x}", rng.next_u32());
            if !doc.features.iter().any(|feature| feature.id == candidate) {
                return candidate;
            }
        }
    }

    fn existing_id(doc: &TestDoc, rng: &mut Prng) -> String {
        if doc.features.is_empty() {
            return "missing".to_string();
        }
        let index = (rng.next_u32() as usize) % doc.features.len();
        doc.features[index].id.clone()
    }

    #[test]
    fn fuzz_test_doc_pinned_seeds() {
        for seed in FUZZ_SEEDS {
            run_document_fuzz::<TestDoc>(seed, FUZZ_STEPS);
        }
    }

    #[test]
    fn test_doc_seed_has_no_written_nulls() {
        let doc = TestDoc {
            oversolved: TestDoc::FORMAT,
            features: vec![TestFeature {
                id: "f1".to_string(),
                label: "outline".to_string(),
                note: None,
                value: 2,
            }],
            counter: 0,
        };
        let json = serde_json::to_value(&doc).unwrap();
        assert_no_json_nulls(&json).unwrap();
        assert!(!json.to_string().contains("null"));
    }
}
