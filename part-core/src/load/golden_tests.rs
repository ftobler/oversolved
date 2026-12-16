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
    to: u32,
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

fn read_fixture(rung: &str) -> Fixture {
    let path = fixture_path(rung);
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("no fixture for rung {rung}: {error}"));
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("{path:?}: {error}"))
}

/// Every assembly document a ladder fixture carries, named by rung and case,
/// for the gate/type agreement sweep. A rung that only ever heals parts
/// contributes nothing here.
pub(crate) fn assembly_fixture_cases() -> Vec<(String, Value)> {
    let mut out = Vec::new();
    for rung in rungs::rung_ids() {
        let fixture = read_fixture(rung);
        for case in fixture.cases {
            if case.input.get("kind").and_then(Value::as_str) != Some("assembly") {
                continue;
            }
            out.push((format!("{rung}: {}", case.name), case.input));
        }
    }
    out
}

#[test]
fn every_rung_matches_its_golden_cases() {
    for rung in rungs::rung_ids() {
        let fixture = read_fixture(rung);
        assert_eq!(fixture.rung, rung, "{rung}: fixture names another rung");
        assert_eq!(
            Some(fixture.to),
            rungs::rung_version(rung),
            "{rung}: fixture targets another version"
        );
        assert!(!fixture.cases.is_empty(), "{rung}: fixture holds no case");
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
fn every_version_runs_exactly_the_rungs_behind_it() {
    // The literal table is the contract: a moved `to` or a reordered rung fails
    // here even when no golden case fires on it.
    let empty: &[&str] = &[];
    let expected: &[(u32, &[&str])] = &[
        (12, empty),
        (11, &["sketch-frame-legacy"]),
        (10, &["sketch-plane-front", "sketch-frame-legacy"]),
        (
            9,
            &[
                "sketch-plane-front",
                "sketch-frame-legacy",
                "instance-pattern-targets",
            ],
        ),
        (
            8,
            &[
                "sketch-plane-front",
                "sketch-frame-legacy",
                "pattern-split",
                "instance-pattern-targets",
            ],
        ),
        (
            7,
            &[
                "sketch-plane-front",
                "sketch-frame-legacy",
                "pattern-source-features",
                "pattern-split",
                "instance-pattern-targets",
            ],
        ),
        (
            6,
            &[
                "sketch-plane-front",
                "sketch-frame-legacy",
                "pattern-source-features",
                "pattern-split",
                "instance-pattern-targets",
                "line-distance-operand-order",
            ],
        ),
        (
            5,
            &[
                "sketch-plane-front",
                "sketch-frame-legacy",
                "pattern-source-features",
                "pattern-split",
                "instance-pattern-targets",
                "line-distance-operand-order",
                "projection-constraint",
            ],
        ),
        (
            4,
            &[
                "sketch-plane-front",
                "sketch-frame-legacy",
                "pattern-source-features",
                "pattern-split",
                "instance-pattern-targets",
                "line-distance-operand-order",
                "projection-constraint",
                "mate-limit-degrees",
            ],
        ),
        (
            3,
            &[
                "sketch-plane-front",
                "sketch-frame-legacy",
                "pattern-source-features",
                "pattern-split",
                "instance-pattern-targets",
                "line-distance-operand-order",
                "projection-constraint",
                "mate-limit-degrees",
                "mate-offset-plus-convention",
            ],
        ),
        (
            2,
            &[
                "sketch-plane-front",
                "sketch-frame-legacy",
                "pattern-source-features",
                "pattern-split",
                "instance-pattern-targets",
                "line-distance-operand-order",
                "projection-constraint",
                "mate-limit-degrees",
                "mate-offset-plus-convention",
                "canonical-feature-params",
                "feature-refs-absolute",
            ],
        ),
        (
            1,
            &[
                "sketch-plane-front",
                "sketch-frame-legacy",
                "pattern-source-features",
                "pattern-split",
                "instance-pattern-targets",
                "line-distance-operand-order",
                "projection-constraint",
                "mate-limit-degrees",
                "mate-offset-plus-convention",
                "canonical-feature-params",
                "feature-refs-absolute",
                "drop-dead-axis-constraints",
                "plural-body-picks",
                "drop-redundant-inline-step-payload",
            ],
        ),
    ];
    for (version, rungs_expected) in expected {
        assert_eq!(
            rungs::rungs_behind(f64::from(*version)),
            *rungs_expected,
            "version {version} runs the wrong rungs"
        );
    }
    // Version 0 is the unstamped document; it is behind every rung.
    assert_eq!(rungs::rungs_behind(0.0), rungs::rung_ids());
    // A future stamp runs nothing.
    assert!(rungs::rungs_behind(13.0).is_empty());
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
        let fixture = read_fixture(rung);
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
