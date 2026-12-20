//! Every authored fixture's facts JSON through the recognizer: the plan's
//! table row by row. The JSON is the TS harvester's output, so this suite also
//! pins the fact extraction against the Rust model.

use serde::Deserialize;
use serde_json::Value;
use sheet_core::model::{BendDirection, EdgeRole, SheetFacts, Surface};
use sheet_core::refusal::RefusalCode;

#[derive(Debug, Deserialize)]
struct File {
    #[serde(flatten)]
    facts: SheetFacts,
    #[serde(default)]
    volume: Option<f64>,
}

fn load(name: &str) -> File {
    let text = std::fs::read_to_string(format!("tests/fixtures/{name}.facts.json"))
        .unwrap_or_else(|e| panic!("{name}: {e}"));
    let value: Value = serde_json::from_str(&text).expect("json");
    let volume = value.get("volume").and_then(Value::as_f64);
    let facts: SheetFacts = serde_json::from_value(value).expect("facts");
    File { facts, volume }
}

struct OkRow {
    panels: usize,
    bends: usize,
    angles: Vec<f64>,
    radii: Vec<f64>,
    directions: Vec<BendDirection>,
    area: Option<f64>,
    bbox: Option<[[f64; 2]; 2]>,
}

const EPS: f64 = 1e-6;

fn check_ok(name: &str, row: OkRow) {
    let f = load(name);
    let (out, _) =
        sheet_core::recognize(&f.facts).unwrap_or_else(|r| panic!("{name} refused: {r:?}"));
    assert_eq!(out.model.panels.len(), row.panels, "{name} panels");
    assert_eq!(out.model.bends.len(), row.bends, "{name} bends");
    for (i, b) in out.model.bends.iter().enumerate() {
        if let Some(want) = row.angles.get(i) {
            assert!(
                (b.bend_angle.to_degrees() - want).abs() < 1e-6,
                "{name} angle {i}: {}",
                b.bend_angle.to_degrees()
            );
        }
        if let Some(want) = row.radii.get(i) {
            assert!((b.inner_radius - want).abs() < 1e-9, "{name} radius {i}");
        }
        if let Some(want) = row.directions.get(i) {
            assert_eq!(b.direction, *want, "{name} direction {i}");
        }
        // BA = angle * (R + k t) at the model's own K.
        let want_ba = b.bend_angle * (b.inner_radius + b.k * out.model.thickness);
        assert!((b.allowance - want_ba).abs() < 1e-9, "{name} BA {i}");
    }
    if let Some(area) = row.area {
        assert!(
            (out.flat.area - area).abs() / area.abs() < EPS,
            "{name} area {} vs {area}",
            out.flat.area
        );
    }
    if let Some([[ax, ay], [bx, by]]) = row.bbox {
        assert!((out.flat.bbox[0][0] - ax).abs() < EPS, "{name} bbox x0");
        assert!((out.flat.bbox[0][1] - ay).abs() < EPS, "{name} bbox y0");
        assert!((out.flat.bbox[1][0] - bx).abs() < EPS, "{name} bbox x1");
        assert!((out.flat.bbox[1][1] - by).abs() < EPS, "{name} bbox y1");
    }
    // Every panel's origin and normal follow its A skin, including non-root
    // panels whose a_side the walk settles after panel grouping.
    for (i, panel) in out.model.panels.iter().enumerate() {
        let face = &f.facts.faces[panel.a_faces[0] as usize];
        let Surface::Plane { origin, normal, .. } = face.surface else {
            panic!("{name} panel {i} A face is not planar");
        };
        let d = [
            panel.origin[0] - origin[0],
            panel.origin[1] - origin[1],
            panel.origin[2] - origin[2],
        ];
        let off = d[0] * normal[0] + d[1] * normal[1] + d[2] * normal[2];
        assert!(
            off.abs() < 1e-6,
            "{name} panel {i} origin off A plane by {off}"
        );
        let dot =
            panel.normal[0] * normal[0] + panel.normal[1] * normal[1] + panel.normal[2] * normal[2];
        assert!(
            (dot - 1.0).abs() < 1e-6,
            "{name} panel {i} normal vs A face {dot}"
        );
    }
}

fn check_err(name: &str, code: RefusalCode) {
    let f = load(name);
    match sheet_core::recognize(&f.facts) {
        Err(r) => assert_eq!(r.code, code, "{name} refusal {r:?}"),
        Ok(_) => panic!("{name} was expected to refuse {code:?}"),
    }
}

#[test]
fn the_plate_is_one_panel() {
    check_ok(
        "plate",
        OkRow {
            panels: 1,
            bends: 0,
            angles: vec![],
            radii: vec![],
            directions: vec![],
            area: Some(6000.0),
            bbox: Some([[-50.0, -30.0], [50.0, 30.0]]),
        },
    );
}

#[test]
fn the_l90_flat_is_the_closed_form() {
    check_ok(
        "l90",
        OkRow {
            panels: 2,
            bends: 1,
            angles: vec![90.0],
            radii: vec![2.0],
            directions: vec![BendDirection::Up],
            area: Some(76.5238934211693 * 40.0),
            bbox: Some([[-23.0, -20.0], [53.523893421169305, 20.0]]),
        },
    );
}

#[test]
fn the_l60_and_l135_angles_are_deflections() {
    check_ok(
        "l60",
        OkRow {
            panels: 2,
            bends: 1,
            angles: vec![60.0],
            radii: vec![2.0],
            directions: vec![BendDirection::Up],
            area: None,
            bbox: None,
        },
    );
    check_ok(
        "l135",
        OkRow {
            panels: 2,
            bends: 1,
            angles: vec![135.0],
            radii: vec![2.0],
            directions: vec![BendDirection::Up],
            area: None,
            bbox: None,
        },
    );
}

#[test]
fn the_u_has_two_same_direction_bends() {
    check_ok(
        "u",
        OkRow {
            panels: 3,
            bends: 2,
            angles: vec![90.0, 90.0],
            radii: vec![2.0, 2.0],
            directions: vec![BendDirection::Up, BendDirection::Up],
            area: None,
            bbox: None,
        },
    );
}

#[test]
fn the_z_has_opposite_directions() {
    check_ok(
        "z",
        OkRow {
            panels: 3,
            bends: 2,
            angles: vec![90.0, 90.0],
            radii: vec![2.0, 2.0],
            directions: vec![BendDirection::Up, BendDirection::Down],
            area: None,
            bbox: None,
        },
    );
}

#[test]
fn the_flange_hole_keeps_an_exact_circle() {
    check_ok(
        "l90Hole",
        OkRow {
            panels: 2,
            bends: 1,
            angles: vec![90.0],
            radii: vec![2.0],
            directions: vec![BendDirection::Up],
            area: Some(76.5238934211693 * 40.0 - std::f64::consts::PI * 9.0),
            bbox: None,
        },
    );
    let f = load("l90Hole");
    let (out, _) = sheet_core::recognize(&f.facts).unwrap();
    assert_eq!(out.flat.holes.len(), 1);
    assert_eq!(out.flat.holes[0].len(), 1);
}

#[test]
fn the_refusals_name_the_right_code() {
    check_err("thicknessEntered", RefusalCode::ThicknessMismatch);
    check_err("tubeRolled", RefusalCode::RolledSurface);
    check_err("coneRolled", RefusalCode::RolledSurface);
    check_err("wedge", RefusalCode::NotConstantThickness);
    check_err("panelThickness203", RefusalCode::ThicknessMismatch);
    check_err("bentThickness203", RefusalCode::ThicknessMismatch);
}

#[test]
fn the_two_tabs_are_tracked_as_two_bends_with_two_flat_tabs() {
    let area =
        40.0 * 20.0 + 2.0 * 10.0 * ((std::f64::consts::FRAC_PI_2) * (2.0 + 0.44 * 2.0) + 26.0);
    check_ok(
        "twoTabs",
        OkRow {
            panels: 3,
            bends: 2,
            angles: vec![90.0, 90.0],
            radii: vec![2.0, 2.0],
            directions: vec![BendDirection::Up, BendDirection::Up],
            area: Some(area),
            bbox: None,
        },
    );
    let f = load("twoTabs");
    let (out, _) = sheet_core::recognize(&f.facts).expect("twoTabs recognizes");
    // The flat outline is the plate plus two separate tabs, so it has more
    // edges than the four plate sides.
    assert!(out.flat.outer.len() > 4);
}

#[test]
fn the_thickness_refusal_reports_measured_and_expected() {
    let f = load("thicknessEntered");
    let r = sheet_core::recognize(&f.facts).unwrap_err();
    assert_eq!(r.code, RefusalCode::ThicknessMismatch);
    assert!((r.measured.unwrap() - 2.0).abs() < 1e-9);
    assert!((r.expected.unwrap() - 1.5).abs() < 1e-9);
}

#[test]
fn a_bend_is_reached_from_either_fixed_skin() {
    // The panel/bend adjacency must not depend on which skin the fixed face is
    // on. Explorer order puts one side first, and recording only that pair made
    // a top-fixed body skip the A-side edge and leave the bend unreachable.
    let f = load("l90");
    let (original, _) = sheet_core::recognize(&f.facts).expect("the l90 baseline");
    let fixed_panel = original.model.fixed_panel as usize;
    let other_skin = original.model.panels[fixed_panel].b_faces[0] as usize;
    let other_uuid = f.facts.uuids[other_skin]
        .clone()
        .expect("the opposite skin has a UUID");
    let mut facts = f.facts.clone();
    facts.seed.fixed_face = Some(other_uuid);
    let (flipped, _) = sheet_core::recognize(&facts).expect("the other fixed skin");
    assert_eq!(flipped.model.panels.len(), original.model.panels.len());
    assert_eq!(flipped.model.bends.len(), original.model.bends.len());
    assert!((flipped.flat.area - original.flat.area).abs() < 1e-6);
}

#[test]
fn the_partial_flange_is_a_trimmed_tab_on_one_panel_edge() {
    let f = load("partialFlange");
    let (out, roles) =
        sheet_core::recognize(&f.facts).unwrap_or_else(|r| panic!("partialFlange refused: {r:?}"));
    assert_eq!(out.model.panels.len(), 2);
    for row in &roles.edge_roles {
        if matches!(row.role, EdgeRole::OutlineA | EdgeRole::OutlineB) {
            assert!(
                row.panel.is_some() || row.bend.is_some(),
                "an outline edge names neither a panel nor a bend: {row:?}"
            );
        }
    }
    assert_eq!(out.model.bends.len(), 1);
    let zone = out.model.bends[0].zone[0];
    let axial = ((zone.b[0] - zone.a[0]).powi(2) + (zone.b[1] - zone.a[1]).powi(2)).sqrt();
    assert!((axial - 20.0).abs() < 1e-6, "trimmed bend width {axial}");
    assert_eq!(out.flat.bend_table.len(), 1);
    let ba = (std::f64::consts::PI / 2.0) * (2.0 + 0.44 * 2.0);
    let area = 6000.0 + 20.0 * (ba + 26.0);
    assert!(
        (out.flat.area - area).abs() < 1e-5,
        "flat area {} vs {area}",
        out.flat.area
    );
}

#[test]
fn plate_volume_is_area_times_thickness() {
    let f = load("plate");
    assert!((f.volume.unwrap() - 12000.0).abs() < 1e-6);
}
