//! The draw-tool sugar: `add_rect`, `add_center_rect`, `add_ngon` and
//! `add_three_point_arc` (the offset lives in `offset.rs`).
//!
//! A port of `utils/yamlMutations/sketchSugar.ts`. Each reducer writes its
//! entities and then authors the shape's constraints through `add_constraint`,
//! in the TypeScript call order, so the minted ids are drawn in the same
//! sequence. A refused draw is a warning and no write, as the applier printed
//! it; the host prints the warnings. The rectangle and arc math is duplicated
//! from `geometry/rectGeometry.ts` and `geometry/arcFromPoints.ts`, which stay
//! for the draw tool and the session's `vertexKeys` reply.

use serde_json::{json, Map, Value};

use doc_core::refusal::Refusal;

use crate::mutations::defs::rounded;
use crate::mutations::round_stored;

use super::add_constraint::{add_constraint, parse_target, warn, AddEnv, ConstraintAdd, Warnings};
use super::copy_math::{js_hypot, MAX_SKETCH_ENTITIES};
use super::ids::{fresh_entity_ids, mint_entity_id, unique_constraint_id};
use super::inferred_points::{constraint_list, entity_list};
use super::{find_sketch, find_sketch_mut, materialize};

/// The draw tool's "same point" tolerance (`geometry/snapTolerance.ts`).
const SNAP_EPS: f64 = 1e-6;

type Point = [f64; 2];

/// JavaScript's `\s`: the Unicode spaces plus the BOM, without U+0085, which
/// `char::is_whitespace` counts and the regex does not.
fn js_space(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | ' ' | '\u{A0}' | '\u{1680}' | '\u{2000}'
            ..='\u{200A}'
                | '\u{2028}'
                | '\u{2029}'
                | '\u{202F}'
                | '\u{205F}'
                | '\u{3000}'
                | '\u{FEFF}'
    )
}

/// A whole count as JavaScript's template literal writes it: plain digits
/// below 1e21, the exponent form at and above it.
fn js_count(value: f64) -> String {
    if value < 1e21 {
        format!("{value:.0}")
    } else {
        let exponent = value.log10().floor() as i32;
        let mantissa = value / 10f64.powi(exponent);
        format!("{mantissa}e+{exponent}")
    }
}

/// `_authoredEntityIds`: the author-supplied id block, or None after a warning
/// when it is the wrong length, holds an empty, unsafe or repeated id, or
/// carries an id the sketch already uses for an entity or a constraint.
fn authored_entity_ids(
    doc: &Value,
    feature_id: &str,
    ids: &[String],
    expected: f64,
    what: &str,
    warnings: &mut Warnings,
) -> Option<Vec<String>> {
    if ids.len() as f64 != expected {
        warn(
            warnings,
            format!("{what}: entityIds must hold {} ids", js_count(expected)),
            json!({ "got": ids.len() }),
        );
        return None;
    }
    if ids.iter().any(String::is_empty) {
        warn(
            warnings,
            format!("{what}: entityIds must be non-empty strings"),
            json!({ "ids": ids }),
        );
        return None;
    }
    // `@sk/<id>` splits on `/` and `entity:sk:<id>` on `:`; whitespace breaks both.
    if ids
        .iter()
        .any(|id| id.chars().any(|c| c == '/' || c == ':' || js_space(c)))
    {
        warn(
            warnings,
            format!("{what}: entityIds must be ref-safe (no \"/\", \":\" or whitespace)"),
            json!({ "ids": ids }),
        );
        return None;
    }
    let repeats = ids
        .iter()
        .enumerate()
        .any(|(index, id)| ids[..index].contains(id));
    if repeats {
        warn(
            warnings,
            format!("{what}: entityIds must not repeat an id"),
            json!({ "ids": ids }),
        );
        return None;
    }
    // Entity and constraint ids share one reference namespace.
    let feature = find_sketch(doc, feature_id);
    let row_ids = |rows: &[Value]| -> Vec<String> {
        rows.iter()
            .filter_map(|row| row.get("id").and_then(Value::as_str))
            .map(str::to_string)
            .collect()
    };
    let existing = feature.map(|f| row_ids(entity_list(f))).unwrap_or_default();
    let constraints = feature
        .map(|f| row_ids(constraint_list(f)))
        .unwrap_or_default();
    if let Some(taken) = ids
        .iter()
        .find(|id| existing.contains(id) || constraints.contains(id))
    {
        warn(
            warnings,
            format!("{what}: entity id already exists in the sketch"),
            json!({ "id": taken }),
        );
        return None;
    }
    Some(ids.to_vec())
}

/// The id block the caller authored, checked, or the minted path (`Ok(None)`);
/// `Err(())` is a refused block, already warned.
fn checked_ids(
    doc: &Value,
    feature_id: &str,
    ids: Option<&[String]>,
    expected: f64,
    what: &str,
    warnings: &mut Warnings,
) -> Result<Option<Vec<String>>, ()> {
    match ids {
        None => Ok(None),
        Some(ids) => authored_entity_ids(doc, feature_id, ids, expected, what, warnings)
            .map(Some)
            .ok_or(()),
    }
}

/// Push one entity row and its rounded params block. A construction add marks
/// every row the tool writes, helpers included.
fn push_entity(
    feature: &mut Map<String, Value>,
    mut row: Value,
    id: &str,
    params: &[f64],
    construction: bool,
) {
    if construction {
        if let Some(object) = row.as_object_mut() {
            object.insert("construction".to_string(), Value::Bool(true));
        }
    }
    if let Some(entities) = feature.get_mut("entities").and_then(Value::as_array_mut) {
        entities.push(row);
    }
    let stored: Vec<Value> = params.iter().map(|value| rounded(*value)).collect();
    if let Some(initial) = feature.get_mut("initial").and_then(Value::as_object_mut) {
        initial.insert(id.to_string(), Value::Array(stored));
    }
}

fn constrain(
    doc: &mut Value,
    feature_id: &str,
    kind: &str,
    targets: Vec<String>,
    value: Option<f64>,
    env: &mut AddEnv,
) -> Result<(), Refusal> {
    let mut add = ConstraintAdd::plain(kind, targets);
    add.value = value.map(crate::mutations::ConstraintValue::Number);
    add_constraint(doc, feature_id, add, env).map(|_| ())
}

/// A non-empty string, the JavaScript truthiness of an optional ref.
fn present(reference: Option<&str>) -> Option<&str> {
    reference.filter(|text| !text.is_empty())
}

/// `sameSnapVertex`: two refs that pin one point twice. An `entity:` ref is a
/// point-on-curve locus, so two of them on one curve are two statements.
fn same_snap_vertex(a: &str, b: &str) -> bool {
    !a.is_empty() && a == b && !a.starts_with("entity:")
}

/// `_pinSnappedVertices`: a `coincident` from each new vertex to what its click
/// snapped onto, in click order, skipping a second pin on the same vertex.
fn pin_snapped_vertices(
    doc: &mut Value,
    feature_id: &str,
    pins: &[(String, Option<&str>)],
    env: &mut AddEnv,
) -> Result<(), Refusal> {
    let mut pinned: Vec<&str> = Vec::new();
    for (vertex, snap) in pins {
        let Some(snap) = present(*snap) else {
            continue;
        };
        if pinned.iter().any(|done| same_snap_vertex(done, snap)) {
            continue;
        }
        pinned.push(snap);
        constrain(
            doc,
            feature_id,
            "coincident",
            vec![vertex.clone(), snap.to_string()],
            None,
            env,
        )?;
    }
    Ok(())
}

// ─── rectangles ───

/// `isProperRect`: both axes have extent and every corner is finite.
pub(crate) fn is_proper_rect(x0: f64, y0: f64, x1: f64, y1: f64) -> bool {
    [x0, y0, x1, y1].iter().all(|v| v.is_finite()) && x0 != x1 && y0 != y1
}

/// `centerRectCorners`: the click and its mirror through the centre.
pub(crate) fn center_rect_corners(center: Point, corner: Point) -> [f64; 4] {
    let dx = corner[0] - center[0];
    let dy = corner[1] - center[1];
    [
        center[0] - dx,
        center[1] - dy,
        center[0] + dx,
        center[1] + dy,
    ]
}

fn vertex_ref(feature_id: &str, entity: &str, key: &str) -> String {
    format!("vertex:{feature_id}:{entity}:{key}")
}

fn entity_ref(feature_id: &str, entity: &str) -> String {
    format!("entity:{feature_id}:{entity}")
}

/// `_applyRectLines`: four lines from (x0, y0) round to the diagonal, closed by
/// coincidents and held by equal lengths plus one horizontal and one vertical.
#[allow(clippy::too_many_arguments)]
fn rect_lines(
    doc: &mut Value,
    feature_id: &str,
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
    ids: Option<&[String]>,
    construction: bool,
    env: &mut AddEnv,
) -> Result<[String; 4], Refusal> {
    let fid = feature_id;
    let ids: Vec<String> = {
        let Some(feature) = find_sketch_mut(doc, fid) else {
            return Err(Refusal::refused("rect_lines: the sketch vanished"));
        };
        let ids = match ids {
            Some(ids) => ids.to_vec(),
            None => fresh_entity_ids(entity_list(feature), 4, env.mint),
        };
        let lines = [
            [x0, y0, x1, y0],
            [x1, y0, x1, y1],
            [x1, y1, x0, y1],
            [x0, y1, x0, y0],
        ];
        for (id, params) in ids.iter().zip(lines) {
            push_entity(
                feature,
                json!({ "id": id, "kind": "line" }),
                id,
                &params,
                construction,
            );
        }
        ids
    };
    let [la, lb, lc, ld] = [&ids[0], &ids[1], &ids[2], &ids[3]];
    let v = |e: &str, k: &str| vertex_ref(fid, e, k);
    let e = |id: &str| entity_ref(fid, id);
    let steps: [(&str, Vec<String>); 8] = [
        ("coincident", vec![v(la, "end"), v(lb, "start")]),
        ("coincident", vec![v(lb, "end"), v(lc, "start")]),
        ("coincident", vec![v(lc, "end"), v(ld, "start")]),
        ("coincident", vec![v(ld, "end"), v(la, "start")]),
        ("equal_length", vec![e(la), e(lc)]),
        ("equal_length", vec![e(lb), e(ld)]),
        ("horizontal", vec![e(la)]),
        ("vertical", vec![e(lb)]),
    ];
    for (kind, targets) in steps {
        constrain(doc, fid, kind, targets, None, env)?;
    }
    Ok([la.clone(), lb.clone(), lc.clone(), ld.clone()])
}

/// The width and height lengths `dimensions: true` adds on lA and lB.
fn rect_dimensions(
    doc: &mut Value,
    feature_id: &str,
    la: &str,
    lb: &str,
    [x0, y0, x1, y1]: [f64; 4],
    env: &mut AddEnv,
) -> Result<(), Refusal> {
    constrain(
        doc,
        feature_id,
        "length",
        vec![entity_ref(feature_id, la)],
        Some(round_stored((x1 - x0).abs())),
        env,
    )?;
    constrain(
        doc,
        feature_id,
        "length",
        vec![entity_ref(feature_id, lb)],
        Some(round_stored((y1 - y0).abs())),
        env,
    )
}

/// One `add_rect` or `add_center_rect` payload.
pub(crate) struct RectAdd<'a> {
    pub a: Point,
    pub b: Point,
    pub a_ref: Option<&'a str>,
    pub b_ref: Option<&'a str>,
    pub entity_ids: Option<&'a [String]>,
    pub dimensions: bool,
    pub construction: bool,
}

/// `applyAddRect`: `a` is p0 and `b` is p1.
pub(crate) fn add_rect(
    doc: &mut Value,
    feature_id: &str,
    add: &RectAdd,
    env: &mut AddEnv,
) -> Result<(), Refusal> {
    let [x0, y0] = add.a;
    let [x1, y1] = add.b;
    if !is_proper_rect(x0, y0, x1, y1) {
        warn(
            env.warnings,
            "applyAddRect: degenerate rectangle skipped",
            json!({ "p0": add.a, "p1": add.b }),
        );
        return Ok(());
    }
    let Ok(authored) = checked_ids(
        doc,
        feature_id,
        add.entity_ids,
        4.0,
        "applyAddRect",
        env.warnings,
    ) else {
        return Ok(());
    };
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return Ok(());
    };
    materialize(feature, &["entities", "initial", "constraints"]);
    let [la, lb, lc, _] = rect_lines(
        doc,
        feature_id,
        x0,
        y0,
        x1,
        y1,
        authored.as_deref(),
        add.construction,
        env,
    )?;
    // Both corner refs already pin all four DOF; the size would overconstrain.
    if add.dimensions && !(present(add.a_ref).is_some() && present(add.b_ref).is_some()) {
        rect_dimensions(doc, feature_id, &la, &lb, [x0, y0, x1, y1], env)?;
    }
    pin_snapped_vertices(
        doc,
        feature_id,
        &[
            (vertex_ref(feature_id, &la, "start"), add.a_ref),
            (vertex_ref(feature_id, &lc, "start"), add.b_ref),
        ],
        env,
    )
}

/// `applyAddCenterRect`: `a` is the centre and `b` the clicked corner.
pub(crate) fn add_center_rect(
    doc: &mut Value,
    feature_id: &str,
    add: &RectAdd,
    env: &mut AddEnv,
) -> Result<(), Refusal> {
    let [cx, cy] = add.a;
    let corners = center_rect_corners(add.a, add.b);
    let [x0, y0, x1, y1] = corners;
    if !is_proper_rect(x0, y0, x1, y1) {
        warn(
            env.warnings,
            "applyAddCenterRect: degenerate rectangle skipped",
            json!({ "center": add.a, "corner": add.b }),
        );
        return Ok(());
    }
    // Four lines then the centre point.
    let Ok(authored) = checked_ids(
        doc,
        feature_id,
        add.entity_ids,
        5.0,
        "applyAddCenterRect",
        env.warnings,
    ) else {
        return Ok(());
    };
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return Ok(());
    };
    materialize(feature, &["entities", "initial", "constraints"]);
    let lines = authored.as_ref().map(|ids| &ids[..4]);
    let [la, lb, lc, _] = rect_lines(
        doc,
        feature_id,
        x0,
        y0,
        x1,
        y1,
        lines,
        add.construction,
        env,
    )?;

    let point_id = {
        let Some(feature) = find_sketch_mut(doc, feature_id) else {
            return Ok(());
        };
        let given = authored.as_ref().map(|ids| ids[4].as_str());
        let id = mint_entity_id(entity_list(feature), given, env.mint);
        push_entity(
            feature,
            json!({ "id": id, "kind": "point" }),
            &id,
            &[cx, cy],
            add.construction,
        );
        id
    };
    // The centre is the midpoint of ONE diagonal, named by the click: lA:start
    // is the mirrored corner and lC:start the click. A second diagonal would be
    // redundant on the parallelogram the lines already make.
    constrain(
        doc,
        feature_id,
        "midpoint",
        vec![
            vertex_ref(feature_id, &la, "start"),
            vertex_ref(feature_id, &lc, "start"),
            vertex_ref(feature_id, &point_id, "xy"),
        ],
        None,
        env,
    )?;
    if add.dimensions && !(present(add.a_ref).is_some() && present(add.b_ref).is_some()) {
        rect_dimensions(doc, feature_id, &la, &lb, corners, env)?;
    }
    pin_snapped_vertices(
        doc,
        feature_id,
        &[
            (vertex_ref(feature_id, &point_id, "xy"), add.a_ref),
            (vertex_ref(feature_id, &lc, "start"), add.b_ref),
        ],
        env,
    )
}

// ─── n-gon ───

/// One `add_ngon` payload.
pub(crate) struct NgonAdd<'a> {
    pub center: Point,
    pub corner: Point,
    pub sides: f64,
    pub center_ref: Option<&'a str>,
    pub corner_ref: Option<&'a str>,
    pub entity_ids: Option<&'a [String]>,
    pub dimensions: bool,
    pub construction: bool,
}

/// `applyAddNgon`: n lines on the circumcircle through `corner`, a closed
/// coincident chain, the construction circumcircle and one `ngon` row.
pub(crate) fn add_ngon(
    doc: &mut Value,
    feature_id: &str,
    add: &NgonAdd,
    env: &mut AddEnv,
) -> Result<(), Refusal> {
    let [cx, cy] = add.center;
    let [vx, vy] = add.corner;
    if ![cx, cy, vx, vy].iter().all(|v| v.is_finite()) || !add.sides.is_finite() {
        warn(
            env.warnings,
            "applyAddNgon: ignoring non-finite geometry",
            json!({
                "featureId": feature_id,
                "center": add.center,
                "corner": add.corner,
                "sides": add.sides,
            }),
        );
        return Ok(());
    }
    // `Math.max(3, Math.floor(sides))`, finite here.
    let n_float = add.sides.floor().max(3.0);
    let radius = js_hypot(vx - cx, vy - cy);
    if radius <= 0.0 {
        return Ok(());
    }
    // The id count is judged in f64, as the applier compared JavaScript
    // numbers: a huge side count must neither overflow nor wrap to 0.
    let Ok(authored) = checked_ids(
        doc,
        feature_id,
        add.entity_ids,
        n_float + 1.0,
        "applyAddNgon",
        env.warnings,
    ) else {
        return Ok(());
    };
    // The applier spun minting ids for a side count past the solver's entity
    // capacity; the reducer refuses it instead (an authored block already
    // matched the count, so only the minted path can get here).
    if n_float > MAX_SKETCH_ENTITIES as f64 {
        warn(
            env.warnings,
            format!(
                "applyAddNgon: {} sides exceed the sketch entity limit",
                js_count(n_float)
            ),
            json!({ "featureId": feature_id, "sides": add.sides }),
        );
        return Ok(());
    }
    let n = n_float as usize;
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return Ok(());
    };
    materialize(feature, &["entities", "initial", "constraints"]);

    let angle0 = (vy - cy).atan2(vx - cx);
    let line_ids: Vec<String> = match authored.as_ref() {
        Some(ids) => ids[..n].to_vec(),
        None => fresh_entity_ids(entity_list(feature), n, env.mint),
    };
    for (i, id) in line_ids.iter().enumerate() {
        // `angle0 + (i / n) * 2 * Math.PI`, in that operand order.
        let a1 = angle0 + (i as f64 / n_float) * 2.0 * std::f64::consts::PI;
        let a2 = angle0 + ((i + 1) as f64 / n_float) * 2.0 * std::f64::consts::PI;
        let params = [
            cx + radius * a1.cos(),
            cy + radius * a1.sin(),
            cx + radius * a2.cos(),
            cy + radius * a2.sin(),
        ];
        push_entity(
            feature,
            json!({ "id": id, "kind": "line" }),
            id,
            &params,
            add.construction,
        );
    }

    for i in 0..n {
        constrain(
            doc,
            feature_id,
            "coincident",
            vec![
                vertex_ref(feature_id, &line_ids[i], "end"),
                vertex_ref(feature_id, &line_ids[(i + 1) % n], "start"),
            ],
            None,
            env,
        )?;
    }

    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return Ok(());
    };
    let given = authored.as_ref().map(|ids| ids[n].as_str());
    let circle_id = mint_entity_id(entity_list(feature), given, env.mint);
    // The circumcircle is a helper: it stays construction either way.
    push_entity(
        feature,
        json!({ "id": circle_id, "kind": "circle", "construction": true }),
        &circle_id,
        &[cx, cy, radius],
        true,
    );
    // The single regularity row also owns the circle coupling; the solver
    // expands it, so deleting it leaves an editable irregular polygon.
    let cid = unique_constraint_id(constraint_list(feature), "ngon", env.mint);
    let refs = line_ids
        .iter()
        .map(|eid| parse_target(&entity_ref(feature_id, eid), feature_id).map(Value::from))
        .collect::<Result<Vec<_>, _>>()?;
    let circle = parse_target(&entity_ref(feature_id, &circle_id), feature_id)?;
    if let Some(constraints) = feature.get_mut("constraints").and_then(Value::as_array_mut) {
        constraints.push(json!({
            "id": cid,
            "kind": "ngon",
            "refs": refs,
            "circle": circle,
        }));
    }

    pin_snapped_vertices(
        doc,
        feature_id,
        &[
            (vertex_ref(feature_id, &circle_id, "center"), add.center_ref),
            (
                vertex_ref(feature_id, &line_ids[0], "start"),
                add.corner_ref,
            ),
        ],
        env,
    )?;

    // A pinned corner already fixes scale and rotation.
    if add.dimensions && present(add.corner_ref).is_none() {
        constrain(
            doc,
            feature_id,
            "radius",
            vec![entity_ref(feature_id, &circle_id)],
            Some(round_stored(radius)),
            env,
        )?;
        constrain(
            doc,
            feature_id,
            "horizontal",
            vec![entity_ref(feature_id, &line_ids[0])],
            None,
            env,
        )?;
    }
    Ok(())
}

// ─── three-point arc ───

/// `circumcircle`: centre and radius through three points, None when they are
/// collinear.
pub(crate) fn circumcircle(p1: Point, p2: Point, p3: Point) -> Option<(f64, f64, f64)> {
    let [ax, ay] = p1;
    let [bx, by] = p2;
    let [cx, cy] = p3;
    let d = 2.0 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
    if d.abs() < 1e-10 {
        return None;
    }
    let ux = ((ax * ax + ay * ay) * (by - cy)
        + (bx * bx + by * by) * (cy - ay)
        + (cx * cx + cy * cy) * (ay - by))
        / d;
    let uy = ((ax * ax + ay * ay) * (cx - bx)
        + (bx * bx + by * by) * (ax - cx)
        + (cx * cx + cy * cy) * (bx - ax))
        / d;
    let r = js_hypot(ax - ux, ay - uy);
    Some((ux, uy, r))
}

/// `arcEndpointOrder`: the stored CCW angle pair and whether the given start
/// became the stored `start` vertex.
pub(crate) fn arc_endpoint_order(
    cx: f64,
    cy: f64,
    start: Point,
    end: Point,
    through: Point,
) -> ([f64; 2], bool) {
    let to_deg = |a: f64| a * (180.0 / std::f64::consts::PI);
    let norm = |a: f64| ((a % 360.0) + 360.0) % 360.0;
    let a_start = to_deg((start[1] - cy).atan2(start[0] - cx));
    let a_end = to_deg((end[1] - cy).atan2(end[0] - cx));
    let a_through = to_deg((through[1] - cy).atan2(through[0] - cx));
    let (s, e, rp) = (norm(a_start), norm(a_end), norm(a_through));
    let span_ccw = ((e - s) + 360.0) % 360.0;
    if ((rp - s) + 360.0) % 360.0 < span_ccw {
        ([a_start, a_end], true)
    } else {
        ([a_end, a_start], false)
    }
}

/// One `add_three_point_arc` payload.
pub(crate) struct ThreePointArcAdd<'a> {
    pub start: Point,
    pub through: Point,
    pub end: Point,
    pub start_ref: Option<&'a str>,
    pub end_ref: Option<&'a str>,
    pub entity_id: Option<&'a str>,
    pub construction: bool,
}

/// `applyAddThreePointArc`.
pub(crate) fn add_three_point_arc(
    doc: &mut Value,
    feature_id: &str,
    add: &ThreePointArcAdd,
    env: &mut AddEnv,
) -> Result<(), Refusal> {
    let (start, through, end) = (add.start, add.through, add.end);
    let points = [start[0], start[1], through[0], through[1], end[0], end[1]];
    if !points.iter().all(|v| v.is_finite()) {
        warn(
            env.warnings,
            "applyAddThreePointArc: ignoring non-finite points",
            json!({ "featureId": feature_id, "start": start, "through": through, "end": end }),
        );
        return Ok(());
    }
    let coincide = |a: Point, b: Point| js_hypot(a[0] - b[0], a[1] - b[1]) <= SNAP_EPS;
    let coincidence = if coincide(start, end) {
        Some("start and end")
    } else if coincide(start, through) {
        Some("start and through")
    } else if coincide(through, end) {
        Some("through and end")
    } else {
        None
    };
    if let Some(pair) = coincidence {
        let advice = if pair == "start and end" {
            "use a circle"
        } else {
            "an arc needs three distinct points"
        };
        warn(
            env.warnings,
            format!("applyAddThreePointArc: {pair} coincide; {advice}"),
            json!({ "start": start, "through": through, "end": end }),
        );
        return Ok(());
    }
    let Some((ccx, ccy, r)) = circumcircle(start, end, through) else {
        warn(
            env.warnings,
            "applyAddThreePointArc: start, through and end are collinear; an arc needs a bend, use a line",
            json!({ "start": start, "through": through, "end": end }),
        );
        return Ok(());
    };
    let given: Option<Vec<String>> = add.entity_id.map(|id| vec![id.to_string()]);
    let Ok(authored) = checked_ids(
        doc,
        feature_id,
        given.as_deref(),
        1.0,
        "applyAddThreePointArc",
        env.warnings,
    ) else {
        return Ok(());
    };
    let Some(feature) = find_sketch_mut(doc, feature_id) else {
        return Ok(());
    };
    materialize(feature, &["entities", "initial"]);
    // A through point beyond the chord picks the major arc.
    let ([a_start, a_end], starts_at_first) = arc_endpoint_order(ccx, ccy, start, end, through);
    let given = authored.as_ref().map(|ids| ids[0].as_str());
    let arc_id = mint_entity_id(entity_list(feature), given, env.mint);
    push_entity(
        feature,
        json!({ "id": arc_id, "kind": "arc" }),
        &arc_id,
        &[ccx, ccy, r, a_start, a_end],
        add.construction,
    );
    // The given start sits on the stored `end` when the order ran clockwise.
    let (start_key, end_key) = if starts_at_first {
        ("start", "end")
    } else {
        ("end", "start")
    };
    pin_snapped_vertices(
        doc,
        feature_id,
        &[
            (vertex_ref(feature_id, &arc_id, start_key), add.start_ref),
            (vertex_ref(feature_id, &arc_id, end_key), add.end_ref),
        ],
        env,
    )
}
