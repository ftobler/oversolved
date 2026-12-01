//! The shared stableJson/docHash golden, run against the Rust implementation.
//! The reference text is written by
//! `frontend/src/drive/__tests__/stableJsonFixture.test.ts`.

use serde::Deserialize;
use serde_json::Value;

use doc_core::hash::{doc_hash, stable_json};

#[derive(Deserialize)]
struct Fixture {
    values: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    json: String,
    stable: String,
    hash: String,
}

#[test]
fn the_rust_serializer_and_hash_match_every_golden_case() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/stable_json.json"
    );
    let fixture: Fixture =
        serde_json::from_str(&std::fs::read_to_string(path).expect("stable json fixture"))
            .expect("stable json fixture parses");

    assert!(
        fixture.values.len() >= 40,
        "the fixture keeps its forty cases"
    );
    for case in fixture.values {
        let value: Value = serde_json::from_str(&case.json).expect("a fixture input is valid JSON");
        assert_eq!(
            stable_json(&value),
            case.stable,
            "stableJson for {}",
            case.json
        );
        assert_eq!(doc_hash(&value), case.hash, "docHash for {}", case.json);
    }
}
