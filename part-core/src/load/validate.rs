//! The document-level half of the load gate: the two document kinds, their
//! shared version and style rules, and the assembly feature shapes.

use doc_core::document::SkippedFeature;
use serde_json::Value;

use super::checks::{
    check_boolean, check_enum, check_enum_opt, check_expr, check_finite, check_id_opt,
    check_integer, check_integer_opt, check_list, check_optional, check_record, check_record_opt,
    check_ref_opt, check_string, check_string_opt, check_vec3_opt, each_entry, fail, js_json,
    MAX_FEATURES, R,
};
use super::DocKind;

mod features;
mod sketch;

pub(crate) use features::check_plane_def;

const ASSEMBLY_FEATURE_KINDS: [&str; 4] = ["part_instance", "mate", "origin", "plane"];
const MATE_KINDS: [&str; 9] = [
    "fixed",
    "sliding",
    "rotating",
    "sliding_rotating",
    "tangential",
    "copy_rotation",
    "spherical",
    "parallel",
    "parallel_plane_distance",
];

pub(crate) fn validate_part(doc: &Value) -> R<()> {
    check_version_fields(doc)?;
    if let Some(kind) = doc.get("kind") {
        if kind.as_str() == Some("assembly") {
            return fail(
                "kind",
                format!(
                    "must be \"part\" for a part document, got {}",
                    js_json(kind)
                ),
            );
        }
        if kind.as_str() != Some("part") {
            return fail("kind", format!("must be \"part\", got {}", js_json(kind)));
        }
    }
    if let Some(rollback) = doc.get("rollback") {
        check_integer(rollback, "rollback", 0.0)?;
    }
    if let Some(unit) = doc.get("length_unit") {
        if !matches!(unit.as_str(), Some("mm" | "inch")) {
            return fail(
                "length_unit",
                format!("must be \"mm\" or \"inch\", got {}", js_json(unit)),
            );
        }
    }
    check_features(doc, "features", features::check_feature)?;
    if let Some(style) = doc.get("part_style") {
        check_part_style(style, "part_style")?;
    }
    Ok(())
}

pub(crate) fn validate_assembly(doc: &Value) -> R<()> {
    check_version_fields(doc)?;
    if let Some(kind) = doc.get("kind") {
        if kind.as_str() != Some("assembly") {
            return fail(
                "kind",
                format!(
                    "must be \"assembly\" for an assembly document, got {}",
                    js_json(kind)
                ),
            );
        }
    }
    check_features(doc, "features", check_assembly_feature)?;
    if let Some(style) = doc.get("part_style") {
        check_part_style(style, "part_style")?;
    }
    Ok(())
}

fn check_version_fields(doc: &Value) -> R<()> {
    if let Some(version) = doc.get("version") {
        check_integer(version, "version", 0.0)?;
    }
    if let Some(oversolved) = doc.get("oversolved") {
        check_integer(oversolved, "oversolved", 0.0)?;
    }
    Ok(())
}

fn check_part_style(value: &Value, field: &str) -> R<()> {
    let style = check_record(value, field)?;
    for (key, entry) in style {
        let entry_field = format!("{field}.{key}");
        let entry = check_record(entry, &entry_field)?;
        for name in ["name", "color", "created_by"] {
            check_optional(entry, name, &entry_field, check_string)?;
        }
        check_optional(entry, "visible", &entry_field, check_boolean)?;
        for name in ["transparency", "metalness", "roughness", "transmission"] {
            check_optional(entry, name, &entry_field, check_finite)?;
        }
        check_optional(entry, "finish", &entry_field, check_finish)?;
    }
    Ok(())
}

fn check_finish(value: &Value, field: &str) -> R<()> {
    let finish = check_record(value, field)?;
    match crate::doc::PartFinish::from_map(finish) {
        Ok(_) => Ok(()),
        Err(refusal) => fail(&format!("{field}.{}", refusal.field), refusal.message),
    }
}

fn check_features<F>(doc: &Value, field: &str, check: F) -> R<()>
where
    F: Fn(&Value, &str) -> R<()>,
{
    let Some(features) = doc.get(field) else {
        return Ok(());
    };
    let list = check_list(features, field, MAX_FEATURES)?;
    each_entry(list, field, check)
}

/// Drop feature entries the per-kind feature check refuses, for a lenient
/// open. The feature is checked alone; every other document field and the list
/// cap still go through the ordinary validation afterwards.
pub(crate) fn skip_unreadable_features(doc: &mut Value, kind: DocKind) -> Vec<SkippedFeature> {
    let Some(features) = doc.get_mut("features").and_then(Value::as_array_mut) else {
        return Vec::new();
    };
    let mut skipped = Vec::new();
    let mut kept = Vec::with_capacity(features.len());
    for (index, feature) in features.iter().enumerate() {
        let field = format!("features[{index}]");
        let problem = match kind {
            // The strict part gate accepts unknown feature kinds on purpose
            // (forward tolerance), so the lenient gate skips only what the
            // per-kind check itself refuses.
            DocKind::Part => features::check_feature(feature, &field)
                .err()
                .map(|refusal| (refusal.field, refusal.message)),
            DocKind::Assembly => check_assembly_feature(feature, &field)
                .err()
                .map(|refusal| (refusal.field, refusal.message)),
        };
        match problem {
            None => kept.push(feature.clone()),
            Some((at, message)) => skipped.push(SkippedFeature {
                name: feature_name(features, index),
                kind: feature
                    .get("kind")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                reason: format!("{at} {message}"),
            }),
        }
    }
    *features = kept;
    skipped
}

fn feature_name(features: &[Value], index: usize) -> String {
    let feature = &features[index];
    let label = feature
        .get("label")
        .and_then(Value::as_str)
        .filter(|label| !label.is_empty());
    if let Some(label) = label {
        return label.to_string();
    }
    match feature.get("kind").and_then(Value::as_str) {
        Some(kind) => {
            let ordinal = features[..index]
                .iter()
                .filter(|other| other.get("kind").and_then(Value::as_str) == Some(kind))
                .count()
                + 1;
            format!("{} {ordinal}", kind.replace('_', " "))
        }
        None => format!("feature {}", index + 1),
    }
}

fn check_assembly_feature(value: &Value, field: &str) -> R<()> {
    let feature = check_record(value, field)?;
    check_id_opt(feature.get("id"), &format!("{field}.id"))?;
    check_enum_opt(
        feature.get("kind"),
        &format!("{field}.kind"),
        &ASSEMBLY_FEATURE_KINDS,
    )?;
    check_optional(feature, "visible", field, check_boolean)?;
    if let Some(definition) = feature.get("definition") {
        check_plane_def(definition, &format!("{field}.definition"))?;
    }
    if let Some(instance) = feature.get("instance") {
        check_part_instance(instance, &format!("{field}.instance"))?;
    }
    if let Some(mate) = feature.get("mate") {
        check_mate_def(mate, &format!("{field}.mate"))?;
    }
    Ok(())
}

fn check_part_instance(value: &Value, field: &str) -> R<()> {
    let instance = check_record(value, field)?;
    check_id_opt(instance.get("handle"), &format!("{field}.handle"))?;
    check_id_opt(instance.get("doc_id"), &format!("{field}.doc_id"))?;
    check_integer_opt(instance.get("doc_rev"), &format!("{field}.doc_rev"), 0.0)?;
    check_transform3d(instance.get("transform"), &format!("{field}.transform"))?;
    for key in ["visible", "fixed"] {
        check_optional(instance, key, field, check_boolean)?;
    }
    Ok(())
}

fn check_transform3d(value: Option<&Value>, field: &str) -> R<()> {
    let transform = check_record_opt(value, field)?;
    for key in ["tx", "ty", "tz", "qx", "qy", "qz", "qw"] {
        let Some(component) = transform.get(key) else {
            return fail(&format!("{field}.{key}"), "is required");
        };
        check_finite(component, &format!("{field}.{key}"))?;
    }
    Ok(())
}

fn check_anchor_descriptor(value: &Value, field: &str) -> R<()> {
    let descriptor = check_record(value, field)?;
    check_id_opt(descriptor.get("geom_hash"), &format!("{field}.geom_hash"))?;
    check_string_opt(descriptor.get("kind"), &format!("{field}.kind"))?;
    // A frame anchor has no creating feature, and the writers spell that as an
    // empty string: it is the tier-2 bucket key, so refusing it refuses every
    // stored frame mate.
    check_string_opt(descriptor.get("created_by"), &format!("{field}.created_by"))?;
    check_vec3_opt(descriptor.get("point"), &format!("{field}.point"))
}

fn check_mate_ref(value: &Value, field: &str) -> R<()> {
    let reference = check_record(value, field)?;
    check_ref_opt(reference.get("part"), &format!("{field}.part"))?;
    check_ref_opt(reference.get("anchor"), &format!("{field}.anchor"))?;
    if let Some(descriptor) = reference.get("anchor_descriptor") {
        check_anchor_descriptor(descriptor, &format!("{field}.anchor_descriptor"))?;
    }
    // Absent is the common case: only a borrowed axis spells its source.
    if let Some(axis_anchor) = reference.get("axis_anchor") {
        check_ref_opt(Some(axis_anchor), &format!("{field}.axis_anchor"))?;
    }
    if let Some(descriptor) = reference.get("axis_descriptor") {
        check_anchor_descriptor(descriptor, &format!("{field}.axis_descriptor"))?;
    }
    Ok(())
}

fn check_mate_offset(value: &Value, field: &str) -> R<()> {
    if let Some(components) = value.as_object() {
        for key in ["x", "y", "z"] {
            check_optional(components, key, field, check_expr)?;
        }
        return Ok(());
    }
    check_expr(value, field)
}

fn check_mate_def(value: &Value, field: &str) -> R<()> {
    let mate = check_record(value, field)?;
    let Some(kind) = mate.get("kind") else {
        return fail(&format!("{field}.kind"), "is required");
    };
    check_enum(kind, &format!("{field}.kind"), &MATE_KINDS)?;
    check_optional(mate, "label", field, check_string)?;
    for key in ["ref_a", "ref_b"] {
        let Some(reference) = mate.get(key) else {
            return fail(&format!("{field}.{key}"), "is required");
        };
        check_mate_ref(reference, &format!("{field}.{key}"))?;
    }
    check_optional(mate, "flip", field, check_boolean)?;
    check_optional(mate, "ratio", field, check_finite)?;
    check_optional(mate, "offset", field, check_mate_offset)?;
    for key in ["angle", "radius", "limit_min", "limit_max"] {
        check_optional(mate, key, field, check_expr)?;
    }
    check_mate_limits(mate, field)
}

fn check_mate_limits(mate: &serde_json::Map<String, Value>, field: &str) -> R<()> {
    let min = mate.get("limit_min");
    let max = mate.get("limit_max");
    if mate.get("kind").and_then(Value::as_str) == Some("rotating") {
        for (key, value) in [("limit_min", min), ("limit_max", max)] {
            if let Some(number) = value.and_then(Value::as_f64) {
                if number <= -180.0 || number > 180.0 {
                    return fail(
                        &format!("{field}.{key}"),
                        format!(
                            "must be inside (-180, 180] degrees, got {}",
                            super::checks::js_number(number)
                        ),
                    );
                }
            }
        }
    }
    if let (Some(min), Some(max)) = (min.and_then(Value::as_f64), max.and_then(Value::as_f64)) {
        if min > max {
            let hint = if mate.get("kind").and_then(Value::as_str) == Some("rotating") {
                " (a rotating range must fit inside (-180, 180] degrees)"
            } else {
                ""
            };
            return fail(
                &format!("{field}.limit_max"),
                format!(
                    "must be at least limit_min {}, got {}{hint}",
                    super::checks::js_number(min),
                    super::checks::js_number(max)
                ),
            );
        }
    }
    Ok(())
}
