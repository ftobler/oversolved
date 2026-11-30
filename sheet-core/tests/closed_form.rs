//! The bend-table closed forms: BA, bend deduction and outer setback, and the
//! deflection-not-included-angle rule (a 120 deg included bend is a 60 deg
//! bend).

use serde_json::Value;
use sheet_core::model::SheetFacts;

fn load(name: &str) -> SheetFacts {
    let text =
        std::fs::read_to_string(format!("tests/fixtures/{name}.facts.json")).expect("fixture");
    let value: Value = serde_json::from_str(&text).expect("json");
    serde_json::from_value(value).expect("facts")
}

fn check(name: &str, angle_deg: f64) {
    let facts = load(name);
    let (out, _) = sheet_core::recognize(&facts).expect("recognizes");
    let row = out.flat.bend_table.first().expect("one bend row");
    let angle = angle_deg.to_radians();
    assert!((row.angle_deg - angle_deg).abs() < 1e-9, "{name} angle");
    let t = out.model.thickness;
    let r = row.inner_radius;
    let k = row.k;
    let ba = angle * (r + k * t);
    assert!((row.ba - ba).abs() < 1e-9, "{name} BA {} vs {ba}", row.ba);
    let ossb = (angle / 2.0).tan() * (r + t);
    assert!(
        (row.outer_setback.unwrap() - ossb).abs() < 1e-9,
        "{name} OSSB"
    );
    assert!(
        (row.bend_deduction.unwrap() - (2.0 * ossb - ba)).abs() < 1e-9,
        "{name} BD"
    );
}

#[test]
fn a_90_degree_bend_matches_its_closed_form() {
    check("l90", 90.0);
}

#[test]
fn a_120_included_bend_is_a_60_degree_deflection() {
    // The spine's worked example: R = 2, t = 2, K = 0.44 gives BA = 3.016, not
    // 6.03, because the angle is the deflection.
    let facts = load("l60");
    let (out, _) = sheet_core::recognize(&facts).expect("recognizes");
    let row = out.flat.bend_table.first().unwrap();
    let angle = 60.0_f64.to_radians();
    let ba = angle * (2.0 + 0.44 * 2.0);
    assert!((row.angle_deg - 60.0).abs() < 1e-9);
    assert!((row.ba - ba).abs() < 1e-9);
    assert!((ba - 3.015_928_947_446_207).abs() < 1e-9);
}

#[test]
fn a_135_degree_bend_matches_its_closed_form() {
    check("l135", 135.0);
}

#[test]
fn the_setback_is_defined_for_every_authored_bend() {
    for name in ["l90", "l60", "l135"] {
        let facts = load(name);
        let (out, _) = sheet_core::recognize(&facts).expect("recognizes");
        for row in &out.flat.bend_table {
            assert!(row.angle_deg < 180.0);
            assert!(row.outer_setback.is_some(), "{name} OSSB must be defined");
            assert!(row.bend_deduction.is_some(), "{name} BD must be defined");
        }
    }
}
