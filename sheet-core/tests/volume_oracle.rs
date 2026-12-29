//! The volume oracle at K = 0.5. The neutral fibre is the mid-surface there, so
//! the flat area times the thickness must equal the solid's own volume. Only
//! fixtures whose every element is analytic and whose holes have normal or
//! radial walls qualify; the exclusions are stated one by one.

use serde::Deserialize;
use serde_json::Value;
use sheet_core::model::SheetFacts;

#[derive(Debug, Deserialize)]
struct File {
    #[serde(flatten)]
    facts: SheetFacts,
    volume: f64,
}

fn load(name: &str) -> File {
    let text =
        std::fs::read_to_string(format!("tests/fixtures/{name}.facts.json")).expect("fixture");
    let value: Value = serde_json::from_str(&text).expect("json");
    let volume = value.get("volume").and_then(Value::as_f64).expect("volume");
    let facts: SheetFacts = serde_json::from_value(value).expect("facts");
    File { facts, volume }
}

/// Fixtures with analytic elements only and normal or radial hole walls.
/// `cornerRound` and `roundEars` are the ones with open arcs in the outline.
const ORACLE: &[&str] = &[
    "plate",
    "l90",
    "l60",
    "l135",
    "u",
    "z",
    "l90Hole",
    "cornerRound",
    "roundEars",
];

#[test]
fn flat_area_times_thickness_equals_the_solid_volume_at_k_half() {
    for name in ORACLE {
        let mut f = load(name);
        f.facts.seed.k = 0.5;
        let fixed = f.facts.seed.fixed_face.clone();
        let (out, _) =
            sheet_core::recognize(&f.facts).unwrap_or_else(|r| panic!("{name} refused: {r:?}"));
        // The other skin has its own edges, with their own axes.
        let other = out.model.panels[out.model.fixed_panel as usize].b_faces[0];
        for face in [fixed, f.facts.uuids[other as usize].clone()] {
            f.facts.seed.fixed_face = face;
            let (out, _) =
                sheet_core::recognize(&f.facts).unwrap_or_else(|r| panic!("{name} refused: {r:?}"));
            let predicted = out.flat.area * out.model.thickness;
            let rel = (predicted - f.volume).abs() / f.volume.abs();
            assert!(
                rel < 1e-6,
                "{name}: flat*t {predicted} vs solid volume {} (rel {rel})",
                f.volume
            );
        }
    }
}

#[test]
fn the_plate_is_the_exact_12000() {
    let f = load("plate");
    assert!((f.volume - 12000.0).abs() < 1e-9);
}

#[test]
fn the_excluded_fixtures_are_the_ones_the_plan_names() {
    // Excluded by construction, each with its reason:
    // - thicknessEntered: a refusal, no model.
    // - tubeRolled, coneRolled, wedge: refusals.
    // - the post-form, straddling, countersink, BSpline and form rows are
    //   pending in the corpus and are not in the oracle list.
    for name in ["thicknessEntered", "tubeRolled", "coneRolled", "wedge"] {
        let f = load(name);
        assert!(
            sheet_core::recognize(&f.facts).is_err(),
            "{name} must refuse"
        );
    }
}
