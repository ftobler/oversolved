//! The document load ladder: read the format number, run the ordered rungs over
//! JSON, then deserialise and validate the typed document.
//!
//! Rungs operate on `serde_json::Value` so an old document can be upgraded
//! without a chain of old Rust structs. A future format is refused by number; an
//! unknown field is refused by name when the typed deserialiser runs.

use serde_json::Value;

use crate::document::{Diagnostic, Document, SkippedFeature};
use crate::refusal::{Refusal, RefusalCode};

const FORMAT_KEY: &str = "oversolved";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LoadReport {
    pub from: u32,
    pub to: u32,
    /// Each rung's source format, in the order it ran.
    pub applied: Vec<u32>,
}

#[derive(Debug)]
pub struct Loaded<D: Document> {
    pub doc: D,
    pub report: LoadReport,
    pub diagnostics: Vec<Diagnostic>,
    /// Feature entries a lenient load dropped, in log order. Empty for a
    /// strict load.
    pub skipped: Vec<SkippedFeature>,
}

/// Run the ladder and return the typed document with its validator findings.
pub fn load<D: Document>(value: Value, ctx: &D::Context) -> Result<Loaded<D>, Refusal> {
    load_with(value, ctx, false)
}

/// Run the ladder, then drop feature entries the typed reader cannot accept
/// before deserialising; the returned document names what was skipped.
pub fn load_skipping<D: Document>(value: Value, ctx: &D::Context) -> Result<Loaded<D>, Refusal> {
    load_with(value, ctx, true)
}

fn load_with<D: Document>(
    mut value: Value,
    ctx: &D::Context,
    skip_unreadable: bool,
) -> Result<Loaded<D>, Refusal> {
    let from = format_number(&value)?;
    if from > D::FORMAT {
        return Err(Refusal::refused(format!(
            "document format {from} is newer than this build supports ({}); update Oversolved to open it",
            D::FORMAT
        )));
    }

    let mut format = from;
    let mut applied = Vec::new();
    while format < D::FORMAT {
        let rung = D::rungs()
            .iter()
            .find(|rung| rung.from == format)
            .ok_or_else(|| {
                Refusal::refused(format!(
                    "no upgrade path from document format {format} to {}",
                    D::FORMAT
                ))
            })?;
        if rung.to <= rung.from {
            return Err(Refusal::refused(format!(
                "document format upgrade from {format} does not advance"
            )));
        }
        (rung.apply)(&mut value)?;
        applied.push(rung.from);
        format = rung.to;
    }

    // The rung chain's contract is to stamp the format it produced; writing it
    // here keeps a hand-authored old file from reaching the typed document with
    // a stale number.
    if let Value::Object(map) = &mut value {
        map.insert(FORMAT_KEY.to_string(), Value::from(D::FORMAT));
    }

    let skipped = if skip_unreadable {
        D::skip_unreadable_features(&mut value)
    } else {
        Vec::new()
    };
    let doc = D::deserialize(&value).map_err(|error| {
        let reason = D::describe_read_error(&value, error);
        Refusal::new(
            RefusalCode::Refused,
            format!("document cannot be read: {reason}"),
        )
    })?;
    let diagnostics = doc.validate(ctx);
    Ok(Loaded {
        doc,
        report: LoadReport {
            from,
            to: D::FORMAT,
            applied,
        },
        diagnostics,
        skipped,
    })
}

fn format_number(value: &Value) -> Result<u32, Refusal> {
    let number = value
        .get(FORMAT_KEY)
        .and_then(Value::as_u64)
        .ok_or_else(|| Refusal::refused(format!("document has no {FORMAT_KEY} format number")))?;
    u32::try_from(number).map_err(|_| {
        Refusal::refused(format!(
            "document format {number} does not fit the format number range"
        ))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_kind::TestDoc;
    use serde_json::json;

    #[test]
    fn a_rung_runs_once_in_order() {
        let loaded = load::<TestDoc>(
            json!({ "oversolved": 1, "features": [], "counter": 0 }),
            &(),
        )
        .unwrap();
        assert_eq!(loaded.report.from, 1);
        assert_eq!(loaded.report.to, 3);
        assert_eq!(loaded.report.applied, [1, 2]);
        // rung 1 then rung 2, exactly once each.
        assert_eq!(loaded.doc.counter, 12);
        assert_eq!(loaded.doc.oversolved, 3);
        assert!(loaded.diagnostics.is_empty());
    }

    #[test]
    fn a_current_format_runs_no_rung() {
        let loaded = load::<TestDoc>(
            json!({ "oversolved": 3, "features": [], "counter": 5 }),
            &(),
        )
        .unwrap();
        assert!(loaded.report.applied.is_empty());
        assert_eq!(loaded.doc.counter, 5);
    }

    #[test]
    fn an_unknown_future_format_names_both_numbers() {
        let error = load::<TestDoc>(
            json!({ "oversolved": 7, "features": [], "counter": 0 }),
            &(),
        )
        .unwrap_err();
        assert!(error.message.contains('7'), "{}", error.message);
        assert!(error.message.contains('3'), "{}", error.message);
    }

    #[test]
    fn an_unknown_field_is_refused_by_name() {
        let error = load::<TestDoc>(
            json!({
                "oversolved": 3,
                "features": [],
                "counter": 0,
                "bogus": 1
            }),
            &(),
        )
        .unwrap_err();
        assert!(error.message.contains("bogus"), "{}", error.message);
    }

    #[test]
    fn a_missing_format_is_refused() {
        let error = load::<TestDoc>(json!({ "features": [], "counter": 0 }), &()).unwrap_err();
        assert!(error.message.contains("format number"), "{}", error.message);
    }
}
