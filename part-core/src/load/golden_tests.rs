//! The ladder's golden ratchet: one fixture per rung, each case written by the
//! TypeScript rung before it was deleted. The fixture's `input`, `output` and
//! `log` are the oracle; this test drives the same rung function the ladder runs.
//!
//! A rung with no case is a hole: bumping the ladder without a shape that fires
//! the new rung fails here rather than shipping an untested heal.

use std::path::PathBuf;

use serde::Deserialize;
use serde_json::Value;

use super::rungs;

#[derive(Deserialize)]
struct Fixture {
    rung: String,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    input: Value,
    output: Value,
    count: usize,
    #[serde(default)]
    log: Vec<String>,
}

fn fixture_path(rung: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/ladder")
        .join(format!("{rung}.json"))
}

#[test]
fn every_rung_matches_its_golden_cases() {
    for rung in rungs::rung_ids() {
        let path = fixture_path(rung);
        let text = std::fs::read_to_string(&path)
            .unwrap_or_else(|error| panic!("no fixture for rung {rung}: {error}"));
        let fixture: Fixture =
            serde_json::from_str(&text).unwrap_or_else(|error| panic!("{path:?}: {error}"));
        assert_eq!(fixture.rung, rung, "{path:?} names another rung");
        assert!(!fixture.cases.is_empty(), "{path:?} holds no case");
        for case in fixture.cases {
            let mut doc = case.input.clone();
            let mut logs = Vec::new();
            let count = rungs::apply_rung(rung, &mut doc, &mut logs)
                .unwrap_or_else(|| panic!("the ladder has no rung {rung}"));
            assert_eq!(
                count, case.count,
                "{}: {rung} rewrote a different count",
                case.name
            );
            assert_eq!(doc, case.output, "{}: {rung} output moved", case.name);
            assert_eq!(logs, case.log, "{}: {rung} logged differently", case.name);
        }
    }
}

#[test]
fn a_rung_run_twice_matches_its_own_output() {
    // The ladder must be stable on its own output for the idempotent rungs; the
    // non-idempotent offset flip stamps the document, which the whole-gate test
    // covers. This walks the goldens and re-runs each rung on its output: a rung
    // that rewrites it again is a fold that did not settle.
    for rung in rungs::rung_ids() {
        if rung == "mate-offset-plus-convention" {
            continue;
        }
        let text = std::fs::read_to_string(fixture_path(rung)).expect("fixture");
        let fixture: Fixture = serde_json::from_str(&text).expect("fixture parses");
        for case in fixture.cases {
            let mut doc = case.output.clone();
            let mut logs = Vec::new();
            let count = rungs::apply_rung(rung, &mut doc, &mut logs).expect("rung exists");
            assert_eq!(count, 0, "{}: {rung} fired again on its output", case.name);
            assert_eq!(
                doc, case.output,
                "{}: {rung} changed its own output",
                case.name
            );
        }
    }
}
