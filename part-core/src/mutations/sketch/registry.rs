//! The constraint registry facts the add-time shape rules read: each kind's
//! label, operand arity and accepted entity-kind groups, mirrored from
//! `registry/constraintRegistry.ts` and the solve-boundary table in
//! `utils/constraintApplicability.ts`. A vitest pins `constraint_registry_json`
//! to the TypeScript registry, so a relabel or a new group there fails until it
//! is mirrored here.

use serde_json::{json, Map, Value};

/// How many operands a kind takes (`ConstraintDef['operands']`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Arity {
    One,
    Pair,
    OneOrPair,
    /// The kind's own shape rule owns the count (midpoint, group, colinear).
    Own,
}

impl Arity {
    fn word(self) -> &'static str {
        match self {
            Self::One => "one",
            Self::Pair => "pair",
            Self::OneOrPair => "one_or_pair",
            Self::Own => "own",
        }
    }
}

/// One registry row: label, arity and the registry's own entity-kind groups.
pub(crate) struct ConstraintDef {
    pub label: &'static str,
    pub operands: Arity,
    pub groups: &'static [&'static [&'static str]],
}

const KINDS: [&str; 22] = [
    "horizontal",
    "vertical",
    "coincident",
    "concentric",
    "equal_length",
    "parallel",
    "normal",
    "tangent",
    "midpoint",
    "fixed",
    "group",
    "colinear",
    "projection",
    "length",
    "radius",
    "diameter",
    "point_distance",
    "point_distance_x",
    "point_distance_y",
    "line_distance",
    "angle",
    "radius_difference",
];

pub(crate) fn constraint_def(kind: &str) -> Option<ConstraintDef> {
    use Arity::*;
    let (label, operands, groups): (&str, Arity, &[&[&str]]) = match kind {
        "horizontal" => ("Horizontal", OneOrPair, &[]),
        "vertical" => ("Vertical", OneOrPair, &[]),
        "coincident" => ("Coincident", Pair, &[]),
        "concentric" => ("Concentric", Pair, &[&["arc", "circle", "ellipse"]]),
        "equal_length" => ("Equal", Pair, &[&["line"], &["arc", "circle"]]),
        "parallel" => ("Parallel", Pair, &[&["line"]]),
        "normal" => ("Normal", Pair, &[]),
        "tangent" => ("Tangent", Pair, &[]),
        "midpoint" => ("Midpoint", Own, &[]),
        "fixed" => ("Fixed", One, &[]),
        "group" => ("Group", Own, &[]),
        "colinear" => ("Colinear", Own, &[]),
        "projection" => ("Projection", One, &[]),
        "length" => ("Length", One, &[]),
        "radius" => ("Radius", One, &[]),
        "diameter" => ("Diameter", One, &[]),
        "point_distance" => ("Point Distance", Pair, &[]),
        "point_distance_x" => ("Horizontal Point Distance", Pair, &[]),
        "point_distance_y" => ("Vertical Point Distance", Pair, &[]),
        "line_distance" => ("Line Distance", Pair, &[]),
        "angle" => ("Angle", Pair, &[]),
        "radius_difference" => ("Radius Difference", Pair, &[]),
        _ => return None,
    };
    Some(ConstraintDef {
        label,
        operands,
        groups,
    })
}

/// The solve-boundary groups for the kinds the registry gives none
/// (`SOLVE_BOUNDARY_KIND_GROUPS`).
fn solve_boundary_groups(kind: &str) -> Option<&'static [&'static [&'static str]]> {
    Some(match kind {
        "horizontal" | "vertical" | "length" | "angle" => &[&["line"]],
        "radius" | "diameter" | "radius_difference" => &[&["arc", "circle"]],
        _ => return None,
    })
}

/// `constraintEntityKindGroups`: the registry's groups where it has a
/// non-empty list, the boundary table otherwise.
pub(crate) fn entity_kind_groups(kind: &str) -> Option<&'static [&'static [&'static str]]> {
    match constraint_def(kind) {
        Some(def) if !def.groups.is_empty() => Some(def.groups),
        _ => solve_boundary_groups(kind),
    }
}

fn plural_kind(kind: &str) -> String {
    if kind == "ellipse" {
        "ellipses".to_string()
    } else {
        format!("{kind}s")
    }
}

fn pair_operand_hint(groups: &[&[&str]]) -> String {
    if groups.is_empty() {
        return String::new();
    }
    let forms: Vec<String> = groups
        .iter()
        .map(|group| {
            let names: Vec<String> = group.iter().map(|kind| plural_kind(kind)).collect();
            format!("two {}", names.join("/"))
        })
        .collect();
    format!(" ({})", forms.join(", or "))
}

fn operand_count_word(count: usize) -> String {
    match count {
        0 => "none".to_string(),
        1 => "one".to_string(),
        2 => "two".to_string(),
        3 => "three".to_string(),
        _ => count.to_string(),
    }
}

/// `constraintOperandProblem`: why `kind` cannot take `count` operands.
pub(crate) fn constraint_operand_problem(kind: &str, count: usize) -> Option<String> {
    let def = constraint_def(kind)?;
    let got = operand_count_word(count);
    match def.operands {
        Arity::One => (count != 1).then(|| format!("{} needs one operand, got {got}", def.label)),
        Arity::Pair => (count != 2).then(|| {
            format!(
                "{} needs two operands{}, got {got}",
                def.label,
                pair_operand_hint(def.groups)
            )
        }),
        Arity::OneOrPair => (count != 1 && count != 2)
            .then(|| format!("{} needs one or two operands, got {got}", def.label)),
        Arity::Own => None,
    }
}

/// The registry facts as `{ kind: { label, operands, groups } }`, for the
/// vitest that pins this table to the TypeScript registry.
pub(crate) fn constraint_registry_json() -> String {
    let mut out = Map::new();
    for kind in KINDS {
        let Some(def) = constraint_def(kind) else {
            continue;
        };
        out.insert(
            kind.to_string(),
            json!({
                "label": def.label,
                "operands": def.operands.word(),
                "groups": entity_kind_groups(kind).unwrap_or(&[]),
            }),
        );
    }
    Value::Object(out).to_string()
}
