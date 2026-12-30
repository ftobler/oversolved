//! Session behaviour tests, kept beside the module so `session.rs` stays under
//! the project's file-size guideline.

use super::*;
use crate::document::{Diagnostic, PlacementGesture, Rung};
use crate::hash::doc_hash_of;
use crate::test_kind::{TestDoc, TestFeature, TestMutation};
use serde::{Deserialize, Serialize};

type TestSession = Session<TestDoc, TestMutation>;

fn session() -> TestSession {
    Session::new(TestDoc::new(), (), 7)
}

fn add(id: &str) -> TestMutation {
    TestMutation::Add {
        id: id.to_string(),
        label: "feature".to_string(),
    }
}

fn doc_with(id: &str) -> TestDoc {
    let mut doc = TestDoc::new();
    doc.features.push(TestFeature {
        id: id.to_string(),
        label: "feature".to_string(),
        note: None,
        value: 0,
    });
    doc
}

#[test]
fn an_idempotent_no_op_records_nothing() {
    let mut session = session();
    let before = doc_hash_of(session.doc());
    session.execute(&TestMutation::Noop).unwrap();
    assert_eq!(session.undo_labels(), Vec::<String>::new());
    assert_eq!(session.version(), 0);
    assert_eq!(doc_hash_of(session.doc()), before);
}

#[test]
fn a_non_idempotent_equal_result_still_records() {
    // The classification is a decision, not a diff: bump by zero changes no
    // content but its kind is effectful, so the entry lands.
    let mut session = session();
    let before = doc_hash_of(session.doc());
    session.execute(&TestMutation::Bump { by: 0 }).unwrap();
    assert_eq!(session.undo_labels(), ["bump counter"]);
    assert_eq!(session.version(), 1);
    assert_eq!(doc_hash_of(session.doc()), before);
}

#[test]
fn a_refusal_leaves_doc_version_and_stacks_untouched() {
    let mut session = Session::new(doc_with("f1"), (), 7);
    let before = doc_hash_of(session.doc());
    let error = session.execute(&add("f1")).unwrap_err();
    assert_eq!(error.code, RefusalCode::Refused);
    assert_eq!(doc_hash_of(session.doc()), before);
    assert_eq!(session.version(), 0);
    assert_eq!(session.undo_labels(), Vec::<String>::new());
    assert_eq!(session.redo_labels(), Vec::<String>::new());
}

#[test]
fn no_op_slice_mirror_of_doc_session_n01() {
    // docSession.test.ts "N01: a same-value setter is a dead step".
    let mut session = Session::new(doc_with("f1"), (), 7);
    session
        .execute(&TestMutation::Set {
            id: "f1".to_string(),
            value: 0,
        })
        .unwrap();
    assert_eq!(session.undo_labels(), Vec::<String>::new());
    assert_eq!(session.version(), 0);
}

#[test]
fn a_group_is_all_or_nothing() {
    let mut session = session();
    let before = doc_hash_of(session.doc());
    let error = session.execute_group(&[add("a"), add("a")]).unwrap_err();
    assert_eq!(error.code, RefusalCode::Refused);
    assert_eq!(doc_hash_of(session.doc()), before);
    assert_eq!(session.undo_labels(), Vec::<String>::new());
    assert_eq!(session.version(), 0);
}

#[test]
fn a_group_is_one_entry() {
    let mut session = session();
    let before = doc_hash_of(session.doc());
    session
        .execute_group(&[
            add("a"),
            TestMutation::Set {
                id: "a".to_string(),
                value: 4,
            },
        ])
        .unwrap();
    assert_eq!(session.undo_labels(), ["add feature"]);
    assert!(session.undo());
    assert_eq!(doc_hash_of(session.doc()), before);
}

#[test]
fn an_empty_group_is_an_ok_with_no_entry() {
    let mut session = session();
    let applied = session.execute_group(&[]).unwrap();
    assert_eq!(applied, Applied::empty());
    assert_eq!(session.undo_labels(), Vec::<String>::new());
}

#[test]
fn a_preview_records_many_applies_as_one_labelled_entry() {
    // docSession.test.ts preview path and undoEngine "a pending placement is
    // cancelled by the in-session undo" share this transaction shape.
    let mut session = session();
    let baseline = doc_hash_of(session.doc());
    let txn = session.begin(TransactionKind::Preview).unwrap();
    session.apply_preview(&add("a")).unwrap();
    session
        .apply_preview(&TestMutation::Set {
            id: "a".to_string(),
            value: 3,
        })
        .unwrap();
    assert_eq!(session.undo_labels(), Vec::<String>::new());
    session.commit(&txn, Some("drag view"), None).unwrap();
    assert_eq!(session.undo_labels(), ["drag view"]);
    assert!(session.transactions().is_empty());
    assert!(session.undo());
    assert_eq!(doc_hash_of(session.doc()), baseline);
}

#[test]
fn a_preview_cancel_restores_the_exact_hash() {
    let mut session = session();
    let baseline = doc_hash_of(session.doc());
    let txn = session.begin(TransactionKind::Preview).unwrap();
    session.apply_preview(&add("a")).unwrap();
    session.cancel(&txn).unwrap();
    assert_eq!(doc_hash_of(session.doc()), baseline);
    assert_eq!(session.undo_labels(), Vec::<String>::new());
    assert!(session.transactions().is_empty());
}

#[test]
fn undo_with_an_open_preview_cancels_it() {
    let mut session = session();
    let baseline = doc_hash_of(session.doc());
    let _txn = session.begin(TransactionKind::Preview).unwrap();
    session.apply_preview(&add("a")).unwrap();
    assert!(session.undo());
    assert_eq!(doc_hash_of(session.doc()), baseline);
    assert!(session.transactions().is_empty());
    assert_eq!(session.undo_labels(), Vec::<String>::new());
}

#[test]
fn a_refused_execute_leaves_an_open_preview_open() {
    let mut session = Session::new(doc_with("f1"), (), 7);
    let baseline = doc_hash_of(session.doc());
    let txn = session.begin(TransactionKind::Preview).unwrap();
    session.apply_preview(&add("a")).unwrap();
    let before = doc_hash_of(session.doc());
    let version = session.version();
    let labels = session.undo_labels();

    assert!(session.execute(&add("a")).is_err());

    assert_eq!(doc_hash_of(session.doc()), before);
    assert_eq!(session.version(), version);
    assert_eq!(session.undo_labels(), labels);
    assert_eq!(session.transactions().len(), 1);
    session.cancel(&txn).unwrap();
    assert_eq!(doc_hash_of(session.doc()), baseline);
}

#[test]
fn an_execute_with_an_open_preview_commits_it_first() {
    let mut session = session();
    let _txn = session.begin(TransactionKind::Preview).unwrap();
    session.apply_preview(&add("a")).unwrap();
    session
        .execute(&TestMutation::Rename {
            id: "a".to_string(),
            label: "outline".to_string(),
        })
        .unwrap();
    assert_eq!(session.undo_labels(), ["rename feature", "rename feature"]);
    assert_eq!(session.doc().features[0].label, "outline");
}

#[test]
fn an_in_session_undo_keeps_the_edit_transaction() {
    // undoEngine.test.ts "an unsuppressed session keeps its transaction and
    // floor across an undo".
    let mut session = session();
    let txn = session.begin(TransactionKind::Edit).unwrap();
    session.execute(&add("a")).unwrap();
    session.execute(&add("b")).unwrap();
    assert!(session.undo());
    assert_eq!(
        session.transactions(),
        vec![TransactionSummary {
            id: txn,
            kind: TransactionKind::Edit,
        }]
    );
    assert_eq!(session.doc().features.len(), 1);
    assert_eq!(session.doc().features[0].id, "a");
}

#[test]
fn a_move_at_the_session_floor_is_a_dead_keystroke() {
    // undoEngine.test.ts "undo stops at the session floor, leaving the
    // pre-session entries alone".
    let mut session = session();
    session.execute(&TestMutation::Bump { by: 1 }).unwrap();
    session.begin(TransactionKind::Edit).unwrap();
    session.execute(&add("a")).unwrap();
    assert!(session.undo());
    let at_floor = doc_hash_of(session.doc());
    let version = session.version();
    let labels = session.undo_labels();
    assert!(!session.undo());
    assert_eq!(doc_hash_of(session.doc()), at_floor);
    assert_eq!(session.version(), version);
    assert_eq!(session.undo_labels(), labels);
    assert_eq!(session.transactions().len(), 1);
}

#[test]
fn cancel_after_an_in_session_undo_rewinds_to_the_baseline() {
    // undoEngine.test.ts "a cancel after an in-session undo rewinds to the
    // baseline and restores the snapshot".
    let mut session = session();
    let baseline = doc_hash_of(session.doc());
    let pre_labels = session.undo_labels();
    let txn = session.begin(TransactionKind::Edit).unwrap();
    session.execute(&add("a")).unwrap();
    assert!(session.undo());
    session.cancel(&txn).unwrap();
    assert_eq!(doc_hash_of(session.doc()), baseline);
    assert_eq!(session.undo_labels(), pre_labels);
    assert_eq!(session.redo_labels(), Vec::<String>::new());
    assert!(session.transactions().is_empty());
}

#[test]
fn a_suppressed_edit_folds_into_one_entry_on_commit() {
    // The edit-card form: field edits fold into one entry on OK.
    let mut session = session();
    let baseline = doc_hash_of(session.doc());
    let txn = session
        .begin_with(
            TransactionKind::Edit,
            BeginOptions {
                suppressed: true,
                baseline: None,
                ..Default::default()
            },
        )
        .unwrap();
    session.execute(&add("a")).unwrap();
    session
        .execute(&TestMutation::Set {
            id: "a".to_string(),
            value: 2,
        })
        .unwrap();
    assert_eq!(session.undo_labels(), Vec::<String>::new());
    session.commit(&txn, Some("edit card"), None).unwrap();
    assert_eq!(session.undo_labels(), ["edit card"]);
    assert!(session.undo());
    assert_eq!(doc_hash_of(session.doc()), baseline);
}

#[test]
fn a_suppressed_edit_cancel_rewinds() {
    let mut session = session();
    let baseline = doc_hash_of(session.doc());
    let txn = session
        .begin_with(
            TransactionKind::Edit,
            BeginOptions {
                suppressed: true,
                baseline: None,
                ..Default::default()
            },
        )
        .unwrap();
    session.execute(&add("a")).unwrap();
    session.cancel(&txn).unwrap();
    assert_eq!(doc_hash_of(session.doc()), baseline);
    assert_eq!(session.undo_labels(), Vec::<String>::new());
}

#[test]
fn transaction_refusals_use_the_session_codes() {
    let mut session = session();
    let _preview = session.begin(TransactionKind::Preview).unwrap();
    assert_eq!(
        session.begin(TransactionKind::Preview).unwrap_err().code,
        RefusalCode::PreviewAlreadyOpen
    );
    // An edit begun over a preview resolves it first, so this succeeds.
    let edit = session.begin(TransactionKind::Edit).unwrap();
    assert_eq!(
        session.begin(TransactionKind::Edit).unwrap_err().code,
        RefusalCode::EditAlreadyOpen
    );
    assert_eq!(
        session.begin(TransactionKind::Preview).unwrap_err().code,
        RefusalCode::PreviewOverSession
    );
    session.cancel(&edit).unwrap();

    assert_eq!(
        session.commit("nope", None, None).unwrap_err().code,
        RefusalCode::UnknownTransaction
    );
    assert_eq!(
        session.cancel("nope").unwrap_err().code,
        RefusalCode::UnknownTransaction
    );
    // A placement opens like any other transaction; a second begin with an
    // untouched gesture joins the open one instead of moving its baseline.
    let placement = session.begin(TransactionKind::Placement).unwrap();
    assert_eq!(
        session.begin(TransactionKind::Placement).unwrap(),
        placement
    );
    session.cancel(&placement).unwrap();
}

#[test]
fn an_adopting_placement_never_joins_and_is_never_joined() {
    // An adopted gesture is a label edit: it does not join an armed (empty)
    // placement, and a plain begin after it does not join it either, since
    // its adopted rows make it a finished gesture to bank.
    let mut session = session();
    let armed = session.begin(TransactionKind::Placement).unwrap();
    let adopting = session
        .begin_with(
            TransactionKind::Placement,
            BeginOptions {
                adopt: vec!["c1".to_string()],
                ..Default::default()
            },
        )
        .unwrap();
    assert_ne!(adopting, armed);
    assert_eq!(session.transactions().len(), 1);
    let plain = session.begin(TransactionKind::Placement).unwrap();
    assert_ne!(plain, adopting);
    assert_eq!(session.transactions().len(), 1);
    // Neither gesture changed the document, so nothing banked.
    assert!(session.undo_labels().is_empty());
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct RewindDoc {
    value: u32,
    note: String,
}

impl Document for RewindDoc {
    const KIND: &'static str = "rewind-test";
    const FORMAT: u32 = 1;
    type Context = ();

    fn rungs() -> &'static [Rung] {
        &[]
    }

    fn validate(&self, _ctx: &Self::Context) -> Vec<Diagnostic> {
        Vec::new()
    }
}

#[derive(Clone, Serialize, Deserialize)]
enum RewindMutation {
    Write { value: u32 },
    Note { note: String },
    Refuse,
}

impl Mutation<RewindDoc> for RewindMutation {
    fn label(&self) -> String {
        match self {
            Self::Write { .. } => "write value".to_string(),
            Self::Note { .. } => "set note".to_string(),
            Self::Refuse => "refuse write".to_string(),
        }
    }

    fn idempotent(&self) -> bool {
        true
    }

    fn apply(
        &self,
        doc: &mut RewindDoc,
        _ctx: &(),
        _ids: &mut IdSource,
    ) -> Result<Applied, Refusal> {
        match self {
            Self::Write { value } => doc.value = *value,
            Self::Note { note } => doc.note = note.clone(),
            Self::Refuse => return Err(Refusal::refused("the test write refuses")),
        }
        Ok(Applied::empty())
    }

    fn placement_swallows(_gesture: &PlacementGesture<Self>, mutations: &[Self]) -> bool {
        !mutations.is_empty()
    }

    fn placement_rewind(
        opening: &mut Option<RewindDoc>,
        live: &RewindDoc,
        doc: &mut RewindDoc,
        _gesture: &PlacementGesture<Self>,
        mutations: &[Self],
    ) {
        if !matches!(mutations, [Self::Write { .. }]) {
            return;
        }
        if opening.is_none() {
            *opening = Some(live.clone());
            return;
        }
        *doc = opening.as_ref().expect("the snapshot was just set").clone();
    }
}

#[test]
fn the_placement_hook_restores_only_from_the_second_value_write_in_a_gesture() {
    let make = || RewindDoc {
        value: 0,
        note: "start".to_string(),
    };
    // Outside any placement the hook is never called: no snapshot is taken and
    // no later write restores one.
    let mut outside = Session::new(make(), (), 7);
    outside
        .execute(&RewindMutation::Note {
            note: "outside".to_string(),
        })
        .unwrap();
    outside
        .execute(&RewindMutation::Write { value: 5 })
        .unwrap();
    outside
        .execute(&RewindMutation::Note {
            note: "kept".to_string(),
        })
        .unwrap();
    outside
        .execute(&RewindMutation::Write { value: 6 })
        .unwrap();
    assert_eq!(outside.doc().value, 6);
    assert_eq!(outside.doc().note, "kept");

    // Inside one gesture the snapshot is taken just before the first value
    // write, and only the second and later value writes restore from it.
    let mut session = Session::new(make(), (), 7);
    session.begin(TransactionKind::Placement).unwrap();
    session
        .execute(&RewindMutation::Note {
            note: "before".to_string(),
        })
        .unwrap();
    session
        .execute(&RewindMutation::Write { value: 10 })
        .unwrap();
    session
        .execute(&RewindMutation::Note {
            note: "middle".to_string(),
        })
        .unwrap();
    session
        .execute(&RewindMutation::Write { value: 20 })
        .unwrap();
    assert_eq!(session.doc().value, 20);
    assert_eq!(session.doc().note, "before");

    // A new gesture takes its own snapshot after the first one banked.
    let first = session.transactions()[0].id.clone();
    session.commit(&first, None, None).unwrap();
    session.begin(TransactionKind::Placement).unwrap();
    session
        .execute(&RewindMutation::Note {
            note: "second".to_string(),
        })
        .unwrap();
    session
        .execute(&RewindMutation::Write { value: 30 })
        .unwrap();
    session
        .execute(&RewindMutation::Note {
            note: "later".to_string(),
        })
        .unwrap();
    session
        .execute(&RewindMutation::Write { value: 40 })
        .unwrap();
    assert_eq!(session.doc().value, 40);
    assert_eq!(session.doc().note, "second");
}

#[test]
fn a_grouped_placement_value_write_restores_the_opening_for_each_write() {
    let make = || RewindDoc {
        value: 0,
        note: "start".to_string(),
    };
    let mut session = Session::new(make(), (), 7);
    session.begin(TransactionKind::Placement).unwrap();
    session
        .execute_group(&[
            RewindMutation::Write { value: 5 },
            RewindMutation::Write { value: 10 },
            RewindMutation::Note {
                note: "after".to_string(),
            },
        ])
        .unwrap();
    assert_eq!(session.doc().value, 10);
    assert_eq!(session.doc().note, "after");

    let mut once = Session::new(make(), (), 7);
    once.begin(TransactionKind::Placement).unwrap();
    once.execute_group(&[
        RewindMutation::Write { value: 10 },
        RewindMutation::Note {
            note: "after".to_string(),
        },
    ])
    .unwrap();
    assert_eq!(session.doc(), once.doc());

    let mut between = Session::new(make(), (), 7);
    between.begin(TransactionKind::Placement).unwrap();
    between
        .execute_group(&[
            RewindMutation::Write { value: 5 },
            RewindMutation::Note {
                note: "middle".to_string(),
            },
            RewindMutation::Write { value: 10 },
        ])
        .unwrap();
    assert_eq!(between.doc().value, 10);
    assert_eq!(between.doc().note, "start");
}

#[test]
fn a_dead_grouped_placement_apply_leaves_the_opening_unset() {
    let mut session = Session::new(
        RewindDoc {
            value: 0,
            note: "start".to_string(),
        },
        (),
        7,
    );
    session.begin(TransactionKind::Placement).unwrap();
    session
        .execute_group(&[
            RewindMutation::Write { value: 10 },
            RewindMutation::Write { value: 0 },
        ])
        .unwrap();
    session
        .execute(&RewindMutation::Note {
            note: "kept".to_string(),
        })
        .unwrap();
    session
        .execute(&RewindMutation::Write { value: 20 })
        .unwrap();
    assert_eq!(session.doc().value, 20);
    assert_eq!(session.doc().note, "kept");
}

#[test]
fn a_refused_grouped_placement_apply_leaves_the_opening_unset() {
    let mut session = Session::new(
        RewindDoc {
            value: 0,
            note: "start".to_string(),
        },
        (),
        7,
    );
    session.begin(TransactionKind::Placement).unwrap();
    let error = session
        .execute_group(&[RewindMutation::Write { value: 10 }, RewindMutation::Refuse])
        .unwrap_err();
    assert_eq!(error.code, RefusalCode::Refused);
    session
        .execute(&RewindMutation::Note {
            note: "kept".to_string(),
        })
        .unwrap();
    session
        .execute(&RewindMutation::Write { value: 20 })
        .unwrap();
    assert_eq!(session.doc().value, 20);
    assert_eq!(session.doc().note, "kept");
}

#[test]
fn begin_edit_resolves_an_open_preview_first() {
    let mut session = session();
    let preview = session.begin(TransactionKind::Preview).unwrap();
    session.apply_preview(&add("a")).unwrap();
    let edit = session.begin(TransactionKind::Edit).unwrap();
    assert_eq!(session.undo_labels(), ["commit preview"]);
    assert!(session.transactions().iter().any(|txn| txn.id == edit));
    assert!(!session.transactions().iter().any(|txn| txn.id == preview));
    session.cancel(&edit).unwrap();
    assert_eq!(session.doc().features.len(), 1);
}

#[test]
fn an_unchanged_suppressed_edit_survives_a_dead_undo() {
    let mut session = session();
    let txn = session
        .begin_with(
            TransactionKind::Edit,
            BeginOptions {
                suppressed: true,
                baseline: None,
                ..Default::default()
            },
        )
        .unwrap();
    assert!(!session.undo());
    assert_eq!(session.transactions().len(), 1);
    session.cancel(&txn).unwrap();
    assert!(session.transactions().is_empty());
}

#[test]
fn undo_commits_a_changed_suppressed_edit_before_moving() {
    let mut session = session();
    let _txn = session
        .begin_with(
            TransactionKind::Edit,
            BeginOptions {
                suppressed: true,
                baseline: None,
                ..Default::default()
            },
        )
        .unwrap();
    session.execute(&add("a")).unwrap();
    assert!(session.undo());
    assert!(session.transactions().is_empty());
    assert_eq!(session.doc().features.len(), 0);
    assert_eq!(session.redo_labels(), ["edit"]);
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct CtxDoc {
    value: u32,
}

impl Document for CtxDoc {
    const KIND: &'static str = "ctx-test";
    const FORMAT: u32 = 1;
    type Context = u32;

    fn rungs() -> &'static [Rung] {
        &[]
    }

    fn validate(&self, _ctx: &Self::Context) -> Vec<Diagnostic> {
        Vec::new()
    }
}

#[derive(Serialize, Deserialize, Clone)]
struct ReadContext;

impl Mutation<CtxDoc> for ReadContext {
    fn label(&self) -> String {
        "read context".to_string()
    }

    fn idempotent(&self) -> bool {
        true
    }

    fn apply(&self, doc: &mut CtxDoc, ctx: &u32, _ids: &mut IdSource) -> Result<Applied, Refusal> {
        doc.value = *ctx;
        Ok(Applied::empty())
    }
}

#[test]
fn a_reducer_sees_the_context_current_at_its_execute() {
    let mut session = Session::<CtxDoc, ReadContext>::new(CtxDoc { value: 0 }, 1, 0);
    session.set_context(7);
    session.execute(&ReadContext).unwrap();
    assert_eq!(session.doc().value, 7);
    session.set_context(9);
    session.execute(&ReadContext).unwrap();
    assert_eq!(session.doc().value, 9);
}

#[test]
fn reseed_restarts_the_id_sequence() {
    let mut session = session();
    session.reseed(42);
    assert_eq!(session.id_index(), 0);
    session.reseed(42);
    assert_eq!(session.id_index(), 0);
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct MintDoc {
    id: String,
}

impl Document for MintDoc {
    const KIND: &'static str = "mint-test";
    const FORMAT: u32 = 1;
    type Context = ();

    fn rungs() -> &'static [Rung] {
        &[]
    }

    fn validate(&self, _ctx: &Self::Context) -> Vec<Diagnostic> {
        Vec::new()
    }
}

#[derive(Serialize, Deserialize, Clone)]
struct Mint;

impl Mutation<MintDoc> for Mint {
    fn label(&self) -> String {
        "mint id".to_string()
    }

    fn idempotent(&self) -> bool {
        false
    }

    fn apply(&self, doc: &mut MintDoc, _ctx: &(), ids: &mut IdSource) -> Result<Applied, Refusal> {
        doc.id = ids.mint(12);
        Ok(Applied::created([doc.id.clone()]))
    }
}

#[test]
fn reseed_reproduces_a_drive_steps_ids() {
    let doc_hash = "a".repeat(64);
    let step = serde_json::json!({
        "mutation": { "type": "add_rect" },
        "continueOnError": true
    });
    let seed = crate::ids::step_seed_for(&doc_hash, &step);
    let mut session = Session::<MintDoc, Mint>::new(MintDoc { id: String::new() }, (), 0);
    session.reseed(seed);
    session.execute(&Mint).unwrap();

    let mut expected = IdSource::new(seed);
    assert_eq!(session.doc().id, expected.mint(12));
    assert_eq!(session.id_index(), expected.index());
}
