//! JSON codec for the trim cut query and the extend query
//! (`sketch_cuts_bytes`).
//!
//! Input: `{version, curves: [[eid, curve], ...], target: eid}`, each curve a
//! `kind`-tagged record in the field names of the topology payload (the TS
//! `enrichSketchEntity` shape; a point is `{kind: "point", x, y}`). Output:
//! `{version, cuts: [{param, x, y, by}]}`, sorted along the target, where `by`
//! names the cutting entity and is null for the target's own crossing.
//!
//! An `op: "extend"` payload adds `end: "start" | "end"` and answers
//! `{version, hit: {x, y, param, by} | null}`: the first boundary on the
//! target's own continuation from that end (`extension_hit`). `op` absent is
//! the cut query, so the older callers keep their shape.
//!
//! JSON like the topology boundary, not the flat byte codec: the payload is a
//! variable mix of kinds, and the call happens on a hover, not per solve frame.
//! The `version` field is checked on both sides, so a stale js/wasm pairing
//! fails loudly instead of misreading a reply.

use serde::Deserialize;
use serde_json::{json, Value};

use geom_core::fit_spline::FitSpline;
use geom_core::sketch_cuts::{entity_cuts, extension_hit, CutCurve, End};
use geom_core::Vec2;

use crate::topology::codec::MAX_ENTITIES;

/// The wire version both sides check. Bump on any change of either shape;
/// the TS facade carries the same number (`SKETCH_CUTS_VERSION`).
pub const SKETCH_CUTS_VERSION: u64 = 2;

#[derive(Deserialize, Default, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Op {
    #[default]
    Cut,
    Extend,
}

#[derive(Deserialize)]
struct Payload {
    version: u64,
    curves: Vec<(String, RawCurve)>,
    target: String,
    #[serde(default)]
    op: Op,
    #[serde(default)]
    end: Option<String>,
}

/// One curve on the wire. Fields the query does not read (`construction`, an
/// arc's derived `start`/`end`) are ignored.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum RawCurve {
    Line {
        start: Vec2,
        end: Vec2,
    },
    Arc {
        center: Vec2,
        radius: f64,
        angle_start: f64,
        angle_end: f64,
    },
    Circle {
        center: Vec2,
        radius: f64,
    },
    Ellipse {
        center: Vec2,
        a: f64,
        b: f64,
        theta: f64,
    },
    Spline {
        start: Vec2,
        c1: Vec2,
        c2: Vec2,
        end: Vec2,
    },
    FitSpline {
        points: Vec<Vec2>,
        #[serde(default)]
        handle_start: Option<Vec2>,
        #[serde(default)]
        handle_end: Option<Vec2>,
    },
    Point {
        x: f64,
        y: f64,
    },
}

impl RawCurve {
    /// Every float the record carries, for the non-finite gate.
    fn floats(&self) -> Vec<f64> {
        match self {
            RawCurve::Line { start, end } => vec![start[0], start[1], end[0], end[1]],
            RawCurve::Arc {
                center,
                radius,
                angle_start,
                angle_end,
            } => vec![center[0], center[1], *radius, *angle_start, *angle_end],
            RawCurve::Circle { center, radius } => vec![center[0], center[1], *radius],
            RawCurve::Ellipse {
                center,
                a,
                b,
                theta,
            } => vec![center[0], center[1], *a, *b, *theta],
            RawCurve::Spline { start, c1, c2, end } => [start, c1, c2, end]
                .into_iter()
                .flat_map(|p| p.iter().copied())
                .collect(),
            RawCurve::FitSpline {
                points,
                handle_start,
                handle_end,
            } => points
                .iter()
                .chain(handle_start.iter())
                .chain(handle_end.iter())
                .flat_map(|p| p.iter().copied())
                .collect(),
            RawCurve::Point { x, y } => vec![*x, *y],
        }
    }

    /// The query's curve, or `None` for a fit spline whose points cannot be
    /// interpolated: the area builder refuses that sketch with its own message,
    /// and a curve that does not exist cuts nothing.
    fn into_cut_curve(self) -> Option<CutCurve> {
        Some(match self {
            RawCurve::Line { start, end } => CutCurve::Line { p0: start, p1: end },
            RawCurve::Arc {
                center,
                radius,
                angle_start,
                angle_end,
            } => CutCurve::Arc {
                c: center,
                r: radius,
                a0: angle_start,
                a1: angle_end,
            },
            RawCurve::Circle { center, radius } => CutCurve::Circle {
                c: center,
                r: radius,
            },
            RawCurve::Ellipse {
                center,
                a,
                b,
                theta,
            } => CutCurve::Ellipse {
                c: center,
                a,
                b,
                theta,
            },
            RawCurve::Spline { start, c1, c2, end } => CutCurve::Bezier {
                p0: start,
                c1,
                c2,
                p3: end,
            },
            RawCurve::FitSpline {
                points,
                handle_start,
                handle_end,
            } => CutCurve::FitSpline(FitSpline::new(&points, handle_start, handle_end).ok()?),
            RawCurve::Point { x, y } => CutCurve::Point { p: [x, y] },
        })
    }
}

/// Decode the payload, run the query, encode the reply. Errors are host bugs
/// (a malformed or stale payload) and come back as plain messages.
pub fn sketch_cuts_bytes(input: &[u8]) -> Result<Vec<u8>, String> {
    let payload: Payload =
        serde_json::from_slice(input).map_err(|e| format!("invalid JSON: {e}"))?;
    if payload.version != SKETCH_CUTS_VERSION {
        return Err(format!(
            "wire version {} but this build speaks {SKETCH_CUTS_VERSION} (rebuild with `just wasm`)",
            payload.version
        ));
    }
    if payload.curves.len() > MAX_ENTITIES {
        return Err(format!("more than {MAX_ENTITIES} curves"));
    }
    let mut ids: Vec<String> = Vec::with_capacity(payload.curves.len());
    let mut curves: Vec<CutCurve> = Vec::with_capacity(payload.curves.len());
    for (eid, raw) in payload.curves {
        if raw.floats().iter().any(|v| !v.is_finite()) {
            return Err(format!("non-finite value from entity '{eid}'"));
        }
        if let Some(curve) = raw.into_cut_curve() {
            ids.push(eid);
            curves.push(curve);
        }
    }
    let Some(target) = ids.iter().position(|id| *id == payload.target) else {
        return Err(format!("unknown target entity '{}'", payload.target));
    };
    let reply = match payload.op {
        Op::Cut => {
            let cuts: Vec<Value> = entity_cuts(&curves, target)
                .into_iter()
                .map(|cut| {
                    let by = if cut.by == target {
                        Value::Null
                    } else {
                        Value::String(ids[cut.by].clone())
                    };
                    json!({"param": cut.param, "x": cut.point[0], "y": cut.point[1], "by": by})
                })
                .collect();
            json!({"version": SKETCH_CUTS_VERSION, "cuts": cuts})
        }
        Op::Extend => {
            let end = match payload.end.as_deref() {
                Some("start") => End::Start,
                Some("end") => End::End,
                other => {
                    return Err(format!(
                        "unknown extension end {other:?}: expected \"start\" or \"end\""
                    ))
                }
            };
            let hit = extension_hit(&curves, target, end).map(|hit| {
                json!({
                    "param": hit.param,
                    "x": hit.point[0],
                    "y": hit.point[1],
                    "by": ids[hit.by],
                })
            });
            json!({"version": SKETCH_CUTS_VERSION, "hit": hit})
        }
    };
    serde_json::to_vec(&reply).map_err(|e| format!("encode error: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(payload: Value) -> Result<Value, String> {
        let out = sketch_cuts_bytes(&serde_json::to_vec(&payload).unwrap())?;
        Ok(serde_json::from_slice(&out).unwrap())
    }

    #[test]
    fn a_line_crossed_by_a_construction_line_and_a_point_round_trips() {
        let reply = run(json!({
            "version": SKETCH_CUTS_VERSION,
            "target": "bottom",
            "curves": [
                ["bottom", {"kind": "line", "start": [0.0, 0.0], "end": [10.0, 0.0]}],
                ["diag", {"kind": "line", "start": [0.0, -4.0], "end": [6.0, 8.0],
                          "construction": true}],
                ["p", {"kind": "point", "x": 7.0, "y": 0.0}],
            ],
        }))
        .unwrap();
        assert_eq!(reply["version"], json!(SKETCH_CUTS_VERSION));
        let cuts = reply["cuts"].as_array().unwrap();
        assert_eq!(cuts.len(), 2, "{reply}");
        assert_eq!(cuts[0]["by"], json!("diag"));
        assert!((cuts[0]["x"].as_f64().unwrap() - 2.0).abs() < 1e-12);
        assert!((cuts[0]["param"].as_f64().unwrap() - 0.2).abs() < 1e-12);
        assert_eq!(cuts[1]["by"], json!("p"));
    }

    #[test]
    fn a_self_crossing_is_reported_with_a_null_cutter() {
        let reply = run(json!({
            "version": SKETCH_CUTS_VERSION,
            "target": "s",
            "curves": [["s", {"kind": "spline", "start": [0.0, 0.0], "c1": [4.0, 4.0],
                              "c2": [-2.0, 4.0], "end": [2.0, 0.0]}]],
        }))
        .unwrap();
        let cuts = reply["cuts"].as_array().unwrap();
        assert_eq!(cuts.len(), 2, "{reply}");
        assert!(cuts.iter().all(|c| c["by"].is_null()));
    }

    #[test]
    fn a_stale_version_an_unknown_target_and_garbage_are_refused() {
        let line = json!(["l", {"kind": "line", "start": [0.0, 0.0], "end": [1.0, 0.0]}]);
        let stale = run(json!({"version": 0, "target": "l", "curves": [line.clone()]}));
        assert!(stale.unwrap_err().contains("wire version"));
        let unknown = run(json!({"version": SKETCH_CUTS_VERSION, "target": "x",
                                 "curves": [line]}));
        assert!(unknown.unwrap_err().contains("unknown target"));
        assert!(sketch_cuts_bytes(b"not json")
            .unwrap_err()
            .contains("invalid JSON"));
    }

    #[test]
    fn an_extend_payload_reports_the_first_boundary_as_a_hit() {
        let reply = run(json!({
            "version": SKETCH_CUTS_VERSION,
            "op": "extend",
            "target": "l",
            "end": "end",
            "curves": [
                ["l", {"kind": "line", "start": [0.0, 0.0], "end": [5.0, 0.0]}],
                ["wall", {"kind": "line", "start": [8.0, -1.0], "end": [8.0, 1.0],
                          "construction": true}],
            ],
        }))
        .unwrap();
        let hit = &reply["hit"];
        assert_eq!(hit["by"], json!("wall"));
        assert!((hit["x"].as_f64().unwrap() - 8.0).abs() < 1e-12);
        assert!((hit["y"].as_f64().unwrap()).abs() < 1e-12);
        assert!((hit["param"].as_f64().unwrap() - 1.6).abs() < 1e-12);
    }

    #[test]
    fn an_extend_payload_with_no_boundary_reports_a_null_hit() {
        let reply = run(json!({
            "version": SKETCH_CUTS_VERSION,
            "op": "extend",
            "target": "l",
            "end": "start",
            "curves": [["l", {"kind": "line", "start": [0.0, 0.0], "end": [5.0, 0.0]}]],
        }))
        .unwrap();
        assert!(reply["hit"].is_null(), "{reply}");
    }

    #[test]
    fn an_extend_payload_needs_a_known_end_and_a_line_or_arc_target() {
        let line = json!(["l", {"kind": "line", "start": [0.0, 0.0], "end": [5.0, 0.0]}]);
        let bad = run(
            json!({"version": SKETCH_CUTS_VERSION, "op": "extend", "target": "l",
                             "end": "middle", "curves": [line.clone()]}),
        );
        assert!(bad.unwrap_err().contains("unknown extension end"));
        let circle = run(json!({"version": SKETCH_CUTS_VERSION, "op": "extend", "target": "c",
                                "end": "end",
                                "curves": [["c", {"kind": "circle", "center": [0.0, 0.0], "radius": 5.0}]]}))
        .unwrap();
        assert!(circle["hit"].is_null(), "{circle}");
    }

    #[test]
    fn a_degenerate_fit_spline_cuts_nothing_and_does_not_fail_the_query() {
        let reply = run(json!({
            "version": SKETCH_CUTS_VERSION,
            "target": "l",
            "curves": [
                ["l", {"kind": "line", "start": [0.0, 0.0], "end": [10.0, 0.0]}],
                ["f", {"kind": "fit_spline", "points": [[5.0, -1.0], [5.0, -1.0]]}],
            ],
        }))
        .unwrap();
        assert!(reply["cuts"].as_array().unwrap().is_empty());
    }
}
