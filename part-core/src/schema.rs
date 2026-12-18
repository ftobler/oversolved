//! Shared JSON-schema normalisations for the generated files.
//!
//! `types.rs` (the document schemas) and `catalog.rs` (the execution catalog)
//! publish schemas from the same `schemars` output. They must normalise it the
//! same way, or a row embedded in the catalog and the standalone schema would
//! admit different documents; the helpers live here so they cannot drift.

use serde_json::Value;

/// The part mutation schema every generated consumer publishes: no optional
/// null branch, no numeric `format`, and a one-value enum spelled as the `const`
/// discriminator the readers match.
pub(crate) fn mutation_schema() -> Value {
    let schema = schemars::schema_for!(crate::mutations::PartMutation);
    let mut value = serde_json::to_value(&schema).expect("the mutation schema serialises");
    strip_nulls(&mut value);
    strip_formats(&mut value);
    patch_finish_schema(&mut value);
    value
}

/// A tagged finish branch refuses unknown keys at the reducer and validator
/// boundaries; make every generated schema say so too so the document schema,
/// the execution catalog and the drive value rules read one contract.
pub(crate) fn patch_finish_schema(value: &mut Value) {
    let Some(branches) = value
        .pointer_mut("/$defs/PartFinish/oneOf")
        .and_then(Value::as_array_mut)
    else {
        return;
    };
    for branch in branches {
        if let Some(object) = branch.as_object_mut() {
            object.insert("additionalProperties".to_string(), Value::Bool(false));
        }
    }
}

/// Remove the null branch `schemars` adds for `Option`. Every optional
/// document field serialises by omission, so the schema must not admit a
/// written null either.
pub(crate) fn strip_nulls(value: &mut Value) {
    match value {
        Value::Array(entries) => {
            for entry in entries {
                strip_nulls(entry);
            }
        }
        Value::Object(object) => {
            for entry in object.values_mut() {
                strip_nulls(entry);
            }
            if let Some(branches) = object.get("anyOf").and_then(Value::as_array) {
                let kept: Vec<Value> = branches
                    .iter()
                    .filter(|branch| !is_null_schema(branch))
                    .cloned()
                    .collect();
                if kept.len() == 1 {
                    // Fold the surviving branch into the field's own object
                    // rather than replacing it: the outer description (and
                    // any future `deprecated`/`default`) belongs to the
                    // field, not to the nullable wrapper.
                    let branch = kept.into_iter().next().expect("one branch remains");
                    object.shift_remove("anyOf");
                    if let Some(branch) = branch.as_object() {
                        for (key, entry) in branch {
                            object.entry(key.clone()).or_insert_with(|| entry.clone());
                        }
                    }
                } else if kept.len() != branches.len() {
                    object.insert("anyOf".to_string(), Value::Array(kept));
                }
            }
            if let Some(types) = object.get("type").and_then(Value::as_array) {
                let kept: Vec<Value> = types
                    .iter()
                    .filter(|entry| entry.as_str() != Some("null"))
                    .cloned()
                    .collect();
                if kept.len() == 1 {
                    object.insert(
                        "type".to_string(),
                        kept.into_iter().next().expect("one type remains"),
                    );
                } else if kept.len() != types.len() {
                    object.insert("type".to_string(), Value::Array(kept));
                }
            }
        }
        _ => {}
    }
}

fn is_null_schema(value: &Value) -> bool {
    value
        .as_object()
        .is_some_and(|object| object.len() == 1 && object.contains_key("type"))
        && value.get("type").and_then(Value::as_str) == Some("null")
}

/// Numeric `format` is a schema annotation no reader here needs, and Ajv
/// refuses an unknown format name, so the published schema omits it.
pub(crate) fn strip_formats(value: &mut Value) {
    match value {
        Value::Array(entries) => {
            for entry in entries {
                strip_formats(entry);
            }
        }
        Value::Object(object) => {
            object.shift_remove("format");
            for entry in object.values_mut() {
                strip_formats(entry);
            }
        }
        _ => {}
    }
}
