//! The part engine's boundary tests: the load gate, the static parity helpers
//! and the live session surface.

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
    assert_eq!(sketch["initial"]["second"], json!([0, 0, 1.234568, 0]));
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
fn the_live_engine_authored_hash_is_the_typed_one() {
    let mut engine = PartEngine::open_live(
        r#"{"version":10,"kind":"part","features":[{"id":"s1","kind":"sketch","entities":[{"id":"l1","kind":"line"}],"initial":{"l1":[0,0,10,0]}}]}"#,
        "part",
        7,
        50,
    )
    .expect("the document opens live");
    let value: Value = serde_json::from_str(&engine.doc_json()).expect("valid JSON");
    let typed: part_core::PartDoc =
        serde_json::from_value(value.clone()).expect("the snapshot is a part document");
    assert_eq!(
        engine.authored_hash(),
        part_core::hash::authored_hash(&typed)
    );
    // The solve write-back is the one field set the authored hash ignores; the
    // live session's own apply must move it exactly as the typed hash does.
    engine.execute(r#"{"type":"rename_feature","featureId":"s1","label":"Renamed"}"#);
    let value: Value = serde_json::from_str(&engine.doc_json()).expect("valid JSON");
    let typed: part_core::PartDoc =
        serde_json::from_value(value).expect("the snapshot is a part document");
    assert_eq!(
        engine.authored_hash(),
        part_core::hash::authored_hash(&typed)
    );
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

fn live() -> PartEngine {
    PartEngine::open_live(
        r#"{"version":10,"kind":"part","features":[{"id":"sk1","kind":"sketch","entities":[{"id":"l1","kind":"line"}],"initial":{"l1":[0,0,10,0]}}]}"#,
        "part",
        7,
        50,
    )
    .expect("the live document opens")
}

#[test]
fn a_live_session_executes_records_and_undoes() {
    let mut engine = live();
    let reply: Value = serde_json::from_str(&engine.execute(
        r#"{"type":"add_constraint","featureId":"sk1","kind":"length","targets":["entity:sk1:l1"],"value":10,"id":"c1"}"#,
    ))
    .expect("the reply is JSON");
    assert_eq!(reply["ok"], json!(true));
    assert_eq!(reply["no_op"], json!(false));
    assert_eq!(reply["created"], json!(["c1"]));
    let history: Value = serde_json::from_str(&engine.history_json()).expect("history");
    assert_eq!(history["undo"], json!(["add length constraint in sk1"]));

    assert!(engine.undo());
    let moved: Value = serde_json::from_str(&engine.last_move_json()).expect("a move");
    assert_eq!(moved["direction"], json!("undo"));
    assert_eq!(moved["in_session"], json!(false));
    assert!(engine.can_redo());
    assert!(engine.redo());
}

#[test]
fn a_live_session_reports_a_dead_step_as_no_op() {
    let mut engine = live();
    let reply: Value = serde_json::from_str(
        &engine.execute(r#"{"type":"delete","targets":["entity:sk1:ghost"]}"#),
    )
    .expect("the reply is JSON");
    assert_eq!(reply["ok"], json!(true));
    assert_eq!(reply["no_op"], json!(true));
    assert_eq!(engine.history_json(), r#"{"undo":[],"redo":[]}"#);
}

#[test]
fn a_live_session_begin_commit_and_cancel_reply_with_the_flags() {
    let mut engine = live();
    let id = engine
        .begin("placement", Some(r#"{"suppressed":false}"#))
        .expect("the placement opens");
    engine.execute(
        r#"{"type":"add_constraint","featureId":"sk1","kind":"length","targets":["entity:sk1:l1"],"value":10,"id":"c1"}"#,
    );
    let reply: Value = serde_json::from_str(&engine.commit(&id, None, None)).expect("a commit");
    assert_eq!(reply["ok"], json!(true));
    assert_eq!(reply["pushed"], json!(true));
    assert_eq!(
        engine.history_json(),
        r#"{"undo":["add length constraint in sk1"],"redo":[]}"#
    );
}

#[test]
fn a_live_session_set_context_feeds_the_rollback_mirror() {
    let mut engine = PartEngine::open_live(
        r#"{"version":10,"kind":"part","rollback":1,"features":[{"id":"sk1","kind":"sketch"},{"id":"ex1","kind":"extrude","extrude":{"sketch":[],"distance":1}}]}"#,
        "part",
        7,
        50,
    )
    .expect("the live document opens");
    engine.set_context(r#"{"rollbackPosition":0}"#);
    engine.execute(r#"{"type":"rename_feature","featureId":"sk1","label":"renamed"}"#);
    let doc: Value = serde_json::from_str(&engine.doc_json()).expect("the doc");
    assert_eq!(doc["rollback"], json!(0));
}

#[test]
fn a_stale_derived_write_is_refused_and_a_current_one_bumps_the_version() {
    let mut engine = live();
    let version = engine.version();
    let doc: Value = serde_json::from_str(&engine.doc_json()).expect("the doc");
    let mut derived = doc.clone();
    derived["length_unit"] = json!("inch");
    let reply: Value =
        serde_json::from_str(&engine.apply_derived(&derived.to_string(), version, false))
            .expect("a derived reply");
    assert_eq!(reply["ok"], json!(true));
    assert_eq!(reply["prune_style"], json!(false));
    assert_eq!(engine.version(), version + 1.0);
    assert_eq!(engine.history_json(), r#"{"undo":[],"redo":[]}"#);

    let stale: Value = serde_json::from_str(&engine.apply_derived(&doc.to_string(), version, true))
        .expect("a stale reply");
    assert_eq!(stale["ok"], json!(false));
    assert_eq!(stale["code"], json!("stale-derived"));
}

#[test]
fn mutation_labels_match_the_typescript_words() {
    // The parity test in `partMutationBridge.test.ts` compares this reply with
    // `describeMutation` over the same payloads.
    assert_eq!(
        PartEngine::mutation_label(
            r#"{"type":"rename_feature","featureId":"sk1","label":"Renamed"}"#
        ),
        "rename sk1 to Renamed"
    );
    assert_eq!(
        PartEngine::mutation_label(r#"{"type":"set_rollback","position":2}"#),
        "move rollback to 2"
    );
    assert_eq!(
        PartEngine::mutation_label(r#"{"type":"set_rollback","position":null}"#),
        "move rollback to end"
    );
    assert_eq!(
        PartEngine::mutation_label(
            r#"{"type":"preview_commit","description":"apply previewed color"}"#
        ),
        "apply previewed color"
    );
    assert_eq!(
        PartEngine::mutation_label(
            r#"{"type":"set_part_finish","bodyId":"Part 1","finish":{"kind":"fdm","up":"z"}}"#
        ),
        "set Part 1 surface to FDM, Z up"
    );
    assert_eq!(
        PartEngine::mutation_label(r#"{"type":"set_part_finish","bodyId":"Part 1","finish":null}"#),
        "set Part 1 surface to smooth"
    );
}
