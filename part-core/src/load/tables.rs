//! The load gate's shared vocabulary: vertex keys, entity point sets, the
//! constraint kind tables, derived member ids, the thread table and the array
//! count rules. Ported from the TypeScript modules the old loader imported.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::Value;

use super::checks::{js_json, js_number, MAX_ARRAY_CELLS};
const VERTEX_POINT_KEYS: [&str; 10] = [
    "start", "end", "center", "xy", "major1", "major2", "minor1", "minor2", "c1", "c2",
];

const MAX_FIT_POINT_KEY: u32 = 62;

/// True when `key` names a vertex point: a fixed key or an interior `fit<k>`.
pub(crate) fn is_vertex_point_key(key: &str) -> bool {
    if VERTEX_POINT_KEYS.contains(&key) {
        return true;
    }
    // The canonical spelling only: mathjs-free TypeScript tested `^fit(1|2|...)$`,
    // so `fit01`, `fit001` and `fit+1` are not point keys.
    match key.strip_prefix("fit") {
        Some(index) => match index.parse::<u32>() {
            Ok(number) => (1..=MAX_FIT_POINT_KEY).contains(&number) && number.to_string() == index,
            Err(_) => false,
        },
        None => false,
    }
}

fn vertex_point_key_suffixes() -> Vec<String> {
    let mut keys = VERTEX_POINT_KEYS
        .iter()
        .map(|key| (*key).to_string())
        .collect::<Vec<_>>();
    for index in 1..=MAX_FIT_POINT_KEY {
        keys.push(format!("fit{index}"));
    }
    keys
}

/// A resolved constraint/query ref: the entity and, for a sub-point, its key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Resolved {
    pub entity: String,
    pub point: Option<String>,
}

/// Parse a ref against a sketch's entity ids: whole-entity membership wins, and
/// a suffix split needs a known entity.
pub(crate) fn resolve_vertex_ref(known: &BTreeSet<String>, reference: &Value) -> Option<Resolved> {
    match reference {
        Value::Object(map) => {
            let entity = map.get("entity")?.as_str()?;
            if !known.contains(entity) {
                return None;
            }
            match map.get("point") {
                None | Some(Value::Null) => Some(Resolved {
                    entity: entity.to_string(),
                    point: None,
                }),
                Some(point) => match point.as_str() {
                    Some(key) if is_vertex_point_key(key) => Some(Resolved {
                        entity: entity.to_string(),
                        point: Some(key.to_string()),
                    }),
                    _ => None,
                },
            }
        }
        Value::String(reference) => {
            let bare = reference.strip_prefix('$')?;
            if known.contains(bare) {
                return Some(Resolved {
                    entity: bare.to_string(),
                    point: None,
                });
            }
            let mut best: Option<Resolved> = None;
            for key in vertex_point_key_suffixes() {
                if bare.len() <= key.len() || !bare.ends_with(&key) {
                    continue;
                }
                let entity = &bare[..bare.len() - key.len()];
                if !known.contains(entity) {
                    continue;
                }
                let longer = best
                    .as_ref()
                    .is_none_or(|current| entity.len() > current.entity.len());
                if longer {
                    best = Some(Resolved {
                        entity: entity.to_string(),
                        point: Some(key),
                    });
                }
            }
            best
        }
        _ => None,
    }
}

/// The point count of a fit-spline block of `n_params` scalars, when it is one
/// (`2 N + 2 h` with `N >= 2`).
fn fit_spline_point_count(n_params: usize, handles: Option<&str>) -> Option<usize> {
    let handle_count = match handles {
        Some("both") => 2,
        Some("start") | Some("end") => 1,
        _ => 0,
    };
    if n_params < 2 * handle_count {
        return None;
    }
    let remaining = n_params - 2 * handle_count;
    if remaining < 4 || remaining % 2 != 0 {
        return None;
    }
    Some(remaining / 2)
}

/// The point keys a constraint or a foreign-vertex projection may name on an
/// entity of `kind`.
pub(crate) fn entity_point_keys(
    kind: &str,
    n_params: Option<usize>,
    handles: Option<&str>,
) -> Option<BTreeSet<String>> {
    let fixed: &[&str] = match kind {
        "fit_spline" => {
            let points = fit_spline_point_count(n_params?, handles)?;
            let mut keys = BTreeSet::new();
            keys.insert("start".to_string());
            for index in 1..points.saturating_sub(1) {
                keys.insert(format!("fit{index}"));
            }
            keys.insert("end".to_string());
            if matches!(handles, Some("start") | Some("both")) {
                keys.insert("c1".to_string());
            }
            if matches!(handles, Some("end") | Some("both")) {
                keys.insert("c2".to_string());
            }
            return Some(keys);
        }
        "line" => &["start", "end"],
        "circle" => &["center"],
        "arc" => &["center", "start", "end"],
        "ellipse" => &["center", "major1", "major2", "minor1", "minor2"],
        "spline" => &["start", "c1", "c2", "end"],
        "point" => &["xy"],
        _ => return None,
    };
    Some(fixed.iter().map(|key| (*key).to_string()).collect())
}

/// True for the kinds a `line_distance` treats as a point on its first operand.
pub(crate) fn is_point_like_entity_kind(kind: Option<&str>) -> bool {
    matches!(kind, Some("point" | "circle" | "arc" | "ellipse"))
}

/// The constraint kinds the sketch lowering can read: the solver's wire table
/// plus the sugar kinds a lowering expands.
pub(crate) fn is_document_constraint_kind(kind: &str) -> bool {
    matches!(
        kind,
        "horizontal"
            | "vertical"
            | "length"
            | "radius"
            | "diameter"
            | "line_distance"
            | "coincident"
            | "normal"
            | "parallel"
            | "angle"
            | "tangent"
            | "equal_length"
            | "point_distance"
            | "midpoint"
            | "concentric"
            | "fixed"
            | "radius_difference"
            | "point_distance_x"
            | "point_distance_y"
            | "group"
            | "colinear"
            | "projection"
            | "ngon"
            | "dock"
    )
}

pub(crate) fn is_drivable_constraint_kind(kind: &str) -> bool {
    matches!(
        kind,
        "length"
            | "radius"
            | "diameter"
            | "point_distance"
            | "point_distance_x"
            | "point_distance_y"
            | "line_distance"
            | "angle"
    )
}

/// The registry's dimensional category: the constraint kinds that carry a
/// numeric value. Only these may be named; the drivable subset may be driven.
pub(crate) fn is_dimension_constraint_kind(kind: &str) -> bool {
    matches!(
        kind,
        "length"
            | "radius"
            | "diameter"
            | "point_distance"
            | "point_distance_x"
            | "point_distance_y"
            | "line_distance"
            | "angle"
            | "radius_difference"
    )
}

pub(crate) fn is_holdable_constraint_kind(kind: &str) -> bool {
    matches!(
        kind,
        "horizontal"
            | "vertical"
            | "coincident"
            | "concentric"
            | "equal_length"
            | "parallel"
            | "normal"
            | "tangent"
            | "midpoint"
            | "fixed"
            | "colinear"
    )
}

/// The hex (or, for a token with no hex characters, the alphanumeric) body of a
/// construction token, used only to spell a derived member id.
fn token_hex(token: &str) -> String {
    let part = token
        .strip_prefix("u|")
        .or_else(|| token.strip_prefix("@u|"))
        .unwrap_or(token);
    let hex = part
        .to_lowercase()
        .chars()
        .filter(|ch| ch.is_ascii_hexdigit())
        .collect::<String>();
    if !hex.is_empty() {
        return hex;
    }
    part.to_lowercase()
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .collect()
}

const MEMBER_ID_HEX: usize = 8;

/// Stable member ids for `tokens`: `<cid>.<first 8 hex>`, lengthened by four hex
/// characters at a time until every id in this constraint is unique.
pub(crate) fn derive_member_ids(
    constraint_id: &str,
    tokens: &[String],
) -> BTreeMap<String, String> {
    let sorted: Vec<String> = {
        let set: BTreeSet<String> = tokens.iter().cloned().collect();
        set.into_iter().collect()
    };
    let hex = sorted
        .iter()
        .map(|token| (token.clone(), token_hex(token)))
        .collect::<BTreeMap<_, _>>();
    let mut widths = sorted
        .iter()
        .map(|token| (token.clone(), MEMBER_ID_HEX))
        .collect::<BTreeMap<_, _>>();
    for _ in 0..=16 {
        let ids = sorted
            .iter()
            .map(|token| {
                let body = &hex[token];
                let width = widths[token].min(body.len());
                (token.clone(), format!("{constraint_id}.{}", &body[..width]))
            })
            .collect::<BTreeMap<_, _>>();
        let mut groups: BTreeMap<&String, Vec<&String>> = BTreeMap::new();
        for token in &sorted {
            groups.entry(&ids[token]).or_default().push(token);
        }
        let collisions = groups
            .values()
            .filter(|group| group.len() > 1)
            .collect::<Vec<_>>();
        if collisions.is_empty() {
            return ids;
        }
        for group in collisions {
            for token in group {
                *widths.get_mut(*token).expect("a known token") += 4;
            }
        }
        let past_the_end = sorted
            .iter()
            .all(|token| widths[token] > hex[token].len() + 16);
        if past_the_end {
            break;
        }
    }
    sorted
        .iter()
        .enumerate()
        .map(|(index, token)| {
            (
                token.clone(),
                format!("{constraint_id}.{}.{index}", hex[token]),
            )
        })
        .collect()
}

/// `parseAncestry`'s type restriction, for the one question the loader asks of
/// a projection source: does it name a face?
fn ancestry_type_restriction(source: &str) -> Option<String> {
    let rest = source.strip_prefix('?')?;
    let semi = rest.find(';')?;
    let lengths_hex = &rest[..semi];
    let rest = &rest[semi + 1..];
    let mut lengths = Vec::new();
    for field in lengths_hex.split(',') {
        if field.is_empty() || !field.chars().all(|ch| ch.is_ascii_hexdigit()) {
            return None;
        }
        lengths.push(usize::from_str_radix(field, 16).ok()?);
    }
    let tail = if lengths.len() == 1 && lengths[0] == 0 {
        rest
    } else {
        let mut pos = 0usize;
        for length in lengths {
            if length == 0 || pos + length > rest.len() {
                return None;
            }
            pos += length;
        }
        &rest[pos..]
    };
    if tail.is_empty() {
        return None;
    }
    if let Some(after) = tail.strip_prefix(':') {
        let type_part = match after.find('@') {
            Some(at) => &after[..at],
            None => after,
        };
        return if type_part.is_empty() {
            None
        } else {
            Some(type_part.to_string())
        };
    }
    if tail.starts_with('@') {
        return None;
    }
    None
}

/// True when `source` names a face; a face projection has no target and derives
/// its members instead of holding one entity.
pub(crate) fn is_face_projection_source(source: &str) -> bool {
    match ancestry_type_restriction(source) {
        Some(restriction) => matches!(
            restriction.as_str(),
            "flatface" | "cylinderface" | "coneface" | "sphereface" | "torusface" | "face"
        ),
        None => false,
    }
}

/// One standard thread's table row.
pub(crate) struct ThreadRow {
    pub nominal: f64,
    pub pitch: f64,
}

/// The entries the loader cross-checks a cosmetic thread against. Unknown
/// designations load; a known one must agree with the table.
pub(crate) fn thread_entry(designation: &str) -> Option<ThreadRow> {
    let row = match designation {
        "M2x0.4" => (2.0, 0.4),
        "M2.5x0.45" => (2.5, 0.45),
        "M3x0.5" => (3.0, 0.5),
        "M4x0.7" => (4.0, 0.7),
        "M5x0.8" => (5.0, 0.8),
        "M6x1" => (6.0, 1.0),
        "M8x1.25" => (8.0, 1.25),
        "M10x1.5" => (10.0, 1.5),
        "M12x1.75" => (12.0, 1.75),
        "1/4-20 UNC" => (6.35, 1.27),
        "5/16-18 UNC" => (7.9375, 1.4111),
        "3/8-16 UNC" => (9.525, 1.5875),
        "1/4-28 UNF" => (6.35, 0.9071),
        "5/16-24 UNF" => (7.9375, 1.0583),
        "3/8-24 UNF" => (9.525, 1.0583),
        _ => return None,
    };
    Some(ThreadRow {
        nominal: row.0,
        pitch: row.1,
    })
}

/// Fold an authored rotating limit into the solver's signed (-180, 180] roll
/// coordinate. A non-finite input yields 0 so a malformed value never lands in
/// the document as NaN.
pub(crate) fn normalize_mate_limit_deg(deg: f64) -> f64 {
    if !deg.is_finite() {
        return 0.0;
    }
    let wrapped = ((deg % 360.0) + 360.0) % 360.0;
    if wrapped > 180.0 {
        wrapped - 360.0
    } else {
        wrapped
    }
}

/// kind -> sub-def key. A kind absent here keeps every param feature-level.
pub(crate) fn feature_def_subkey(kind: &str) -> Option<&'static str> {
    Some(match kind {
        "extrude" => "extrude",
        "revolve" => "revolve",
        "sweep" => "sweep",
        "wrap" => "wrap",
        "fillet" => "fillet",
        "chamfer" => "chamfer",
        "shell" => "shell",
        "boolean" => "boolean",
        "linear_pattern" => "linear_pattern",
        "circular_pattern" => "circular_pattern",
        "curve_pattern" => "curve_pattern",
        "instance_pattern" => "instance_pattern",
        "derive_part" => "derive_part",
        "delete_body" => "delete_body",
        "hole" => "hole",
        "transform" => "transform",
        "mirror" => "mirror",
        "split" => "split",
        "variable" => "variable",
        "helix" => "helix",
        "plane" => "definition",
        "sheet_metal_start" => "sheet_metal_start",
        "sheet_edge_flange" => "sheet_edge_flange",
        "sheet_bend" => "sheet_bend",
        _ => return None,
    })
}

/// The refusal one stored skip list earns, or null.
pub(crate) fn skip_problem(skip: &Value) -> Option<String> {
    let Value::Array(entries) = skip else {
        return Some(format!(
            "skip must be a list of instance numbers, got {}",
            js_json(skip)
        ));
    };
    for (index, entry) in entries.iter().enumerate() {
        let at = format!("skip[{index}]");
        match entry {
            Value::Number(_) => {
                let number = entry.as_f64().unwrap_or_default();
                if number.fract() != 0.0 {
                    return Some(format!(
                        "{at} must be a whole instance number, got {}",
                        js_json(entry)
                    ));
                }
                if number == 0.0 {
                    return Some("instance 0 is the original and cannot be skipped".to_string());
                }
            }
            Value::Array(pair) => {
                let integers = pair.len() == 2
                    && pair.iter().all(|part| match part.as_f64() {
                        Some(number) => number.fract() == 0.0,
                        None => false,
                    });
                if !integers {
                    return Some(format!(
                        "{at} must be an integer or a [column, row] pair of integers, got {}",
                        js_json(entry)
                    ));
                }
                let first = pair[0].as_f64().unwrap_or_default();
                let second = pair[1].as_f64().unwrap_or_default();
                if first == 0.0 && second == 0.0 {
                    return Some("instance 0:0 is the original and cannot be skipped".to_string());
                }
            }
            other => {
                return Some(format!(
                    "{at} must be an integer or a [column, row] pair of integers, got {}",
                    js_json(other)
                ))
            }
        }
    }
    None
}

/// The refusal a two-count grid earns, or null. Only literal counts are judged;
/// an expression is checked after it resolves.
pub(crate) fn array_cells_problem(x: Option<f64>, y: Option<f64>) -> Option<String> {
    let (x, y) = (x?, y?);
    let cells = x * y;
    if cells <= MAX_ARRAY_CELLS as f64 {
        return None;
    }
    Some(format!(
        "count x count_2 is {}, the limit is {MAX_ARRAY_CELLS}",
        js_number(cells)
    ))
}

#[cfg(test)]
mod tests {
    use super::is_vertex_point_key;

    #[test]
    fn only_the_canonical_fit_point_spelling_is_a_point() {
        for key in [
            "fit1", "fit9", "fit62", "start", "end", "center", "xy", "major1",
        ] {
            assert!(is_vertex_point_key(key), "{key} is a point key");
        }
        for key in [
            "fit0", "fit01", "fit001", "fit+1", "fit63", "fit", "fit1x", "c1x",
        ] {
            assert!(!is_vertex_point_key(key), "{key} is not a point key");
        }
    }
}
