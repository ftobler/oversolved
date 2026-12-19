//! The assembly engine: one live `AssemblyDoc` behind JSON, over the generic
//! `doc-core::Session`.
//!
//! The host keeps no second copy of the document. `doc_json` is a read-only
//! snapshot the TypeScript side parses once per version, and every change goes
//! through `execute` or a transaction method. `open` runs the same part-core
//! load gate the part editor uses, for the assembly kind, before the session is
//! built.

use serde::Serialize;
use serde_json::Value;

use doc_core::document::Diagnostic;
use doc_core::refusal::{Refusal, RefusalCode};
use doc_core::session::{Session, TransactionKind};

use part_core::assembly::AssemblyDoc;
use part_core::load::{self, DocKind};
use part_core::mutations::AssemblyMutation;

type AssemblySession = Session<AssemblyDoc, AssemblyMutation>;

pub struct AssemblyEngine {
    session: AssemblySession,
    seed: u32,
    cap: usize,
}

#[derive(Serialize)]
struct LoadReport<'a> {
    ok: bool,
    stage: &'a str,
    code: &'a str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    field: Option<String>,
    diagnostics: Vec<Diagnostic>,
    logs: Vec<String>,
}

#[derive(Serialize)]
struct AppliedOut<'a> {
    ok: bool,
    created: &'a [String],
    touched: &'a [String],
}

#[derive(Serialize)]
struct FailureOut<'a> {
    ok: bool,
    code: RefusalCode,
    message: &'a str,
}

#[derive(Serialize)]
struct AckOut {
    ok: bool,
}

#[derive(Serialize)]
struct HistoryEntryOut<'a> {
    label: &'a str,
    doc: &'a AssemblyDoc,
}

#[derive(Serialize)]
struct HistoryOut<'a> {
    undo: Vec<HistoryEntryOut<'a>>,
    redo: Vec<HistoryEntryOut<'a>>,
}

impl AssemblyEngine {
    /// Open an assembly from its JSON text with the production history cap.
    pub fn open(doc_json: &str, seed: u32) -> Result<Self, String> {
        Self::open_capped(doc_json, seed, 0)
    }

    /// `cap` is the history depth; `0` means the session's production default
    /// (the app's 50). A drive session passes its own 200.
    pub fn open_capped(doc_json: &str, seed: u32, cap: u32) -> Result<Self, String> {
        let value: Value = serde_json::from_str(doc_json).map_err(|error| {
            report(
                "parse",
                RefusalCode::Refused.as_str(),
                format!("the assembly cannot be read: {error}"),
                None,
                Vec::new(),
                Vec::new(),
            )
        })?;
        let loaded = load::load(value, DocKind::Assembly).map_err(|refusal| {
            let message = refusal.message.clone();
            report(
                "validate",
                RefusalCode::Refused.as_str(),
                message.clone(),
                Some(refusal.field),
                vec![Diagnostic::new("refused", message)],
                refusal.logs,
            )
        })?;
        // The gate leaves a `Value`; the session needs the typed mirror. The
        // refusal names the field the two halves disagree on, so a document the
        // gate let through is never reported as an unreadable "document".
        let load::Loaded { doc, logs, .. } = loaded;
        let doc: AssemblyDoc = load::read_assembly(doc).map_err(|refusal| {
            let message = refusal.message.clone();
            report(
                "validate",
                RefusalCode::Refused.as_str(),
                message.clone(),
                Some(refusal.field),
                vec![Diagnostic::new("refused", message)],
                logs,
            )
        })?;
        let cap = if cap == 0 {
            doc_core::session::DEFAULT_HISTORY_CAP
        } else {
            cap as usize
        };
        Ok(Self {
            session: Session::with_cap(doc, (), seed, cap),
            seed,
            cap,
        })
    }

    pub fn execute(&mut self, mutation_json: &str) -> String {
        let mutation = match parse_mutation(mutation_json) {
            Ok(mutation) => mutation,
            Err(result) => return result,
        };
        match self.session.execute(&mutation) {
            Ok(applied) => applied_json(&applied.created, &applied.touched),
            Err(refusal) => refusal_json(&refusal),
        }
    }

    /// One apply inside the open preview gesture. It records nothing; the
    /// preview's commit banks the whole gesture as one entry, and cancel
    /// rewinds it.
    pub fn preview(&mut self, mutation_json: &str) -> String {
        let mutation = match parse_mutation(mutation_json) {
            Ok(mutation) => mutation,
            Err(result) => return result,
        };
        match self.session.apply_preview(&mutation) {
            Ok(applied) => applied_json(&applied.created, &applied.touched),
            Err(refusal) => refusal_json(&refusal),
        }
    }

    pub fn execute_group(&mut self, mutations_json: &str) -> String {
        let mutations = match part_core::mutations::assembly::parse_mutations(mutations_json) {
            Ok(mutations) => mutations,
            Err(error) => {
                return failure(
                    RefusalCode::UnknownMutation,
                    format!("the mutation group cannot be read: {error}"),
                );
            }
        };
        match self.session.execute_group(&mutations) {
            Ok(applied) => applied_json(&applied.created, &applied.touched),
            Err(refusal) => refusal_json(&refusal),
        }
    }

    pub fn undo(&mut self) -> bool {
        self.session.undo()
    }

    pub fn redo(&mut self) -> bool {
        self.session.redo()
    }

    pub fn can_undo(&self) -> bool {
        self.session.can_undo()
    }

    pub fn can_redo(&self) -> bool {
        self.session.can_redo()
    }

    /// Open a transaction. `edit` is the coalescing editor session: its applies
    /// are swallowed and one aggregate lands on commit; cancel rewinds.
    pub fn begin(&mut self, kind: &str) -> Result<String, String> {
        let id = match kind {
            "preview" => self.session.begin(TransactionKind::Preview),
            "edit" => self.session.begin_with(
                TransactionKind::Edit,
                doc_core::session::BeginOptions {
                    suppressed: true,
                    baseline: None,
                    ..Default::default()
                },
            ),
            other => {
                return Err(failure(
                    RefusalCode::Refused,
                    format!("unknown transaction kind \"{other}\""),
                ));
            }
        };
        id.map_err(|refusal| refusal_json(&refusal))
    }

    pub fn commit(&mut self, id: &str, label: Option<&str>) -> String {
        match self.session.commit(id, label, None) {
            Ok(_) => ack_json(),
            Err(refusal) => refusal_json(&refusal),
        }
    }

    pub fn cancel(&mut self, id: &str) -> String {
        match self.session.cancel(id) {
            Ok(_) => ack_json(),
            Err(refusal) => refusal_json(&refusal),
        }
    }

    pub fn version(&self) -> f64 {
        self.session.version() as f64
    }

    pub fn doc_json(&self) -> String {
        serde_json::to_string(self.session.doc()).expect("an assembly document always serialises")
    }

    pub fn doc_hash(&self) -> String {
        doc_core::hash::doc_hash_of(self.session.doc())
    }

    /// The authored hash: the content hash with `part_style` removed.
    pub fn authored_hash(&self) -> String {
        part_core::hash::assembly_authored_hash(self.session.doc())
    }

    /// The two stacks with their snapshots, so the editor's read mirror can be
    /// republished without holding a second copy of the document.
    pub fn history_json(&self) -> String {
        let history = self.session.history();
        let out = HistoryOut {
            undo: history
                .undo_entries()
                .iter()
                .map(|entry| HistoryEntryOut {
                    label: &entry.label,
                    doc: &entry.doc,
                })
                .collect(),
            redo: history
                .redo_entries()
                .iter()
                .map(|entry| HistoryEntryOut {
                    label: &entry.label,
                    doc: &entry.doc,
                })
                .collect(),
        };
        serde_json::to_string(&out).expect("the history entries serialise")
    }

    pub fn id_cursor(&self) -> f64 {
        self.session.id_index() as f64
    }

    /// Move the id source to a recorded position. The journal replay uses it to
    /// restore the source state a re-baselined journal recorded at its first
    /// entry, which may be past the origin.
    pub fn seek_id(&mut self, index: f64) {
        if index.is_finite() && index >= 0.0 {
            self.session.seek_id(index as u64);
        }
    }

    pub fn reseed(&mut self, seed: u32) {
        self.session.reseed(seed);
    }

    /// Empty both stacks without touching the document. A new session is the
    /// public way to clear history through `doc-core`; the seed and cap are the
    /// engine's own, so the id sequence restarts exactly as a fresh open does.
    /// The editor calls this on a document swap, where the engine is reopened
    /// anyway, and a test resets the module singleton with it.
    pub fn clear_history(&mut self) {
        let index = self.session.id_index();
        let doc = self.session.doc().clone();
        self.session = Session::with_cap(doc, (), self.seed, self.cap);
        // A rebuilt session starts its id source at the seed origin; replaying
        // that sequence over the retained document would mint a feature id it
        // already holds. Move the source to the old cursor. The internal apply
        // leaves the document equal, so it records nothing and moves no version.
        self.session
            .execute(&AssemblyMutation::SeekIds { index })
            .expect("moving the id source is never refused");
    }
}

fn parse_mutation(mutation_json: &str) -> Result<AssemblyMutation, String> {
    part_core::mutations::assembly::parse_mutation(mutation_json).map_err(|error| {
        failure(
            RefusalCode::UnknownMutation,
            format!("the mutation cannot be read: {error}"),
        )
    })
}

fn report(
    stage: &str,
    code: &str,
    message: String,
    field: Option<String>,
    diagnostics: Vec<Diagnostic>,
    logs: Vec<String>,
) -> String {
    serde_json::to_string(&LoadReport {
        ok: false,
        stage,
        code,
        message,
        field,
        diagnostics,
        logs,
    })
    .expect("the load report serialises")
}

fn applied_json(created: &[String], touched: &[String]) -> String {
    serde_json::to_string(&AppliedOut {
        ok: true,
        created,
        touched,
    })
    .expect("an applied result serialises")
}

fn refusal_json(refusal: &Refusal) -> String {
    failure(refusal.code, refusal.message.clone())
}

fn failure(code: RefusalCode, message: String) -> String {
    serde_json::to_string(&FailureOut {
        ok: false,
        code,
        message: &message,
    })
    .expect("a failure result serialises")
}

fn ack_json() -> String {
    serde_json::to_string(&AckOut { ok: true }).expect("an acknowledgement serialises")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const EMPTY: &str = r#"{"version":10,"kind":"assembly","features":[]}"#;

    fn engine() -> AssemblyEngine {
        AssemblyEngine::open(EMPTY, 7).expect("the empty assembly opens")
    }

    fn execute(engine: &mut AssemblyEngine, mutation: Value) -> Value {
        let text = engine.execute(&mutation.to_string());
        serde_json::from_str(&text).expect("the result is JSON")
    }

    fn doc(engine: &AssemblyEngine) -> Value {
        serde_json::from_str(&engine.doc_json()).expect("the document is JSON")
    }

    #[test]
    fn opens_an_empty_assembly_and_hashes_it() {
        let engine = engine();
        assert_eq!(engine.version(), 0.0);
        assert!(!engine.can_undo());
        assert_eq!(
            engine.doc_hash(),
            doc_core::hash::doc_hash_of(&doc(&engine))
        );
        assert_eq!(
            engine.authored_hash(),
            doc_core::hash::doc_hash_of(&doc(&engine))
        );
    }

    #[test]
    fn add_part_then_undo_and_redo_round_trip() {
        let mut engine = engine();
        let result = execute(
            &mut engine,
            json!({ "type": "add_part", "docId": "part-a", "docRev": 1, "handle": "a", "featureId": "fa" }),
        );
        assert_eq!(result["ok"], json!(true));
        assert_eq!(engine.version(), 1.0);
        assert!(engine.can_undo());
        let after = doc(&engine);
        assert_eq!(after["features"][0]["id"], json!("fa"));
        assert_eq!(after["features"][0]["instance"]["handle"], json!("a"));
        assert_eq!(after["features"][0]["instance"]["visible"], json!(true));

        assert!(engine.undo());
        assert_eq!(
            doc(&engine),
            json!({ "version": 10, "kind": "assembly", "features": [] })
        );
        assert!(engine.can_redo());
        assert!(engine.redo());
        assert_eq!(doc(&engine), after);
    }

    #[test]
    fn a_bake_only_diff_records_nothing() {
        let start = r#"{"version":10,"kind":"assembly","features":[
            {"id":"f1","kind":"part_instance","instance":{"handle":"p1","doc_id":"d-p1","doc_rev":1,"transform":{"tx":1.0,"ty":0.0,"tz":0.0,"qx":0.0,"qy":0.0,"qz":0.0,"qw":1.0},"visible":true}},
            {"id":"f2","kind":"part_instance","instance":{"handle":"p2","doc_id":"d-p2","doc_rev":1,"transform":{"tx":2.0,"ty":0.0,"tz":0.0,"qx":0.0,"qy":0.0,"qz":0.0,"qw":1.0},"visible":true}}
        ]}"#;
        let mut engine = AssemblyEngine::open(start, 7).expect("opens");
        let before = engine.doc_hash();
        let result = execute(
            &mut engine,
            json!({
                "type": "set_part_position",
                "handle": "p1",
                "pos": { "tx": 1.0, "ty": 0.0, "tz": 0.0 },
                "transforms": { "p2": {
                    "tx": 9.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0
                } },
                "moved": ["p2"]
            }),
        );
        assert_eq!(result["ok"], json!(true));
        assert_eq!(engine.version(), 0.0);
        assert!(!engine.can_undo());
        assert_eq!(engine.doc_hash(), before);
        let history: Value = serde_json::from_str(&engine.history_json()).unwrap();
        assert_eq!(history["undo"], json!([]));
    }

    #[test]
    fn a_value_noop_records_nothing() {
        let mut engine = engine();
        execute(
            &mut engine,
            json!({ "type": "add_part", "docId": "part-a", "docRev": 1, "handle": "a", "featureId": "fa" }),
        );
        let version = engine.version();
        let result = execute(
            &mut engine,
            json!({ "type": "set_part_visible", "handle": "a", "visible": true }),
        );
        assert_eq!(result["ok"], json!(true));
        assert_eq!(engine.version(), version);
        assert!(!engine.history_json().contains("Toggle visibility"));
    }

    #[test]
    fn an_edit_transaction_folds_and_commits_one_entry() {
        let mut engine = engine();
        let id = engine.begin("edit").expect("the edit opens");
        execute(
            &mut engine,
            json!({ "type": "add_part", "docId": "part-a", "docRev": 1, "handle": "a", "featureId": "fa" }),
        );
        execute(
            &mut engine,
            json!({ "type": "add_part", "docId": "part-b", "docRev": 1, "handle": "b", "featureId": "fb" }),
        );
        // Folded applies publish no step until the close.
        let history: Value = serde_json::from_str(&engine.history_json()).unwrap();
        assert_eq!(history["undo"], json!([]));
        engine.commit(&id, Some("Edit assembly"));
        let history: Value = serde_json::from_str(&engine.history_json()).unwrap();
        assert_eq!(
            history["undo"],
            json!([{ "label": "Edit assembly", "doc": { "version": 10, "kind": "assembly", "features": [] } }])
        );
        assert!(engine.can_undo());
    }

    #[test]
    fn a_value_noop_edit_transaction_commits_nothing() {
        let mut engine = engine();
        let id = engine.begin("edit").expect("the edit opens");
        execute(
            &mut engine,
            json!({ "type": "set_part_visible", "handle": "missing", "visible": false }),
        );
        engine.commit(&id, Some("Toggle visibility"));
        assert!(!engine.can_undo());
        let history: Value = serde_json::from_str(&engine.history_json()).unwrap();
        assert_eq!(history["undo"], json!([]));
    }

    #[test]
    fn cancel_rewinds_the_edit_transaction() {
        let mut engine = engine();
        let id = engine.begin("edit").expect("the edit opens");
        execute(
            &mut engine,
            json!({ "type": "add_part", "docId": "part-a", "docRev": 1, "handle": "a", "featureId": "fa" }),
        );
        engine.cancel(&id);
        assert_eq!(
            doc(&engine),
            json!({ "version": 10, "kind": "assembly", "features": [] })
        );
        assert!(!engine.can_undo());
    }

    #[test]
    fn an_origin_visibility_write_is_refused() {
        let mut engine = engine();
        let text = engine.execute(
            &json!({ "type": "set_builtin_visible", "id": "AssemblyOrigin", "visible": true })
                .to_string(),
        );
        let result: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(result["ok"], json!(false));
        assert_eq!(
            result["message"],
            json!("The assembly origin is always shown")
        );
    }

    #[test]
    fn the_seeded_source_mints_the_requested_ids() {
        let mut engine = AssemblyEngine::open(EMPTY, 7).expect("opens");
        execute(
            &mut engine,
            json!({ "type": "add_part", "docId": "part-a", "docRev": 1 }),
        );
        let after = doc(&engine);
        let handle = after["features"][0]["instance"]["handle"]
            .as_str()
            .unwrap()
            .to_string();
        let feature = after["features"][0]["id"].as_str().unwrap().to_string();
        // Two draws of 8 and 18 bytes; the cursor records both.
        assert_eq!(engine.id_cursor(), 26.0);
        let mut check = doc_core::ids::IdSource::new(7);
        assert_eq!(check.mint(8), handle);
        assert_eq!(check.mint(18), feature);
    }

    #[test]
    fn clear_history_keeps_the_id_stream_past_the_retained_ids() {
        let mut engine = AssemblyEngine::open(EMPTY, 7).expect("opens");
        execute(
            &mut engine,
            json!({ "type": "add_part", "docId": "d-a", "docRev": 1 }),
        );
        let first = doc(&engine)["features"][0]["id"]
            .as_str()
            .unwrap()
            .to_string();
        let cursor = engine.id_cursor();

        engine.clear_history();
        assert_eq!(engine.version(), 0.0);
        assert!(!engine.can_undo());
        assert_eq!(doc(&engine)["features"].as_array().unwrap().len(), 1);

        execute(
            &mut engine,
            json!({ "type": "add_part", "docId": "d-b", "docRev": 1 }),
        );
        let second = doc(&engine)["features"][1]["id"]
            .as_str()
            .unwrap()
            .to_string();
        assert_ne!(second, first, "a rebuilt session replayed the retained id");
        assert!(engine.id_cursor() > cursor);
    }

    #[test]
    fn seek_id_restores_a_recorded_source_position() {
        let mut engine = AssemblyEngine::open(EMPTY, 7).expect("opens");
        execute(
            &mut engine,
            json!({ "type": "add_part", "docId": "d-a", "docRev": 1 }),
        );
        assert_eq!(engine.id_cursor(), 26.0);
        engine.seek_id(0.0);
        assert_eq!(engine.id_cursor(), 0.0);
        execute(
            &mut engine,
            json!({ "type": "add_part", "docId": "d-b", "docRev": 1 }),
        );
        let after = doc(&engine);
        let handle = after["features"][1]["instance"]["handle"]
            .as_str()
            .unwrap()
            .to_string();
        // The seek restarted the sequence; the session's id scope steps over
        // the retained document's own handle, so the cursor advances again.
        let mut check = doc_core::ids::IdSource::new(7);
        let first = check.mint(8);
        assert_ne!(handle, first);
        assert!(engine.id_cursor() > 26.0);
    }

    #[test]
    fn a_document_with_an_unknown_assembly_field_is_refused_by_name() {
        let error = match AssemblyEngine::open(
            r#"{"version":10,"kind":"assembly","features":[{"id":"x","kind":"origin","bogus":1}]}"#,
            0,
        ) {
            Ok(_) => panic!("the feature carries an unknown field"),
            Err(error) => error,
        };
        let report: Value = serde_json::from_str(&error).expect("the report is JSON");
        assert_eq!(report["ok"], json!(false));
        assert!(report["message"].as_str().unwrap().contains("bogus"));
        // The typed read names the offending field, not the whole document.
        assert_eq!(report["field"], json!("features[0].bogus"));
    }

    #[test]
    fn an_untagged_assembly_opens_with_its_kind_stamped() {
        // The stored shape this bug came from: no `oversolved`, `version` or
        // `kind`, one fixed mate whose references were never picked.
        let engine = AssemblyEngine::open(
            r#"{"features":[
                {"id":"f1","kind":"part_instance","instance":{"handle":"hA","doc_id":"d-a","doc_rev":1,"transform":{"tx":0.0,"ty":0.0,"tz":0.0,"qx":0.0,"qy":0.0,"qz":0.0,"qw":1.0}}},
                {"id":"m1","kind":"mate","mate":{"kind":"fixed","ref_a":{"part":"","anchor":""},"ref_b":{"part":"","anchor":""}}}
            ]}"#,
            7,
        )
        .expect("a kind-less assembly opens");
        assert_eq!(doc(&engine)["kind"], json!("assembly"));
        let mate = &doc(&engine)["features"][1]["mate"];
        assert_eq!(mate["ref_a"]["part"], json!(""));
        assert_eq!(mate["ref_b"]["anchor"], json!(""));
    }
}
