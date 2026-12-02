//! The drawing engine boundary: one live `DrawingDoc` session behind JSON.
//!
//! The host keeps no second copy of the document. `doc_json` is a read-only
//! snapshot the TypeScript side parses once per version, and every change goes
//! through `execute` or the transaction methods here. The wasm exports in
//! `wasm.rs` are a thin delegate over this module so native `cargo test`
//! exercises the same parse, refusal and version behaviour.

use serde::Serialize;
use serde_json::Value;

use doc_core::document::Diagnostic;
use doc_core::load;
use doc_core::refusal::{Refusal, RefusalCode};
use doc_core::session::{BeginOptions, Session, TransactionKind};

use drawing_core::context::DrawingContext;
use drawing_core::doc::features::Standard;
use drawing_core::doc::DrawingDoc;
use drawing_core::mutations::DrawingMutation;

type DrawingSession = Session<DrawingDoc, DrawingMutation>;

pub struct DrawingEngine {
    session: DrawingSession,
}

/// The thrown open report. A caller can show `message` and inspect `diagnostics`
/// without parsing prose.
#[derive(Serialize)]
struct LoadReport<'a> {
    ok: bool,
    stage: &'a str,
    code: &'a str,
    message: String,
    diagnostics: &'a [Diagnostic],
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
struct HistoryOut {
    undo: Vec<String>,
    redo: Vec<String>,
}

impl DrawingEngine {
    /// Open a drawing from its JSON text. A parse, ladder or validation problem
    /// is an error carrying the `LoadReport` JSON the host shows.
    pub fn open(doc_json: &str, seed: u32) -> Result<Self, String> {
        let value: Value = serde_json::from_str(doc_json).map_err(|error| {
            load_report(
                "parse",
                "refused",
                format!("the drawing cannot be read: {error}"),
                &[],
            )
        })?;
        let context = DrawingContext::standard();
        let loaded = load::<DrawingDoc>(value, &context).map_err(|refusal| {
            load_report("ladder", refusal.code.as_str(), refusal.message, &[])
        })?;
        if !loaded.diagnostics.is_empty() {
            let message = loaded
                .diagnostics
                .iter()
                .map(|diagnostic| diagnostic.message.clone())
                .collect::<Vec<_>>()
                .join("; ");
            return Err(load_report(
                "validate",
                RefusalCode::Refused.as_str(),
                format!("the drawing cannot be opened: {message}"),
                &loaded.diagnostics,
            ));
        }
        Ok(Self {
            session: Session::new(loaded.doc, context, seed),
        })
    }

    pub fn new_default(standard: &str, seed: u32) -> Result<Self, String> {
        let standard = match standard {
            "iso" => Standard::Iso,
            "ansi" => Standard::Ansi,
            other => {
                return Err(load_report(
                    "parse",
                    RefusalCode::Refused.as_str(),
                    format!("unknown standard \"{other}\""),
                    &[],
                ));
            }
        };
        Ok(Self {
            session: Session::new(
                DrawingDoc::new_default(standard),
                DrawingContext::standard(),
                seed,
            ),
        })
    }

    pub fn execute(&mut self, mutation_json: &str) -> String {
        let mutation = match parse_mutation(mutation_json) {
            Ok(mutation) => mutation,
            Err(result) => return result,
        };
        // An ordinary execute is the escape hatch: `Session::execute` commits
        // an open preview first, exactly as `DocSession` does. A gesture uses
        // `preview` instead.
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
        let mutations: Vec<DrawingMutation> = match serde_json::from_str(mutations_json) {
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

    /// Open a transaction and return its id. An unknown kind is a refusal
    /// report rather than a panic.
    pub fn begin(&mut self, kind: &str) -> Result<String, String> {
        let id = match kind {
            "preview" => self.session.begin(TransactionKind::Preview),
            // An edit card folds its field edits into one aggregate entry on
            // commit; Cancel rewinds to the baseline.
            "edit" => self.session.begin_with(
                TransactionKind::Edit,
                BeginOptions {
                    suppressed: true,
                    baseline: None,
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
        match self.session.commit(id, label) {
            Ok(()) => ack_json(),
            Err(refusal) => refusal_json(&refusal),
        }
    }

    pub fn cancel(&mut self, id: &str) -> String {
        match self.session.cancel(id) {
            Ok(()) => ack_json(),
            Err(refusal) => refusal_json(&refusal),
        }
    }

    pub fn version(&self) -> f64 {
        self.session.version() as f64
    }

    pub fn doc_json(&self) -> String {
        serde_json::to_string(self.session.doc()).expect("a drawing document always serialises")
    }

    pub fn doc_hash(&self) -> String {
        doc_core::hash::doc_hash_of(self.session.doc())
    }

    pub fn history_json(&self) -> String {
        serde_json::to_string(&HistoryOut {
            undo: self.session.undo_labels(),
            redo: self.session.redo_labels(),
        })
        .expect("the history labels serialise")
    }

    pub fn id_cursor(&self) -> f64 {
        self.session.id_index() as f64
    }

    pub fn reseed(&mut self, seed: u32) {
        self.session.reseed(seed);
    }

    pub fn doc(&self) -> &DrawingDoc {
        self.session.doc()
    }
}

/// The four-byte little-endian seed the JS side sends as a `Uint8Array`. A
/// shorter array pads with zero bytes; an empty one seeds at zero.
pub fn seed_from_bytes(bytes: &[u8]) -> u32 {
    let mut seed = 0u32;
    for (index, byte) in bytes.iter().take(4).enumerate() {
        seed |= u32::from(*byte) << (8 * index);
    }
    seed
}

/// Parse one mutation, or return the failure JSON the caller sends back.
fn parse_mutation(mutation_json: &str) -> Result<DrawingMutation, String> {
    serde_json::from_str(mutation_json).map_err(|error| {
        failure(
            RefusalCode::UnknownMutation,
            format!("the mutation cannot be read: {error}"),
        )
    })
}

fn load_report(stage: &str, code: &str, message: String, diagnostics: &[Diagnostic]) -> String {
    serde_json::to_string(&LoadReport {
        ok: false,
        stage,
        code,
        message,
        diagnostics,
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

    fn engine() -> DrawingEngine {
        DrawingEngine::new_default("iso", 7).expect("the default drawing opens")
    }

    fn execute(engine: &mut DrawingEngine, mutation: Value) -> Value {
        let text = engine.execute(&mutation.to_string());
        serde_json::from_str(&text).expect("the result is JSON")
    }

    fn preview(engine: &mut DrawingEngine, mutation: Value) -> Value {
        let text = engine.preview(&mutation.to_string());
        serde_json::from_str(&text).expect("the result is JSON")
    }

    fn add_base_view() -> Value {
        serde_json::json!({
            "type": "add_base_view", "id": "v1", "sheet": "@s1",
            "source": {"doc_id": "part-demo", "kind": "part"},
            "orientation": {"named": "front"}, "at": [100, 100]
        })
    }

    #[test]
    fn opens_the_default_drawing_and_reports_its_hash() {
        let engine = engine();
        assert_eq!(engine.version(), 0.0);
        assert_eq!(engine.doc_hash().len(), 64);
        assert!(engine.doc_json().contains("\"kind\":\"drawing\""));
    }

    #[test]
    fn executes_and_undoes_through_the_boundary() {
        let mut engine = engine();
        let result = execute(&mut engine, add_base_view());
        assert_eq!(result["ok"], true);
        assert_eq!(result["created"], serde_json::json!(["v1"]));
        assert_eq!(engine.version(), 1.0);
        assert!(engine.undo());
        assert_eq!(engine.doc().features.len(), 1);
        assert!(engine.redo());
        assert_eq!(engine.doc().features.len(), 2);
    }

    #[test]
    fn a_refused_step_does_not_move_the_version_or_hash() {
        let mut engine = engine();
        let before = engine.doc_hash();
        let version = engine.version();
        let result = execute(
            &mut engine,
            serde_json::json!({"type": "set_sheet_field", "target": "@v1", "field": "size", "value": "A4"}),
        );
        assert_eq!(result["ok"], false);
        assert_eq!(result["code"], "refused");
        assert_eq!(engine.version(), version);
        assert_eq!(engine.doc_hash(), before);
    }

    #[test]
    fn an_unreadable_mutation_is_an_unknown_mutation() {
        let mut engine = engine();
        let text = engine.execute("{\"type\":\"bogus\"}");
        let result: Value = serde_json::from_str(&text).expect("the result is JSON");
        assert_eq!(result["ok"], false);
        assert_eq!(result["code"], "unknown-mutation");
    }

    #[test]
    fn opens_a_saved_document_and_reports_the_same_hash() {
        let engine = engine();
        let json = engine.doc_json();
        let reopened = DrawingEngine::open(&json, 7).expect("the drawing reopens");
        assert_eq!(reopened.doc_hash(), engine.doc_hash());
        assert_eq!(reopened.doc_json(), json, "open and save keep the bytes");
        assert_eq!(
            engine.doc_hash(),
            crate::hash_json(&json).expect("the snapshot hashes"),
            "the engine hash is the generic document hash"
        );
    }

    #[test]
    fn an_unknown_field_is_refused_by_name() {
        let doc = DrawingDoc::new_default(Standard::Iso);
        let mut value: Value = serde_json::to_value(&doc).expect("the document serialises");
        value["bogus"] = serde_json::json!(1);
        let error = DrawingEngine::open(&value.to_string(), 7)
            .err()
            .expect("the field refuses");
        assert!(error.contains("bogus"), "{error}");
    }

    #[test]
    fn a_future_format_is_refused_by_number() {
        let doc = DrawingDoc::new_default(Standard::Iso);
        let mut value: Value = serde_json::to_value(&doc).expect("the document serialises");
        value["oversolved"] = serde_json::json!(2);
        let error = DrawingEngine::open(&value.to_string(), 7)
            .err()
            .expect("the format refuses");
        assert!(error.contains("newer"), "{error}");
    }

    #[test]
    fn an_invalid_document_names_each_problem() {
        let mut doc = DrawingDoc::new_default(Standard::Iso);
        doc.features.clear();
        doc.features
            .push(drawing_core::doc::features::DrawingFeature::BaseView {
                id: "v1".to_string(),
                label: None,
                visible: None,
                base_view: drawing_core::doc::features::BaseViewDef {
                    sheet: drawing_core::doc::refs::Ref::new("missing"),
                    source: drawing_core::doc::features::SourceRef {
                        doc_id: "part-demo".to_string(),
                        kind: drawing_core::doc::features::SourceKind::Part,
                    },
                    orientation: drawing_core::doc::features::ViewOrientation::Named {
                        named: drawing_core::doc::features::NamedView::Front,
                    },
                    scale: None,
                    at: [0.0, 0.0],
                    hidden_lines: None,
                    tangent_edges: None,
                    algo: None,
                    bodies: None,
                },
            });
        let json = serde_json::to_string(&doc).expect("the document serialises");
        let error = DrawingEngine::open(&json, 7)
            .err()
            .expect("the validator refuses");
        assert!(error.contains("validate"), "{error}");
        assert!(error.contains("references a sheet"), "{error}");
    }

    #[test]
    fn a_preview_commit_lands_one_entry() {
        let mut engine = engine();
        let id = engine.begin("preview").expect("the preview opens");
        let result = preview(&mut engine, add_base_view());
        assert_eq!(result["ok"], true);
        let text = engine.commit(&id, Some("place view"));
        let ack: Value = serde_json::from_str(&text).expect("the ack is JSON");
        assert_eq!(ack["ok"], true);
        let history: Value =
            serde_json::from_str(&engine.history_json()).expect("the history is JSON");
        assert_eq!(history["undo"], serde_json::json!(["place view"]));
    }

    #[test]
    fn a_cancelled_edit_rewinds() {
        let mut engine = engine();
        let before = engine.doc_hash();
        let id = engine.begin("edit").expect("the edit session opens");
        let result = execute(&mut engine, add_base_view());
        assert_eq!(result["ok"], true);
        let text = engine.cancel(&id);
        let ack: Value = serde_json::from_str(&text).expect("the ack is JSON");
        assert_eq!(ack["ok"], true);
        assert_eq!(engine.doc_hash(), before);
    }

    #[test]
    fn execute_escapes_an_open_preview() {
        let mut engine = engine();
        let id = engine.begin("preview").expect("the preview opens");
        let result = execute(&mut engine, add_base_view());
        assert_eq!(result["ok"], true);
        let history: Value =
            serde_json::from_str(&engine.history_json()).expect("the history is JSON");
        assert_eq!(
            history["undo"],
            serde_json::json!(["add base view"]),
            "the execute committed the preview and recorded its own entry"
        );
        let cancel: Value =
            serde_json::from_str(&engine.cancel(&id)).expect("the cancel result is JSON");
        assert_eq!(
            cancel["ok"], false,
            "the preview was committed, not left open"
        );
    }

    #[test]
    fn execute_group_escapes_an_open_preview() {
        let mut engine = engine();
        let id = engine.begin("preview").expect("the preview opens");
        let text = engine.execute_group(&serde_json::json!([add_base_view()]).to_string());
        let result: Value = serde_json::from_str(&text).expect("the result is JSON");
        assert_eq!(result["ok"], true);
        let history: Value =
            serde_json::from_str(&engine.history_json()).expect("the history is JSON");
        assert_eq!(history["undo"], serde_json::json!(["add base view"]));
        let cancel: Value =
            serde_json::from_str(&engine.cancel(&id)).expect("the cancel result is JSON");
        assert_eq!(cancel["ok"], false);
    }

    #[test]
    fn reseed_and_id_cursor_drive_the_journal() {
        let mut engine = engine();
        engine.reseed(11);
        assert_eq!(engine.id_cursor(), 0.0);
        let result = execute(
            &mut engine,
            serde_json::json!({"type": "add_sheet", "size": "A4", "orientation": "portrait", "scale": [1, 1]}),
        );
        assert_eq!(result["ok"], true);
        assert_eq!(engine.id_cursor(), 12.0);
    }

    #[test]
    fn a_group_is_all_or_nothing() {
        let mut engine = engine();
        let before = engine.doc_hash();
        let text = engine.execute_group(
            &serde_json::json!([
                add_base_view(),
                {"type": "add_base_view", "id": "v2", "sheet": "@missing",
                 "source": {"doc_id": "p", "kind": "part"},
                 "orientation": {"named": "front"}, "at": [0, 0]}
            ])
            .to_string(),
        );
        let result: Value = serde_json::from_str(&text).expect("the result is JSON");
        assert_eq!(result["ok"], false);
        assert_eq!(engine.doc_hash(), before);
    }

    #[test]
    fn the_seed_is_the_first_four_little_endian_bytes() {
        assert_eq!(seed_from_bytes(&[]), 0);
        assert_eq!(seed_from_bytes(&[0x01]), 1);
        assert_eq!(
            seed_from_bytes(&[0x01, 0x02, 0x03, 0x04, 0x05]),
            0x0403_0201
        );
    }
}
