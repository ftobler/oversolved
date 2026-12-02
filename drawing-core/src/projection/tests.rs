//! Golden-fixture tests for the `DVP1` decoder.
//!
//! The fixtures under `tests/fixtures/` are written by the real-OCC vitest
//! suite (`frontend/src/kernel/drawing/__tests__/dvpFixturesReal.test.ts`,
//! `just drawing-fixtures`): every one of six parts in four named views, each
//! as a `.dvp` buffer and a `.json` twin read by the TS decoder. These tests
//! prove every checked-in buffer decodes, its row counts equal the twin's, an
//! unknown version and a truncation refuse by name, and no prefix length can
//! panic the decoder.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::decode::decode;
use super::decode::DecodeError;

const PARTS: &[&str] = &[
    "box",
    "box-hole",
    "cylinder",
    "fillet-block",
    "inch-plate",
    "two-bodies",
];
const VIEWS: &[&str] = &["front", "top", "right", "iso"];

fn fixture_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
}

/// Every fixture stem (`box-front`, ...), sorted for a stable failure order.
fn fixture_stems() -> Vec<String> {
    let dir = fixture_dir();
    let mut stems: Vec<String> = fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("read {}: {e}", dir.display()))
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter_map(|name| name.strip_suffix(".dvp").map(str::to_owned))
        .collect();
    stems.sort();
    stems
}

fn fixture_bytes(stem: &str) -> Vec<u8> {
    let path = fixture_dir().join(format!("{stem}.dvp"));
    fs::read(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

fn json_len(twin: &Value, key: &str) -> usize {
    twin[key]
        .as_array()
        .unwrap_or_else(|| panic!("JSON twin has no array `{key}`"))
        .len()
}

#[test]
fn every_part_and_view_fixture_exists() {
    let stems = fixture_stems();
    for part in PARTS {
        for view in VIEWS {
            let stem = format!("{part}-{view}");
            assert!(stems.contains(&stem), "missing fixture {stem}.dvp");
            assert!(
                fixture_dir().join(format!("{stem}.json")).is_file(),
                "missing fixture {stem}.json"
            );
        }
    }
}

#[test]
fn every_fixture_decodes() {
    for stem in fixture_stems() {
        let projection =
            decode(&fixture_bytes(&stem)).unwrap_or_else(|e| panic!("{stem}.dvp refused: {e}"));
        assert!(!projection.bodies.is_empty(), "{stem}: no body rows");
        assert!(!projection.edges.is_empty(), "{stem}: no edge rows");
        assert!(!projection.segments.is_empty(), "{stem}: no segments");
    }
}

#[test]
fn counts_equal_the_json_twin() {
    for stem in fixture_stems() {
        let projection = decode(&fixture_bytes(&stem)).expect("fixture decodes");
        let raw = fs::read_to_string(fixture_dir().join(format!("{stem}.json"))).expect("twin");
        let twin: Value = serde_json::from_str(&raw).expect("twin JSON");
        assert_eq!(
            projection.strings.len(),
            json_len(&twin, "strings"),
            "{stem}: strings"
        );
        assert_eq!(
            projection.bodies.len(),
            json_len(&twin, "bodies"),
            "{stem}: bodies"
        );
        assert_eq!(
            projection.edges.len(),
            json_len(&twin, "edges"),
            "{stem}: edges"
        );
        assert_eq!(
            projection.vertices.len(),
            json_len(&twin, "vertices"),
            "{stem}: vertices"
        );
        assert_eq!(
            projection.faces.len(),
            json_len(&twin, "faces"),
            "{stem}: faces"
        );
        assert_eq!(
            projection.segments.len(),
            json_len(&twin, "segments"),
            "{stem}: segments"
        );
        let unit = twin["unit_to_mm"].as_f64().expect("unit_to_mm");
        assert_eq!(projection.unit_to_mm, unit, "{stem}: unit_to_mm");
    }
}

#[test]
fn unknown_version_refuses_by_name() {
    let mut bytes = fixture_bytes("box-front");
    bytes[4] = 99;
    match decode(&bytes) {
        Err(DecodeError::UnknownVersion(99)) => {}
        other => panic!("expected UnknownVersion(99), got {other:?}"),
    }
}

#[test]
fn bad_magic_refuses_by_name() {
    let mut bytes = fixture_bytes("box-front");
    bytes[0] = b'X';
    match decode(&bytes) {
        Err(DecodeError::BadMagic(_)) => {}
        other => panic!("expected BadMagic, got {other:?}"),
    }
}

#[test]
fn truncated_buffers_refuse_by_name() {
    let bytes = fixture_bytes("box-front");
    for len in 0..bytes.len() {
        match decode(&bytes[..len]) {
            Err(DecodeError::Truncated { .. }) => {}
            other => panic!("prefix {len} did not refuse: {other:?}"),
        }
    }
}

#[test]
fn no_prefix_length_panics() {
    for stem in fixture_stems() {
        let bytes = fixture_bytes(&stem);
        for len in 0..bytes.len() {
            // The assertion is the absence of a panic; the result is either a
            // named refusal or (for a hypothetical complete prefix) a decode.
            let _ = decode(&bytes[..len]);
        }
    }
}
