//! `part_style` setters: a part's display entry, one field at a time.
//!
//! A `bodyId` is the stored body key (the drive's `body_ex1` spelling), and the
//! entry is created lazily. An empty name or colour is ignored, not stored: the
//! UI dispatches a rename on every change event, and a document carrying an
//! empty label renders worse than one carrying none.

use serde_json::{Map, Value};

use doc_core::refusal::Refusal;

use crate::doc::PartFinish;

fn entry<'a>(doc: &'a mut Value, body_id: &str) -> Option<&'a mut Map<String, Value>> {
    let root = doc.as_object_mut()?;
    // A malformed container (a string where the map expects a record) is
    // replaced rather than trusted; a panic here would trap the wasm instance,
    // which is a worse failure than losing a shape the loader would have
    // refused anyway.
    if !root.get("part_style").is_some_and(Value::is_object) {
        root.insert("part_style".to_string(), Value::Object(Map::new()));
    }
    let table = root.get_mut("part_style")?.as_object_mut()?;
    let slot = table
        .entry(body_id.to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    if !slot.is_object() {
        *slot = Value::Object(Map::new());
    }
    slot.as_object_mut()
}

pub(crate) fn rename_part(doc: &mut Value, body_id: &str, name: &str) {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return;
    }
    if let Some(entry) = entry(doc, body_id) {
        entry.insert("name".to_string(), Value::String(trimmed.to_string()));
    }
}

pub(crate) fn set_part_visibility(doc: &mut Value, body_id: &str, visible: bool) {
    if let Some(entry) = entry(doc, body_id) {
        entry.insert("visible".to_string(), Value::Bool(visible));
    }
}

pub(crate) fn set_part_color(doc: &mut Value, body_id: &str, color: &str) {
    let trimmed = color.trim();
    if trimmed.is_empty() {
        return;
    }
    if let Some(entry) = entry(doc, body_id) {
        entry.insert("color".to_string(), Value::String(trimmed.to_string()));
    }
}

/// A non-finite opacity, metalness, roughness or transmission is not a slider
/// output; clamping NaN or infinity would still persist an invalid material
/// value into the document and survive every reload. Refuse the write and leave
/// any prior value untouched.
fn clamp(value: f64) -> Option<f64> {
    value.is_finite().then(|| value.clamp(0.0, 1.0))
}

fn set_clamped(doc: &mut Value, body_id: &str, field: &str, value: Option<f64>) {
    // A JSON crossing turns NaN and Infinity into null, so an absent value is
    // the non-finite refusal the TypeScript applier made before the write. The
    // clamp is checked BEFORE `entry`: creating the part_style container for a
    // refused write would leave an empty entry the old applier never wrote.
    if let Some(clamped) = value.and_then(clamp) {
        if let Some(entry) = entry(doc, body_id) {
            entry.insert(field.to_string(), crate::mutations::defs::num(clamped));
        }
    }
}

pub(crate) fn set_part_transparency(doc: &mut Value, body_id: &str, value: Option<f64>) {
    set_clamped(doc, body_id, "transparency", value);
}

pub(crate) fn set_part_metalness(doc: &mut Value, body_id: &str, value: Option<f64>) {
    set_clamped(doc, body_id, "metalness", value);
}

pub(crate) fn set_part_roughness(doc: &mut Value, body_id: &str, value: Option<f64>) {
    set_clamped(doc, body_id, "roughness", value);
}

pub(crate) fn set_part_transmission(doc: &mut Value, body_id: &str, value: Option<f64>) {
    set_clamped(doc, body_id, "transmission", value);
}

pub(crate) fn set_part_finish(
    doc: &mut Value,
    body_id: &str,
    value: &Value,
) -> Result<(), Refusal> {
    // Validate before `entry`: a refused value must not create the part_style
    // container or an empty body entry, the same rule `set_clamped` follows.
    if value.is_null() {
        if let Some(root) = doc.as_object_mut() {
            if let Some(table) = root.get_mut("part_style").and_then(Value::as_object_mut) {
                if let Some(entry) = table.get_mut(body_id).and_then(Value::as_object_mut) {
                    entry.remove("finish");
                    if entry.is_empty() {
                        table.remove(body_id);
                    }
                }
                if table.is_empty() {
                    root.remove("part_style");
                }
            }
        }
        return Ok(());
    }
    let finish = PartFinish::from_value(value).map_err(Refusal::refused)?;
    let stored = serde_json::to_value(&finish)
        .map_err(|error| Refusal::refused(format!("finish could not be stored: {error}")))?;
    if let Some(entry) = entry(doc, body_id) {
        entry.insert("finish".to_string(), stored);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn doc() -> Value {
        json!({
            "version": 10,
            "kind": "part",
            "features": [],
            "part_style": { "body_1": { "created_by": "extrude_1", "color": "#112233" } }
        })
    }

    #[test]
    fn a_name_is_trimmed_and_the_other_fields_survive() {
        let mut doc = doc();
        rename_part(&mut doc, "body_1", "  Bracket  ");
        let entry = &doc["part_style"]["body_1"];
        assert_eq!(entry["name"], json!("Bracket"));
        assert_eq!(entry["created_by"], json!("extrude_1"));
        assert_eq!(entry["color"], json!("#112233"));
    }

    #[test]
    fn an_empty_name_or_colour_writes_nothing() {
        let mut doc = doc();
        rename_part(&mut doc, "body_1", "   ");
        set_part_color(&mut doc, "body_1", "");
        let entry = &doc["part_style"]["body_1"];
        assert!(entry.get("name").is_none());
        assert_eq!(entry["color"], json!("#112233"));
    }

    #[test]
    fn a_new_entry_is_created_for_a_part_with_no_style_yet() {
        let mut doc = doc();
        set_part_visibility(&mut doc, "body_2", false);
        assert_eq!(doc["part_style"]["body_2"]["visible"], json!(false));
    }

    #[test]
    fn the_numeric_fields_clamp_and_refuse_non_finite_values() {
        let mut doc = doc();
        set_part_transparency(&mut doc, "body_1", Some(2.5));
        set_part_metalness(&mut doc, "body_1", Some(f64::NAN));
        set_part_roughness(&mut doc, "body_1", Some(-1.0));
        set_part_transmission(&mut doc, "body_1", Option::<f64>::None);
        let entry = &doc["part_style"]["body_1"];
        assert_eq!(entry["transparency"], json!(1));
        assert!(entry.get("metalness").is_none());
        assert_eq!(entry["roughness"], json!(0));
        assert!(entry.get("transmission").is_none());
    }

    #[test]
    fn a_refused_numeric_write_does_not_create_the_style_table() {
        // The web host crosses NaN and Infinity as null, so both arrive as None;
        // a refused write must not even create the empty container/entry.
        let mut doc = json!({ "version": 10, "kind": "part", "features": [] });
        set_part_transparency(&mut doc, "body_1", Option::<f64>::None);
        set_part_metalness(&mut doc, "body_1", Some(f64::NAN));
        set_part_roughness(&mut doc, "body_1", Some(f64::INFINITY));
        assert!(
            doc.get("part_style").is_none(),
            "a refused write created part_style: {doc}"
        );
    }

    #[test]
    fn a_finish_is_written_canonically_and_keeps_the_other_fields() {
        let mut doc = doc();
        set_part_finish(&mut doc, "body_1", &json!({ "kind": "fdm", "up": "z" }))
            .expect("an FDM finish is valid");
        let entry = &doc["part_style"]["body_1"];
        assert_eq!(entry["finish"], json!({ "kind": "fdm", "up": "z" }));
        assert_eq!(entry["created_by"], json!("extrude_1"));
        assert_eq!(entry["color"], json!("#112233"));

        set_part_finish(&mut doc, "body_1", &json!({ "kind": "textured" }))
            .expect("a textured finish is valid");
        assert_eq!(
            doc["part_style"]["body_1"]["finish"],
            json!({ "kind": "textured" })
        );
    }

    #[test]
    fn a_null_finish_removes_the_key_and_leaves_no_empty_entry() {
        let mut doc = json!({
            "version": 10,
            "kind": "part",
            "part_style": { "body_1": { "finish": { "kind": "textured" } } }
        });
        set_part_finish(&mut doc, "body_1", &Value::Null).expect("null means smooth");
        assert!(
            doc.get("part_style").is_none(),
            "empty entry/table left: {doc}"
        );

        let mut with_style = doc_with_color();
        set_part_finish(
            &mut with_style,
            "body_1",
            &json!({ "kind": "fdm", "up": "x" }),
        )
        .expect("an FDM finish is valid");
        set_part_finish(&mut with_style, "body_1", &Value::Null).expect("null means smooth");
        let entry = &with_style["part_style"]["body_1"];
        assert!(entry.get("finish").is_none());
        assert_eq!(entry["color"], json!("#112233"));
    }

    fn doc_with_color() -> Value {
        json!({
            "version": 10,
            "kind": "part",
            "part_style": { "body_1": { "color": "#112233" } }
        })
    }

    #[test]
    fn a_refused_finish_writes_nothing_and_does_not_create_the_style_table() {
        for bad in [
            json!({ "kind": "chrome" }),
            json!({ "kind": "fdm", "up": "w" }),
            json!({ "kind": "fdm" }),
            json!("textured"),
        ] {
            let mut doc = json!({ "version": 10, "kind": "part", "features": [] });
            let before = doc.clone();
            assert!(
                set_part_finish(&mut doc, "body_1", &bad).is_err(),
                "bad finish was accepted: {bad}"
            );
            assert_eq!(doc, before, "a refused finish changed the doc: {bad}");
        }
    }
}
