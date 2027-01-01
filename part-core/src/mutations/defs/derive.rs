//! The derive part reducers: add and the source relink. The workspace-level
//! derive rules (self, cycles, depth) run at the operation layer, which is the
//! only place that holds the reference graph.

use serde_json::Value;

use doc_core::refusal::Refusal;

use super::{kind_sub_mut, push_def, text, Bag};

pub(super) fn apply(doc: &mut Value, kind: &str, payload: &Bag) -> Result<(), Refusal> {
    match kind {
        "add_derive_part" => add_derive_part(doc, payload),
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
    let mut def = Bag::new();
    def.insert("source".to_string(), Value::String(source.to_string()));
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
