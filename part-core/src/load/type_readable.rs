//! The gate/type agreement: every document the gate accepts is readable as the
//! typed mirror.
//!
//! `load` leaves the document a `Value` and the assembly engine then reads it
//! as `AssemblyDoc`, so the two halves share one boundary. A field the mirror
//! requires may not be optional in the validator, or the gate accepts a
//! document the engine refuses with an unreadable "document" field (the
//! kind-less assembly bug).
//!
//! The sweep removes one key at a time from every assembly shape the ladder
//! carries and from the stored historical shapes, then demands one of two
//! outcomes: the gate refuses by field name, or the typed read succeeds.

use serde_json::{json, Value};

use super::{load, read_assembly, DocKind};
use crate::load::golden_tests::assembly_fixture_cases;

fn stored_assembly_shapes() -> Vec<(String, Value)> {
    vec![
        (
            "current assembly".to_string(),
            json!({
                "kind": "assembly",
                "features": [
                    { "id": "AssemblyOrigin", "kind": "origin" },
                    { "id": "AssemblyTop", "kind": "plane" },
                    {
                        "id": "f1", "kind": "part_instance",
                        "instance": {
                            "handle": "hA", "doc_id": "part-1", "part_id": "body_f1",
                            "doc_rev": 3, "visible": true,
                            "transform": { "tx": 0.0, "ty": 0.0, "tz": 0.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 }
                        }
                    },
                    {
                        "id": "m1", "kind": "mate",
                        "mate": {
                            "kind": "fixed", "label": "Fixed 1", "flip": false,
                            "ref_a": { "part": "__assembly", "anchor": "__assembly/AssemblyOrigin" },
                            "ref_b": { "part": "hA", "anchor": "hA/origin" },
                            "offset": { "x": 1.0, "y": 0.0 },
                            "limit_min": -10.0, "limit_max": 10.0
                        }
                    }
                ],
                "part_style": { "body_ex1": { "color": "#fff", "visible": true, "transparency": 0.5 } }
            }),
        ),
        (
            "untagged assembly".to_string(),
            json!({
                "features": [
                    { "id": "AssemblyOrigin", "kind": "origin" },
                    {
                        "id": "f1", "kind": "part_instance",
                        "instance": {
                            "handle": "hA", "doc_id": "part-1", "doc_rev": 1,
                            "transform": { "tx": 1.0, "ty": 2.0, "tz": 3.0, "qx": 0.0, "qy": 0.0, "qz": 0.0, "qw": 1.0 }
                        }
                    },
                    {
                        "id": "m1", "kind": "mate",
                        "mate": {
                            "kind": "fixed", "label": "Fixed 1",
                            "ref_a": { "part": "", "anchor": "" },
                            "ref_b": { "part": "", "anchor": "" }
                        }
                    }
                ]
            }),
        ),
    ]
}

/// A path to one key, so a removal can be applied to the ROOT document: the
/// sweep must not re-validate a detached child as if it were a document.
#[derive(Clone)]
enum Segment {
    Key(String),
    Index(usize),
}

fn key_paths(value: &Value, path: &mut Vec<Segment>, out: &mut Vec<Vec<Segment>>) {
    match value {
        Value::Object(map) => {
            for (key, child) in map {
                path.push(Segment::Key(key.clone()));
                out.push(path.clone());
                key_paths(child, path, out);
                path.pop();
            }
        }
        Value::Array(list) => {
            for (index, child) in list.iter().enumerate() {
                path.push(Segment::Index(index));
                key_paths(child, path, out);
                path.pop();
            }
        }
        _ => {}
    }
}

fn remove_at(value: &mut Value, path: &[Segment]) {
    let Some((first, rest)) = path.split_first() else {
        return;
    };
    match (first, value) {
        (Segment::Key(key), Value::Object(map)) => {
            if rest.is_empty() {
                map.shift_remove(key);
            } else if let Some(child) = map.get_mut(key) {
                remove_at(child, rest);
            }
        }
        (Segment::Index(index), Value::Array(list)) => {
            if let Some(child) = list.get_mut(*index) {
                remove_at(child, rest);
            }
        }
        _ => {}
    }
}

fn path_label(path: &[Segment]) -> String {
    let mut label = String::new();
    for segment in path {
        match segment {
            Segment::Key(key) => {
                if !label.is_empty() {
                    label.push('.');
                }
                label.push_str(key);
            }
            Segment::Index(index) => label.push_str(&format!("[{index}]")),
        }
    }
    label
}

/// One document per removed key: the root with that one key gone.
fn key_removals(value: &Value) -> Vec<(String, Value)> {
    let mut paths = Vec::new();
    key_paths(value, &mut Vec::new(), &mut paths);
    paths
        .iter()
        .map(|path| {
            let mut copy = value.clone();
            remove_at(&mut copy, path);
            (path_label(path), copy)
        })
        .collect()
}

#[test]
fn every_assembly_shape_is_type_readable_after_any_key_removal() {
    let mut checked = 0;
    let mut sources = stored_assembly_shapes();
    sources.extend(assembly_fixture_cases());
    for (name, doc) in sources {
        for (path, mutated) in key_removals(&doc) {
            checked += 1;
            match load(mutated.clone(), DocKind::Assembly) {
                Err(refusal) => {
                    assert!(
                        !refusal.field.is_empty(),
                        "{name}: removing {path} was refused without a field"
                    );
                    assert!(
                        !refusal.message.is_empty(),
                        "{name}: removing {path} was refused without a message"
                    );
                }
                Ok(loaded) => {
                    if let Err(refusal) = read_assembly(loaded.doc) {
                        panic!(
                            "{name}: the gate accepted the document with {path} removed, \
                             but the typed mirror refused it: {}\n{}",
                            refusal.message,
                            serde_json::to_string(&mutated).unwrap_or_default()
                        );
                    }
                }
            }
        }
    }
    assert!(checked > 100, "the sweep covered only {checked} removals");
}
