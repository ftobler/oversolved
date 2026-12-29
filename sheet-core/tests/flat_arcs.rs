//! Open arcs in a flat outline. The facts turn an arc about its own axis, and
//! that axis may point to either side of the sheet, so the turning direction in
//! the flat has to be read through the axis. Every case puts a round end in the
//! middle third of a strip's end edge and compares the flat area with the exact
//! circular segment it adds or removes.

use sheet_core::math::*;
use sheet_core::model::*;
use sheet_core::recognize::flat::loop_area;
use std::f64::consts::PI;

#[allow(dead_code)]
#[path = "common/mod.rs"]
mod common;

/// The three ways the facts may write one and the same arc, and the sampled
/// polyline a freeform edge arrives as.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Written {
    Forward,
    AxisFlippedEndsSwapped,
    AxisFlippedSweepNegative,
    Sampled,
}

const WRITTEN: [Written; 4] = [
    Written::Forward,
    Written::AxisFlippedEndsSwapped,
    Written::AxisFlippedSweepNegative,
    Written::Sampled,
];

const WIDTH: f64 = 30.0;

/// Replace the end edge `edge` of A skin face `face` by line, arc, line. `out`
/// points out of the strip there. Returns the area the arc adds to the face.
fn round_end(
    facts: &mut SheetFacts,
    face: usize,
    edge: usize,
    out: P3,
    bulge: bool,
    sweep: f64,
    written: Written,
) -> f64 {
    let (p0, p1) = (
        facts.edges[edge].curve.start(),
        facts.edges[edge].curve.end(),
    );
    let along = unit(sub(p1, p0));
    let q0 = add(p0, scale(along, WIDTH / 3.0));
    let q1 = add(p0, scale(along, 2.0 * WIDTH / 3.0));
    let toward = if bulge { out } else { scale(out, -1.0) };
    let radius = WIDTH / 3.0 / (2.0 * (sweep / 2.0).sin());
    let middle = scale(add(q0, q1), 0.5);
    let centre = sub(middle, scale(toward, radius * (sweep / 2.0).cos()));
    // The axis about which q0 turns to q1 by way of `toward`.
    let axis = cross(scale(along, -1.0), toward);
    let circle = |axis: P3, p0: P3, p1: P3, sweep: f64| Curve::Circle {
        centre,
        axis,
        radius,
        p0,
        p1,
        sweep,
    };
    let back = scale(axis, -1.0);
    let (arc, swapped) = match written {
        Written::Forward => (circle(axis, q0, q1, sweep), false),
        Written::AxisFlippedEndsSwapped => (circle(back, q1, q0, sweep), true),
        Written::AxisFlippedSweepNegative => (circle(back, q0, q1, -sweep), false),
        Written::Sampled => {
            let radial = sub(q0, centre);
            let side = cross(axis, radial);
            let points = (0..=512)
                .map(|i| {
                    let t = sweep * i as f64 / 512.0;
                    add(centre, add(scale(radial, t.cos()), scale(side, t.sin())))
                })
                .collect();
            (
                Curve::Sampled {
                    points,
                    closed: false,
                },
                false,
            )
        }
    };
    let faces = facts.edges[edge].faces.clone();
    facts.edges[edge].curve = Curve::Line { p0, p1: q0 };
    let first = facts.edges.len() as u32;
    for curve in [arc, Curve::Line { p0: q1, p1 }] {
        facts.edges.push(EdgeFacts {
            curve,
            faces: faces.clone(),
        });
        facts.edge_uuids.push(None);
    }
    let lp = &mut facts.faces[face].loops[0];
    let at = lp.iter().position(|le| le.edge == edge as u32).unwrap();
    let reversed = lp[at].reversed;
    let mut run = vec![
        lp[at],
        LoopEdge {
            edge: first,
            reversed: reversed != swapped,
        },
        LoopEdge {
            edge: first + 1,
            reversed,
        },
    ];
    if reversed {
        run.reverse();
    }
    lp.splice(at..=at, run);
    let segment = radius * radius * (sweep - sweep.sin()) / 2.0;
    let gain = if bulge { segment } else { -segment };
    facts.faces[face].area += gain;
    gain
}

/// The strip's two ends: on the fixed panel and on the panel past one bend.
#[test]
fn an_arc_turns_the_right_way_whichever_side_its_axis_points_to() {
    let lines = [60.0, 60.0];
    for turn in [PI / 2.0, -PI / 2.0] {
        for bent in [false, true] {
            for bulge in [true, false] {
                for degrees in [60.0_f64, 180.0, 270.0] {
                    for written in WRITTEN {
                        let mut g = common::generate(&lines, &[turn], 2.0, 2.0, WIDTH, 0.5);
                        // The generator writes the A skin's cross edges first.
                        let (face, edge, out) = if bent {
                            (2, 3, [0.0, turn.signum(), 0.0])
                        } else {
                            (0, 0, [-1.0, 0.0, 0.0])
                        };
                        let gain = round_end(
                            &mut g.facts,
                            face,
                            edge,
                            out,
                            bulge,
                            degrees.to_radians(),
                            written,
                        );
                        let case = format!(
                            "turn {turn:.2} bent {bent} bulge {bulge} {degrees} deg {written:?}"
                        );
                        let (out, _) = sheet_core::recognize(&g.facts)
                            .unwrap_or_else(|r| panic!("{case}: {r:?}"));
                        let want = g.volume / g.t + gain;
                        assert!(
                            (out.flat.area - want).abs() < 1e-6,
                            "{case}: area {} vs {want}",
                            out.flat.area
                        );
                    }
                }
            }
        }
    }
}

fn load(name: &str) -> SheetFacts {
    let text =
        std::fs::read_to_string(format!("tests/fixtures/{name}.facts.json")).expect("fixture");
    let value: serde_json::Value = serde_json::from_str(&text).expect("json");
    serde_json::from_value(value).expect("facts")
}

fn flatten(facts: &SheetFacts) -> SheetOutcome {
    sheet_core::recognize(facts).expect("recognizes").0
}

#[test]
fn the_reported_part_has_its_ears_out_and_its_slots_in() {
    let out = flatten(&load("roundEars"));
    assert_eq!((out.model.panels.len(), out.model.bends.len()), (3, 2));
    assert!(
        (out.flat.area - 652.755).abs() < 1e-3,
        "area {}",
        out.flat.area
    );
    assert_eq!(out.notes, vec![], "nothing to warn about");
    let [min, max] = out.flat.bbox;
    let size = [max[0] - min[0], max[1] - min[1]];
    // The part is its own mirror image, so its box is even about the big hole.
    let wide = usize::from(size[1] > size[0]);
    assert!((size[wide] - 40.122).abs() < 1e-3, "box {size:?}");
    assert!((size[1 - wide] - 31.09).abs() < 1e-2, "box {size:?}");
    let hole = out.flat.holes.iter().flatten().find_map(|c| match c {
        FlatCurve::Arc { centre, radius, .. } if (radius - 5.0).abs() < 1e-9 => Some(*centre),
        _ => None,
    });
    let middle = (min[wide] + max[wide]) / 2.0;
    assert!(
        (middle - hole.unwrap()[wide]).abs() < 1e-6,
        "middle {middle}"
    );
    // The plate's own round top and the two ears turn with the outline, the two
    // slot ends against it.
    let turns = loop_area(&out.flat.outer) > 0.0;
    let mut arcs: Vec<(f64, bool)> = out
        .flat
        .outer
        .iter()
        .filter_map(|c| match c {
            FlatCurve::Arc { radius, ccw, .. } => Some((radius.round(), *ccw == turns)),
            _ => None,
        })
        .collect();
    arcs.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let expected = [
        (1.0, false),
        (1.0, false),
        (5.0, true),
        (5.0, true),
        (10.0, true),
    ];
    assert_eq!(arcs, expected);
    // A hole runs against the outline, as a DXF reader may expect.
    for hole in &out.flat.holes {
        assert_ne!(loop_area(hole) > 0.0, turns);
    }
}

/// The flat of the same body read from its other skin is the mirror image: the
/// size is the same, the bends read the other way.
#[test]
fn every_flat_is_the_same_size_from_the_top_and_from_the_bottom() {
    let mut names: Vec<String> = std::fs::read_dir("tests/fixtures")
        .expect("fixtures")
        .filter_map(|e| e.unwrap().file_name().into_string().ok())
        .filter_map(|n| n.strip_suffix(".facts.json").map(str::to_string))
        .collect();
    names.sort();
    let mut checked = 0;
    for name in names {
        let mut facts = load(&name);
        // The neutral fibre is the middle of the sheet only at one half, and
        // only there do the two skins develop to one size by construction.
        facts.seed.k = 0.5;
        let Ok((top, _)) = sheet_core::recognize(&facts) else {
            continue;
        };
        // A form is on one skin only, so the other skin has no such boundary.
        if !top.flat.forms.is_empty() {
            continue;
        }
        let other = top.model.panels[top.model.fixed_panel as usize].b_faces[0];
        facts.seed.fixed_face = facts.uuids[other as usize].clone();
        let bottom = flatten(&facts);
        assert!(
            (top.flat.area - bottom.flat.area).abs() < 1e-6,
            "{name}: area {} vs {}",
            top.flat.area,
            bottom.flat.area
        );
        let sides = |f: &FlatPattern| {
            let mut s = [f.bbox[1][0] - f.bbox[0][0], f.bbox[1][1] - f.bbox[0][1]];
            s.sort_by(f64::total_cmp);
            s
        };
        let (a, b) = (sides(&top.flat), sides(&bottom.flat));
        assert!(
            (a[0] - b[0]).abs() < 1e-6 && (a[1] - b[1]).abs() < 1e-6,
            "{name}: box {a:?} vs {b:?}"
        );
        assert_eq!(top.flat.outer.len(), bottom.flat.outer.len(), "{name}");
        assert_eq!(top.flat.holes.len(), bottom.flat.holes.len(), "{name}");
        let up = |o: &SheetOutcome| {
            o.model
                .bends
                .iter()
                .filter(|b| b.direction == BendDirection::Up)
                .count()
        };
        assert_eq!(up(&top) + up(&bottom), top.model.bends.len(), "{name}");
        checked += 1;
    }
    assert!(checked >= 14, "only {checked} fixtures flatten");
}
