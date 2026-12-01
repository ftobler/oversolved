//! The shared undo/redo transcript, run against the Rust History. The same
//! fixture runs in `frontend/src/session/__tests__/historyTranscript.test.ts`
//! against the TypeScript machine.

use serde::Deserialize;
use serde_json::Value;

use doc_core::history::{History, HistoryMark, HistoryMoveOptions};

#[derive(Deserialize)]
struct Fixture {
    cap: usize,
    operations: Vec<Operation>,
    expected: Vec<Expected>,
}

#[derive(Deserialize)]
struct Operation {
    op: String,
    label: Option<String>,
    doc: Option<String>,
    current: Option<String>,
    #[serde(rename = "preserveSnapshot", default)]
    preserve_snapshot: bool,
}

#[derive(Deserialize)]
struct Expected {
    undo: Vec<String>,
    redo: Vec<String>,
    result: Value,
}

fn fixture() -> Fixture {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/history_transcript.json"
    );
    serde_json::from_str(&std::fs::read_to_string(path).expect("history transcript fixture"))
        .expect("history transcript parses")
}

#[test]
fn the_rust_history_matches_the_shared_transcript() {
    let fixture = fixture();
    let mut history: History<String> = History::new(fixture.cap);
    let mut mark: Option<HistoryMark<String>> = None;

    assert_eq!(fixture.operations.len(), fixture.expected.len());
    for (index, (operation, expected)) in
        fixture.operations.iter().zip(&fixture.expected).enumerate()
    {
        let result: Value = match operation.op.as_str() {
            "push" => Value::from(history.push(
                operation.label.clone().expect("push has a label"),
                &operation.doc.clone().expect("push has a doc"),
                None,
            )),
            "pushSnapshot" => Value::from(history.push_snapshot(
                operation.label.clone().expect("pushSnapshot has a label"),
                operation.doc.clone().expect("pushSnapshot has a doc"),
                None,
            )),
            "undo" => match history.undo_with(
                &operation.current.clone().expect("undo has a current doc"),
                HistoryMoveOptions {
                    preserve_snapshot: operation.preserve_snapshot,
                },
            ) {
                Some(entry) => Value::from(entry.label),
                None => Value::Null,
            },
            "redo" => match history.redo_with(
                &operation.current.clone().expect("redo has a current doc"),
                HistoryMoveOptions {
                    preserve_snapshot: operation.preserve_snapshot,
                },
            ) {
                Some(entry) => Value::from(entry.label),
                None => Value::Null,
            },
            "mark" => {
                mark = Some(history.mark());
                Value::Null
            }
            "rollbackTo" => {
                history.rollback_to(mark.clone().expect("a mark precedes rollbackTo"));
                Value::Null
            }
            "saveSnapshot" => {
                history.save_snapshot();
                Value::Null
            }
            "clearSnapshot" => {
                history.clear_snapshot();
                Value::Null
            }
            "restoreSnapshot" => Value::from(history.restore_snapshot()),
            "clear" => {
                history.clear();
                Value::Null
            }
            other => panic!("unknown transcript operation {other}"),
        };

        assert_eq!(
            history.undo_labels(),
            expected.undo,
            "step {index} undo labels"
        );
        assert_eq!(
            history.redo_labels(),
            expected.redo,
            "step {index} redo labels"
        );
        assert_eq!(result, expected.result, "step {index} result");
    }
}
