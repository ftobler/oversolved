//! DXF golden files and reader checks.
//!
//! The writer's exact output over the primitive kinds the sheet flat and the
//! drawings export emit. Regenerate deliberately with
//! `EXPORT2D_WRITE=1 cargo test -p export-2d --test dxf_golden`, then read the
//! diff; a golden is a reviewed artifact, never a test helper's side effect.
//! The parser below is deliberately small: it reads the sections, records,
//! handles and layer references the AC1015 contract promises.

use std::collections::HashSet;
use std::path::Path;

use export_2d::dxf::{write_dxf, write_dxf_filtered};
use export_2d::style::{Fill, StyleDef, StyleTable};
use export_2d::{Drawing, Primitive, Style, Unit};

fn line(a: [f64; 2], b: [f64; 2], layer: &str, pick: Option<&str>) -> Primitive {
    Primitive::Line {
        a,
        b,
        style: Style::new(1, layer).with_pick(pick.map(str::to_string)),
    }
}

fn square() -> Drawing {
    Drawing::new(
        Unit::Millimetre,
        vec![Primitive::LwPolyline {
            points: vec![[0.0, 0.0], [50.0, 0.0], [50.0, 30.0], [0.0, 30.0]],
            closed: true,
            style: Style::new(1, "OUTLINE").with_pick(Some("edge-outline".to_string())),
        }],
    )
}

fn arc() -> Drawing {
    Drawing::new(
        Unit::Millimetre,
        vec![Primitive::Arc {
            centre: [10.0, 10.0],
            radius: 5.0,
            start_angle: 0.0,
            end_angle: std::f64::consts::FRAC_PI_2,
            ccw: true,
            style: Style::new(2, "OUTLINE").with_pick(Some("edge-arc".to_string())),
        }],
    )
}

fn circle() -> Drawing {
    Drawing::new(
        Unit::Millimetre,
        vec![Primitive::Circle {
            centre: [0.0, 0.0],
            radius: 3.0,
            style: Style::new(3, "HOLES").with_pick(Some("edge-hole".to_string())),
        }],
    )
}

fn ellipse() -> Drawing {
    Drawing::new(
        Unit::Millimetre,
        vec![Primitive::EllipseArc {
            centre: [10.0, 5.0],
            a: 8.0,
            b: 3.0,
            rotation: std::f64::consts::FRAC_PI_6,
            start_angle: 0.0,
            end_angle: std::f64::consts::PI,
            style: Style::new(6, "OUTLINE").with_pick(Some("edge-ellipse".to_string())),
        }],
    )
}

fn spline() -> Drawing {
    // A three-point fit: the Bezier-chain poles and the chord knots exactly as
    // `geom-core::fit_spline` reports them.
    let points = [[0.0, 0.0], [10.0, 8.0], [20.0, 0.0]];
    let fit = geom_core::fit_spline::FitSpline::new(&points, None, None).expect("spline");
    Drawing::new(
        Unit::Millimetre,
        vec![Primitive::Spline {
            poles: fit.poles(),
            knots: fit.knots().to_vec(),
            style: Style::new(4, "OUTLINE").with_pick(Some("edge-spline".to_string())),
        }],
    )
}

fn layers() -> Drawing {
    Drawing::new(
        Unit::Millimetre,
        vec![
            line([0.0, 0.0], [100.0, 0.0], "OUTLINE", Some("edge-a")),
            line([0.0, -4.0], [100.0, -4.0], "BEND_UP", None),
            Primitive::Text {
                at: [0.0, -8.0],
                height: 2.5,
                text: "BEND 1 UP 90 R2.00".to_string(),
                angle: 0.0,
                style: Style::new(5, "NOTES"),
            },
        ],
    )
}

/// The drawing style table's two dashed layers, without pulling drawing-core
/// into this crate's dev-dependencies.
fn drawing_styles() -> StyleTable {
    StyleTable::new([
        StyleDef::new(1, 0.5, "VISIBLE"),
        StyleDef::new(2, 0.25, "HIDDEN").with_dash([3.0, 0.75]),
        StyleDef::new(3, 0.25, "CENTER").with_dash([12.0, 2.0, 2.0, 2.0]),
        StyleDef::new(4, 0.25, "CENTER"),
        StyleDef::new(5, 0.25, "TEXT"),
        StyleDef::new(6, 0.25, "DIM").with_fill(Fill::Ink),
    ])
}

fn dashed() -> Drawing {
    Drawing::with_layers(
        Unit::Millimetre,
        vec![
            line([0.0, 0.0], [20.0, 0.0], "VISIBLE", None),
            Primitive::Line {
                a: [0.0, -3.0],
                b: [20.0, -3.0],
                style: Style::new(2, "HIDDEN"),
            },
            // A solid centre mark on the dashed CENTER layer: the entity carries
            // a Continuous override, the layer keeps CENTER.
            Primitive::Line {
                a: [-2.0, 5.0],
                b: [2.0, 5.0],
                style: Style::new(4, "CENTER"),
            },
        ],
        ["VISIBLE", "HIDDEN", "CENTER"],
    )
    .with_styles(drawing_styles())
}

fn rotated() -> Drawing {
    Drawing::with_layers(
        Unit::Millimetre,
        vec![Primitive::Text {
            at: [5.0, 5.0],
            height: 3.5,
            text: "ROTATED 30".to_string(),
            angle: std::f64::consts::FRAC_PI_6,
            style: Style::new(5, "TEXT"),
        }],
        ["TEXT"],
    )
    .with_styles(drawing_styles())
}

fn filled() -> Drawing {
    Drawing::with_layers(
        Unit::Millimetre,
        vec![Primitive::LwPolyline {
            points: vec![[0.0, 0.0], [6.0, 1.0], [6.0, -1.0]],
            closed: true,
            style: Style::new(6, "DIM"),
        }],
        ["DIM"],
    )
    .with_styles(drawing_styles())
}

fn inch() -> Drawing {
    Drawing::new(
        Unit::Inch,
        vec![line([0.0, 0.0], [1.0, 0.5], "OUTLINE", None)],
    )
}

fn cases() -> Vec<(&'static str, Drawing)> {
    vec![
        ("square.dxf", square()),
        ("arc.dxf", arc()),
        ("circle.dxf", circle()),
        ("ellipse.dxf", ellipse()),
        ("spline.dxf", spline()),
        ("layers.dxf", layers()),
        ("dashed.dxf", dashed()),
        ("rotated.dxf", rotated()),
        ("filled.dxf", filled()),
        ("inch.dxf", inch()),
    ]
}

#[test]
fn dxf_goldens_match_the_writer() {
    let write = std::env::var("EXPORT2D_WRITE").is_ok();
    for (name, drawing) in cases() {
        let path = Path::new("tests/fixtures").join(name);
        let text = write_dxf(&drawing);
        if write {
            std::fs::write(&path, &text).expect("write golden");
            continue;
        }
        let golden = std::fs::read_to_string(&path).unwrap_or_else(|_| {
            panic!(
                "missing golden {name}; regenerate with EXPORT2D_WRITE=1 cargo test -p export-2d"
            )
        });
        assert_eq!(text, golden, "{name} drifted from the writer");
    }
}

#[test]
fn the_header_names_r2000_and_the_unit() {
    let text = write_dxf(&inch());
    assert!(text.contains("$ACADVER\n1\nAC1015\n"));
    assert!(text.contains("$INSUNITS\n70\n1\n"));
    assert!(text.contains("$MEASUREMENT\n70\n0\n"));
    let mm = write_dxf(&square());
    assert!(mm.contains("$INSUNITS\n70\n4\n"));
    assert!(mm.contains("$MEASUREMENT\n70\n1\n"));
}

#[test]
fn a_spline_is_clamped_cubic_with_the_fit_chord_knots() {
    let text = write_dxf(&spline());
    let pairs = pairs(&text);
    let entities = records(section(&pairs, "ENTITIES"));
    let spline = entities
        .iter()
        .find(|(kind, _)| kind == "SPLINE")
        .expect("a SPLINE entity");
    let groups = &spline.1;
    assert_eq!(value(groups, 71), Some("3"));
    // Three fit points, so seven poles and a knot vector of 4 + 3 + 4.
    assert_eq!(value(groups, 72), Some("11"));
    assert_eq!(value(groups, 73), Some("7"));
    assert_eq!(groups.iter().filter(|(code, _)| *code == 40).count(), 11);
}

#[test]
fn every_layer_reference_resolves_and_every_handle_is_unique() {
    for (name, drawing) in cases() {
        let text = write_dxf(&drawing);
        let all = pairs(&text);
        let seed = header_value(&all, "$HANDSEED").expect("$HANDSEED");
        let handles: Vec<&str> = all
            .iter()
            .filter(|(code, _)| *code == 5 || *code == 105)
            .map(|(_, value)| value.as_str())
            .filter(|value| *value != seed)
            .collect();
        let unique: HashSet<&str> = handles.iter().copied().collect();
        assert_eq!(unique.len(), handles.len(), "{name}: duplicate handle");

        let seed = u64::from_str_radix(seed, 16).expect("hex handseed");
        for handle in &handles {
            let value = u64::from_str_radix(handle, 16).expect("hex handle");
            assert!(
                value < seed,
                "{name}: handle {handle} is not below $HANDSEED"
            );
        }
        for (code, value) in &all {
            if (*code == 330 || *code == 350) && value != "0" {
                assert!(
                    unique.contains(value.as_str()),
                    "{name}: code {code} points at unknown handle {value}"
                );
            }
        }

        let tables = records(section(&all, "TABLES"));
        let layers: HashSet<String> = table_record_names(&tables, "LAYER");
        let linetypes: HashSet<String> = table_record_names(&tables, "LTYPE");
        for (kind, groups) in records(section(&all, "TABLES")) {
            if kind != "LAYER" {
                continue;
            }
            let linetype = value(&groups, 6).expect("a layer linetype");
            assert!(
                linetypes.contains(linetype),
                "{name}: layer names unknown linetype {linetype}"
            );
        }
        for (kind, groups) in records(section(&all, "ENTITIES")) {
            if kind.is_empty() {
                continue;
            }
            let layer = value(&groups, 8).unwrap_or_else(|| panic!("{name}: {kind} has no layer"));
            assert!(
                layers.contains(layer),
                "{name}: {kind} names unknown layer {layer}"
            );
        }
    }
}

#[test]
fn the_entity_count_is_the_primitive_count() {
    for (name, drawing) in cases() {
        let text = write_dxf(&drawing);
        let all = pairs(&text);
        let expected = drawing.primitives.len();
        let entities = records(section(&all, "ENTITIES"))
            .into_iter()
            .filter(|(kind, _)| !kind.is_empty() && kind != "ENDSEC")
            .count();
        assert_eq!(entities, expected, "{name}: entity count drifted");
    }
}

#[test]
fn a_filled_triangle_is_a_solid_and_a_plain_polyline_is_not() {
    let text = write_dxf(&filled());
    assert!(text.contains("0\nSOLID\n"));
    assert!(text.contains("100\nAcDbTrace\n"));
    assert!(!text.contains("0\nLWPOLYLINE\n"));
}

#[test]
fn a_filled_outline_of_more_than_four_corners_is_a_solid_hatch() {
    // An L, so a reader that fanned it from one corner would fill the notch.
    let corners = [
        [0.0, 0.0],
        [6.0, 0.0],
        [6.0, 2.0],
        [2.0, 2.0],
        [2.0, 5.0],
        [0.0, 5.0],
    ];
    let mut drawing = filled();
    drawing.primitives = vec![Primitive::LwPolyline {
        points: corners.to_vec(),
        closed: true,
        style: Style::new(6, "DIM"),
    }];
    let text = write_dxf(&drawing);
    let all = pairs(&text);
    let entities = records(section(&all, "ENTITIES"));
    assert_eq!(entities.len(), 1);
    let (kind, groups) = &entities[0];
    assert_eq!(kind, "HATCH");
    assert_eq!(value(groups, 2), Some("SOLID"));
    assert_eq!(value(groups, 70), Some("1"));
    assert_eq!(value(groups, 93), Some("6"));
    // The elevation point, the corners in order, then the seed.
    let xs: Vec<f64> = groups
        .iter()
        .filter(|(code, _)| *code == 10)
        .map(|(_, x)| x.parse().expect("a number"))
        .collect();
    assert_eq!(xs, [0.0, 0.0, 6.0, 6.0, 2.0, 2.0, 0.0, 0.0]);
}

#[test]
fn a_filled_circle_is_a_solid_fan_not_a_stroked_circle() {
    let drawing = Drawing::with_layers(
        Unit::Millimetre,
        vec![Primitive::Circle {
            centre: [20.0, 30.0],
            radius: 0.5,
            style: Style::new(6, "DIM"),
        }],
        ["DIM"],
    )
    .with_styles(drawing_styles());
    let text = write_dxf(&drawing);
    let all = pairs(&text);
    let entities = records(section(&all, "ENTITIES"));
    let solids: Vec<_> = entities
        .iter()
        .filter(|(kind, _)| kind == "SOLID")
        .collect();
    assert_eq!(solids.len(), 16);
    assert!(solids
        .iter()
        .all(|(_, groups)| value(groups, 8) == Some("DIM")));
    assert!(!entities.iter().any(|(kind, _)| kind == "CIRCLE"));
}

#[test]
fn a_dashed_layer_and_a_solid_override_both_reach_the_file() {
    let text = write_dxf(&dashed());
    assert!(text.contains("2\nDASHED\n"));
    assert!(text.contains("2\nCENTER\n"));
    let all = pairs(&text);
    let tables = records(section(&all, "TABLES"));
    let hidden = tables
        .iter()
        .find(|(kind, groups)| kind == "LAYER" && value(groups, 2) == Some("HIDDEN"))
        .expect("the HIDDEN layer");
    assert_eq!(value(&hidden.1, 6), Some("DASHED"));
    let entities = records(section(&all, "ENTITIES"));
    let centre_mark = entities
        .iter()
        .find(|(_, groups)| value(groups, 6) == Some("Continuous"))
        .expect("the solid centre mark override");
    assert_eq!(value(&centre_mark.1, 8), Some("CENTER"));
}

#[test]
fn text_rotation_and_alignment_reach_the_file() {
    let text = write_dxf(&rotated());
    let all = pairs(&text);
    let entities = records(section(&all, "ENTITIES"));
    let rotated = entities
        .iter()
        .find(|(kind, _)| kind == "TEXT")
        .expect("a TEXT entity");
    assert_eq!(value(&rotated.1, 50), Some("30"));
    assert_eq!(value(&rotated.1, 72), Some("0"));
    assert_eq!(value(&rotated.1, 73), Some("0"));
    assert_eq!(value(&rotated.1, 1), Some("ROTATED 30"));
}

#[test]
fn a_multi_line_text_is_one_entity_per_line() {
    let drawing = Drawing::with_layers(
        Unit::Millimetre,
        vec![Primitive::Text {
            at: [5.0, 50.0],
            height: 10.0,
            text: "FIRST\nSECOND".to_string(),
            angle: 0.0,
            style: Style::new(5, "TEXT"),
        }],
        ["TEXT"],
    )
    .with_styles(drawing_styles());
    let text = write_dxf(&drawing);
    let all = pairs(&text);
    let lines: Vec<(Option<String>, Option<String>)> = records(section(&all, "ENTITIES"))
        .iter()
        .filter(|(kind, _)| kind == "TEXT")
        .map(|(_, groups)| {
            (
                value(groups, 1).map(str::to_string),
                value(groups, 20).map(str::to_string),
            )
        })
        .collect();
    let row = |text: &str, y: &str| (Some(text.to_string()), Some(y.to_string()));
    assert_eq!(lines, [row("FIRST", "50"), row("SECOND", "37")]);
}

#[test]
fn a_layer_filter_keeps_only_the_named_layer() {
    let filtered = write_dxf_filtered(&dashed(), Some(&["visible".to_string()]));
    let all = pairs(&filtered);
    let entities = records(section(&all, "ENTITIES"));
    assert!(!entities.is_empty());
    for (kind, groups) in entities {
        if kind.is_empty() || kind == "ENDSEC" {
            continue;
        }
        assert_eq!(
            value(&groups, 8),
            Some("VISIBLE"),
            "{kind} survived the filter"
        );
    }
    assert!(!filtered.contains("2\nHIDDEN\n"));
}

// ─── A minimal reader for the checks above ───

fn pairs(text: &str) -> Vec<(u16, String)> {
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len() % 2, 0, "a DXF is group code / value pairs");
    lines
        .chunks(2)
        .map(|chunk| {
            let code = chunk[0].trim().parse().expect("a group code");
            (code, chunk[1].to_string())
        })
        .collect()
}

fn section<'a>(pairs: &'a [(u16, String)], name: &str) -> &'a [(u16, String)] {
    for (index, pair) in pairs.iter().enumerate() {
        if pair.0 != 0 || pair.1 != "SECTION" {
            continue;
        }
        let Some(title) = pairs.get(index + 1) else {
            break;
        };
        if title.0 != 2 || title.1 != name {
            continue;
        }
        for end in index + 2..pairs.len() {
            if pairs[end].0 == 0 && pairs[end].1 == "ENDSEC" {
                return &pairs[index + 2..end];
            }
        }
        panic!("the {name} section has no ENDSEC");
    }
    panic!("no {name} section");
}

fn records(section: &[(u16, String)]) -> Vec<(String, Vec<(u16, String)>)> {
    let mut out = Vec::new();
    let mut current: Option<(String, Vec<(u16, String)>)> = None;
    for (code, value) in section {
        if *code == 0 {
            if let Some(record) = current.take() {
                out.push(record);
            }
            if value == "ENDSEC" {
                break;
            }
            current = Some((value.clone(), Vec::new()));
        } else if let Some((_, groups)) = current.as_mut() {
            groups.push((*code, value.clone()));
        }
    }
    if let Some(record) = current {
        out.push(record);
    }
    out
}

fn value(groups: &[(u16, String)], code: u16) -> Option<&str> {
    groups
        .iter()
        .find(|(group, _)| *group == code)
        .map(|(_, value)| value.as_str())
}

fn table_record_names(records: &[(String, Vec<(u16, String)>)], kind: &str) -> HashSet<String> {
    records
        .iter()
        .filter(|(record, _)| record == kind)
        .filter_map(|(_, groups)| value(groups, 2).map(str::to_string))
        .collect()
}

fn header_value<'a>(pairs: &'a [(u16, String)], name: &str) -> Option<&'a str> {
    for (index, pair) in pairs.iter().enumerate() {
        if pair.0 == 9 && pair.1 == name {
            return pairs.get(index + 1).map(|(_, value)| value.as_str());
        }
    }
    None
}
