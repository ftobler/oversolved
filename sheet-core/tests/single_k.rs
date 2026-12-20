//! One K-factor per sheet body: the default is 0.5 and every bend unfolds with
//! the seed's K.

use serde_json::Value;
use sheet_core::model::{SheetFacts, SheetSeed, DEFAULT_K_FACTOR};

fn load(name: &str) -> SheetFacts {
    let text =
        std::fs::read_to_string(format!("tests/fixtures/{name}.facts.json")).expect("fixture");
    let value: Value = serde_json::from_str(&text).expect("json");
    serde_json::from_value(value).expect("facts")
}

#[test]
fn the_default_k_is_one_half() {
    assert_eq!(DEFAULT_K_FACTOR, 0.5);
    assert_eq!(SheetSeed::default().k, DEFAULT_K_FACTOR);
}

#[test]
fn every_bend_uses_the_seed_k() {
    let mut facts = load("u");
    facts.seed.k = 0.25;
    let (out, _) = sheet_core::recognize(&facts).expect("the U recognizes");
    assert_eq!(out.model.bends.len(), 2);
    for bend in &out.model.bends {
        assert_eq!(bend.k, 0.25);
        let expected = bend.bend_angle * (bend.inner_radius + 0.25 * out.model.thickness);
        assert!((bend.allowance - expected).abs() < 1e-9);
    }
    assert_eq!(out.model.k_factor, 0.25);
}
