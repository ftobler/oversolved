//! The derive part reducers: add, field setters, the target pick list and the
//! source relink. The workspace-level derive rules (self, cycles, depth) run at
//! the operation layer, which is the only place that holds the reference graph.

use serde_json::Value;

use doc_core::refusal::Refusal;

use super::{
    kind_sub_mut, push_def, remove_ref_at, set_feature_field, set_sub_field, text, toggle_ref, Bag,
};

const DERIVE_FIELDS: [&str; 7] = [
    "source",
    "targets",
    "orientation",
    "rotation",
    "flip",
    "operation",
    "target_body",
];

const DERIVE_SETTER_FIELDS: [&str; 6] = [
    "targets",
    "orientation",
    "rotation",
    "flip",
    "operation",
    "target_body",
];

pub(super) fn apply(doc: &mut Value, kind: &str, payload: &Bag) -> Result<(), Refusal> {
    match kind {
        "add_derive_part" => add_derive_part(doc, payload),
        "set_derive_part_field" => {
            let Some(sub) = kind_sub_mut(doc, text(payload, "featureId"), "derive_part") else {
                return Ok(());
            };
            set_sub_field(
                Some(sub),
                text(payload, "field"),
                payload.get("value"),
                Some(&DERIVE_SETTER_FIELDS),
            );
            Ok(())
        }
        "add_derive_part_target" => {
            toggle_ref(doc, payload, "derive_part", "targets", "targetQuery");
            Ok(())
        }
        "remove_derive_part_target" => {
            remove_ref_at(doc, payload, "derive_part", "targets");
            Ok(())
        }
        "set_derive_source" => set_derive_source(doc, payload),
        other => Err(Refusal::new(
            doc_core::refusal::RefusalCode::UnknownMutation,
            format!("{other} is not a derive part mutation"),
        )),
    }
}

fn empty_source_refusal() -> Refusal {
    Refusal::refused("derive_part: a derive needs a source part")
}

fn add_derive_part(doc: &mut Value, payload: &Bag) -> Result<(), Refusal> {
    let source = text(payload, "source");
    if source.trim().is_empty() {
        return Err(empty_source_refusal());
    }
    let operation = payload
        .get("operation")
        .and_then(Value::as_str)
        .unwrap_or("new");
    let target_body = text(payload, "target_body");
    if operation != "new" && target_body.trim().is_empty() {
        return Err(Refusal::refused(format!(
            "derive_part: operation '{operation}' needs a target part"
        )));
    }
    let mut def = Bag::new();
    for field in DERIVE_FIELDS {
        let Some(value) = payload.get(field) else {
            continue;
        };
        if field == "source" {
            def.insert("source".to_string(), Value::String(source.to_string()));
        } else {
            set_feature_field(&mut def, field, Some(value));
        }
    }
    def.entry("source".to_string())
        .or_insert_with(|| Value::String(source.to_string()));
    push_def(doc, payload, "derive_part", "Derive part", def);
    Ok(())
}

fn set_derive_source(doc: &mut Value, payload: &Bag) -> Result<(), Refusal> {
    let source = text(payload, "source");
    if source.trim().is_empty() {
        return Err(empty_source_refusal());
    }
    if let Some(sub) = kind_sub_mut(doc, text(payload, "featureId"), "derive_part") {
        sub.insert("source".to_string(), Value::String(source.to_string()));
    }
    Ok(())
}
