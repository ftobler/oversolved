//! The part engine boundary: the phase-2 load gate behind a small handle.
//!
//! There is no session here yet, so the engine owns only what it loaded: the
//! migrated document, its hash, what the ladder healed and the warnings it
//! printed. The host parses `doc_json` once and keeps editing through its own
//! document object until the part session lands; every open still runs the one
//! Rust gate.

use serde::Serialize;
use serde_json::Value;

use doc_core::document::Diagnostic;
use part_core::{load, DocKind};

/// The thrown open report. A caller can show `message` (and `field`, when the
/// gate named one) without parsing prose.
#[derive(Serialize)]
pub struct LoadReport {
    pub ok: bool,
    pub stage: &'static str,
    pub code: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    pub diagnostics: Vec<Diagnostic>,
    /// The migration warnings the rungs printed before the refusal.
    pub logs: Vec<String>,
}

fn report(
    stage: &'static str,
    message: String,
    field: Option<String>,
    diagnostics: Vec<Diagnostic>,
    logs: Vec<String>,
) -> String {
    let report = LoadReport {
        ok: false,
        stage,
        code: "refused",
        message: message.clone(),
        field,
        diagnostics,
        logs,
    };
    serde_json::to_string(&report).expect("a load report always serialises")
}

/// One opened part or assembly document, owned by Rust.
#[derive(Debug)]
pub struct PartEngine {
    doc: Value,
    kind: DocKind,
    migrations: Vec<String>,
    logs: Vec<String>,
}

impl PartEngine {
    /// Open a document from JSON text. A parse or validation problem is an error
    /// carrying the `LoadReport` JSON the host shows.
    pub fn open(doc_json: &str, kind: &str) -> Result<Self, String> {
        let doc_kind = match kind {
            "part" => DocKind::Part,
            "assembly" => DocKind::Assembly,
            other => {
                return Err(report(
                    "parse",
                    format!("unknown document kind {other:?}"),
                    None,
                    Vec::new(),
                    Vec::new(),
                ))
            }
        };
        let value: Value = serde_json::from_str(doc_json).map_err(|error| {
            report(
                "parse",
                format!("the document cannot be read: {error}"),
                None,
                Vec::new(),
                Vec::new(),
            )
        })?;
        let loaded = load(value, doc_kind).map_err(|refusal| {
            let message = refusal.message.clone();
            report(
                "validate",
                message.clone(),
                Some(refusal.field),
                vec![Diagnostic::new("refused", message)],
                refusal.logs,
            )
        })?;
        Ok(Self {
            doc: loaded.doc,
            kind: doc_kind,
            migrations: loaded.migrations,
            logs: loaded.logs,
        })
    }

    pub fn doc_json(&self) -> String {
        serde_json::to_string(&self.doc).expect("a loaded document always serialises")
    }

    pub fn doc_hash(&self) -> String {
        doc_core::hash::doc_hash(&self.doc)
    }

    /// The ids of the rungs that changed something, in run order.
    pub fn migrations_json(&self) -> String {
        serde_json::to_string(&self.migrations).expect("a string list always serialises")
    }
    /// The migration warnings the TypeScript loader used to print.
    pub fn logs_json(&self) -> String {
        serde_json::to_string(&self.logs).expect("a string list always serialises")
    }

    pub fn kind(&self) -> String {
        self.kind.as_str().to_string()
    }

    /// Run the ladder alone from a caller-supplied version, for the TypeScript
    /// `migrate(doc, fromVersion)` seam. No validation and no every-load cleanup.
    pub fn migrate(doc_json: &str, from_version: f64) -> Result<Self, String> {
        let value: Value = serde_json::from_str(doc_json).map_err(|error| {
            report(
                "parse",
                format!("the document cannot be read: {error}"),
                None,
                Vec::new(),
                Vec::new(),
            )
        })?;
        let (doc, migrations, logs) = part_core::load::migrate_only(value, from_version);
        Ok(Self {
            doc,
            kind: DocKind::Part,
            migrations,
            logs,
        })
    }

    /// Apply one typed mutation and return the `{ doc, result }` envelope: the
    /// changed document and the reducer's report. Every new id is drawn from
    /// `mint`, which the browser binds to its own `randomId`. A refused step is
    /// the `{ok:false, code, message}` error the host turns back into a
    /// `MutationRefusal`; a malformed document or payload is an error.
    pub fn apply(
        doc_json: &str,
        mutation_json: &str,
        context_json: &str,
        mint: &mut part_core::mutations::IdMint,
    ) -> Result<String, String> {
        part_core::mutations::apply_envelope_json(doc_json, mutation_json, context_json, mint)
    }

    /// The Rust `idempotent()` answer for one mutation, used by the TypeScript
    /// no-op guard while its family table shrinks. `unported` means this build
    /// has no Rust variant for the payload, so the host keeps its own row.
    pub fn mutation_idempotent(mutation_json: &str) -> String {
        match part_core::mutations::parse_mutation(mutation_json) {
            Ok(mutation) => {
                if mutation.idempotent() {
                    "true".to_string()
                } else {
                    "false".to_string()
                }
            }
            Err(_) => "unported".to_string(),
        }
    }

    /// The constraint kind words refusals name rows with, as a JSON object.
    /// A test pins them to the TypeScript constraint registry.
    pub fn constraint_kind_words() -> String {
        part_core::mutations::constraint_kind_words_json()
    }

    /// The constraint registry facts `add_constraint` judges a pick by, as a
    /// JSON object. A test pins them to the TypeScript constraint registry.
    pub fn constraint_registry() -> String {
        part_core::mutations::constraint_registry_json()
    }

    /// The closed pick-field key set, as a JSON array. The drive's value rule
    /// reads the TypeScript copy; a test pins the two to each other.
    pub fn pick_field_names() -> String {
        serde_json::to_string(&part_core::mutations::PICK_FIELD_NAMES)
            .expect("a list of strings always serialises")
    }
}

// Phase 1's schema parity helpers stay free functions: the part editor never
// needed an engine object for them.
pub fn round_trip(json: &str) -> Result<String, String> {
    part_core::round_trip_json(json)
}

pub fn doc_hash(json: &str) -> Result<String, String> {
    part_core::doc_hash_json(json)
}

pub fn authored_hash(json: &str) -> Result<String, String> {
    part_core::authored_hash_json(json)
}

pub fn assembly_round_trip(json: &str) -> Result<String, String> {
    part_core::assembly_round_trip_json(json)
}

pub fn assembly_doc_hash(json: &str) -> Result<String, String> {
    part_core::assembly_doc_hash_json(json)
}

pub fn assembly_authored_hash(json: &str) -> Result<String, String> {
    part_core::assembly_authored_hash_json(json)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Apply with a mint that must never be called, and return the document
    /// half of the envelope.
    fn apply_doc(doc: &str, mutation: &str) -> Result<Value, String> {
        let text = PartEngine::apply(doc, mutation, "{}", &mut |_| {
            panic!("a reducer that mints nothing drew an id")
        })?;
        let envelope: Value = serde_json::from_str(&text).expect("valid JSON");
        Ok(envelope["doc"].clone())
    }

    #[test]
    fn a_minting_reducer_draws_from_the_host_mint_and_reports_the_id() {
        // The browser binds the mint to `randomId`; the drive's seeded source and
        // the session's id scope only hold if every draw goes through it. The
        // first draw collides with an existing entity and must be redrawn.
        let mut draws = vec!["second".to_string(), "taken".to_string()];
        let mut seen = Vec::new();
        let text = PartEngine::apply(
            r#"{"version":10,"kind":"part","features":[{"id":"s1","kind":"sketch","entities":[{"id":"taken","kind":"point"}],"initial":{"taken":[0,0]}}]}"#,
            r#"{"type":"add_entity","featureId":"s1","kind":"line","params":[0,0,1.23456789,0]}"#,
            "{}",
            &mut |bytes| {
                seen.push(bytes);
                draws.pop().expect("only two draws")
            },
        )
        .expect("the add applies");
        let envelope: Value = serde_json::from_str(&text).expect("valid JSON");
        assert_eq!(seen, vec![12, 12]);
        assert_eq!(envelope["result"], json!("second"));
        let sketch = &envelope["doc"]["features"][0];
        assert_eq!(
            sketch["entities"][1],
            json!({ "id": "second", "kind": "line" })
        );
        assert_eq!(
            sketch["initial"]["second"],
            json!([0.0, 0.0, 1.234568, 0.0])
        );
    }

    #[test]
    fn a_reducer_without_a_report_answers_null() {
        let text = PartEngine::apply(
            r#"{"version":10,"kind":"part","features":[]}"#,
            r#"{"type":"set_length_unit","unit":"inch"}"#,
            "{}",
            &mut |_| panic!("no draw"),
        )
        .expect("applies");
        let envelope: Value = serde_json::from_str(&text).expect("valid JSON");
        assert_eq!(envelope["result"], Value::Null);
        assert_eq!(envelope["doc"]["length_unit"], json!("inch"));
    }

    #[test]
    fn opens_a_current_part_and_reports_its_hash() {
        let engine = PartEngine::open(r#"{"version":10,"kind":"part","features":[]}"#, "part")
            .expect("the document opens");
        assert_eq!(engine.kind(), "part");
        assert_eq!(engine.migrations_json(), "[]");
        let value: Value = serde_json::from_str(&engine.doc_json()).expect("valid JSON");
        assert_eq!(engine.doc_hash(), doc_core::hash::doc_hash(&value));
    }

    #[test]
    fn heals_a_legacy_document_and_lists_the_rung() {
        let engine = PartEngine::open(
            r#"{"features":[{"id":"t1","kind":"transform","transform":{"body":"@ex1"}}]}"#,
            "part",
        )
        .expect("the document opens");
        assert_eq!(engine.migrations_json(), r#"["plural-body-picks"]"#);
        assert_eq!(
            engine.doc_json(),
            r#"{"features":[{"id":"t1","kind":"transform","transform":{"bodies":["@ex1"]}}]}"#
        );
    }

    #[test]
    fn a_refused_document_names_its_field() {
        let error = PartEngine::open(
            r#"{"version":1,"kind":"part","features":[{"kind":"sketch"}]}"#,
            "part",
        )
        .expect_err("the feature has no id");
        let report: Value = serde_json::from_str(&error).expect("the report is JSON");
        assert_eq!(report["ok"], json!(false));
        assert_eq!(report["stage"], json!("validate"));
        assert_eq!(report["field"], json!("features[0].id"));
        assert_eq!(
            report["message"],
            json!("must be a non-empty id string, got a undefined")
        );
        assert_eq!(report["diagnostics"].as_array().map(Vec::len), Some(1));
    }

    #[test]
    fn an_unparseable_payload_is_a_parse_stage_report() {
        let error = PartEngine::open("{", "part").expect_err("the text is not JSON");
        let report: Value = serde_json::from_str(&error).expect("the report is JSON");
        assert_eq!(report["stage"], json!("parse"));
        assert!(
            report.get("field").is_none(),
            "a parse report names no field"
        );
    }

    #[test]
    fn an_unknown_kind_is_refused_by_name() {
        let error = PartEngine::open("{}", "drawing").expect_err("drawing is not a part kind");
        assert!(error.contains("drawing"), "{error}");
    }

    #[test]
    fn an_assembly_opens_through_its_own_checks() {
        let error = PartEngine::open(
            r#"{"version":1,"kind":"assembly","features":[{"id":"e1","kind":"extrude"}]}"#,
            "assembly",
        )
        .expect_err("an extrude is not an assembly feature");
        let report: Value = serde_json::from_str(&error).expect("the report is JSON");
        assert_eq!(report["field"], json!("features[0].kind"));
    }

    #[test]
    fn a_malformed_part_style_container_is_replaced_not_panicked() {
        // A public `PartEngine.apply` call reaches the reducer with whatever
        // document the host holds; a string where the map expects a record must
        // not trap the wasm instance.
        let value = apply_doc(
            r#"{"version":10,"kind":"part","features":[],"part_style":"oops"}"#,
            r##"{"type":"set_part_color","bodyId":"body_1","color":"#112233"}"##,
        )
        .expect("the malformed container is replaced");
        assert_eq!(value["part_style"]["body_1"]["color"], json!("#112233"));
    }

    #[test]
    fn a_malformed_part_style_entry_is_replaced_not_panicked() {
        let value = apply_doc(
            r#"{"version":10,"kind":"part","features":[],"part_style":{"body_1":"oops"}}"#,
            r#"{"type":"set_part_transparency","bodyId":"body_1","transparency":0.5}"#,
        )
        .expect("the malformed entry is replaced");
        assert_eq!(value["part_style"]["body_1"]["transparency"], json!(0.5));
    }

    #[test]
    fn a_non_object_plane_definition_becomes_an_empty_one() {
        let value = apply_doc(
            r#"{"version":10,"kind":"part","features":[]}"#,
            r#"{"type":"add_plane","featureId":"p1","definition":"oops"}"#,
        )
        .expect("the non-object definition is coerced");
        assert_eq!(value["features"][0]["definition"], json!({}));
    }
}
