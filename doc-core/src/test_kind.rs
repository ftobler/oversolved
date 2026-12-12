//! A test-only document kind. It is never in a shipping binary; it exists to
//! prove the generic engine on the smallest surface that still exercises every
//! operation the drawings and the part port need.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::document::{Applied, Diagnostic, Document, Mutation, Rung};
use crate::ids::IdSource;
use crate::refusal::Refusal;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct TestDoc {
    pub oversolved: u32,
    pub features: Vec<TestFeature>,
    pub counter: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct TestFeature {
    pub id: String,
    pub label: String,
    /// An optional field follows the document rule: absent, never `null`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub note: Option<String>,
    pub value: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TestMutation {
    Add { id: String, label: String },
    Set { id: String, value: u32 },
    Delete { id: String },
    Rename { id: String, label: String },
    Bump { by: u32 },
    Noop,
}

impl TestDoc {
    pub fn new() -> Self {
        Self {
            oversolved: Self::FORMAT,
            features: Vec::new(),
            counter: 0,
        }
    }

    fn feature_mut(&mut self, id: &str) -> Option<&mut TestFeature> {
        self.features.iter_mut().find(|feature| feature.id == id)
    }
}

impl Document for TestDoc {
    const KIND: &'static str = "test";
    const FORMAT: u32 = 3;

    type Context = ();

    fn rungs() -> &'static [Rung] {
        static RUNGS: [Rung; 2] = [
            Rung {
                from: 1,
                to: 2,
                apply: rung_1_to_2,
            },
            Rung {
                from: 2,
                to: 3,
                apply: rung_2_to_3,
            },
        ];
        &RUNGS
    }

    fn validate(&self, _ctx: &Self::Context) -> Vec<Diagnostic> {
        let mut diagnostics = Vec::new();
        if self.oversolved != Self::FORMAT {
            diagnostics.push(Diagnostic::new(
                "format-mismatch",
                "document format number does not match the build",
            ));
        }
        for (index, feature) in self.features.iter().enumerate() {
            if feature.id.is_empty() {
                diagnostics.push(Diagnostic::new("empty-id", "a feature has no id"));
            }
            if feature.label.is_empty() {
                diagnostics.push(Diagnostic::new("empty-label", "a feature has no label"));
            }
            if self.features[..index]
                .iter()
                .any(|earlier| earlier.id == feature.id)
            {
                diagnostics.push(Diagnostic::new("duplicate-id", "two features share an id"));
            }
        }
        diagnostics
    }
}

/// A simple order check: each rung appends its own digit to the counter, so a
/// document that started at 0 and ran both rungs reads 12, never 1212.
fn rung_1_to_2(value: &mut Value) -> Result<(), Refusal> {
    let object = value
        .as_object_mut()
        .ok_or_else(|| Refusal::refused("a version 1 test document is not an object"))?;
    let counter = object.get("counter").and_then(Value::as_u64).unwrap_or(0);
    object.insert("counter".to_string(), Value::from(counter * 10 + 1));
    object.insert("oversolved".to_string(), Value::from(2));
    Ok(())
}

fn rung_2_to_3(value: &mut Value) -> Result<(), Refusal> {
    let object = value
        .as_object_mut()
        .ok_or_else(|| Refusal::refused("a version 2 test document is not an object"))?;
    let counter = object.get("counter").and_then(Value::as_u64).unwrap_or(0);
    object.insert("counter".to_string(), Value::from(counter * 10 + 2));
    object.insert("oversolved".to_string(), Value::from(3));
    Ok(())
}

impl Mutation<TestDoc> for TestMutation {
    fn label(&self) -> String {
        match self {
            Self::Add { .. } => "add feature".to_string(),
            Self::Set { .. } => "set feature value".to_string(),
            Self::Delete { .. } => "delete feature".to_string(),
            Self::Rename { .. } => "rename feature".to_string(),
            Self::Bump { .. } => "bump counter".to_string(),
            Self::Noop => "no-op".to_string(),
        }
    }

    fn idempotent(&self) -> bool {
        // Exhaustive on purpose: the Rust form of the TS no-op table. A new
        // mutation kind must state its classification, never inherit one.
        match self {
            Self::Add { .. } => false,
            Self::Set { .. } => true,
            Self::Delete { .. } => true,
            Self::Rename { .. } => true,
            Self::Bump { .. } => false,
            Self::Noop => true,
        }
    }

    fn apply(&self, doc: &mut TestDoc, _ctx: &(), _ids: &mut IdSource) -> Result<Applied, Refusal> {
        match self {
            Self::Add { id, label } => {
                if id.is_empty() {
                    return Err(Refusal::refused("a feature needs an id"));
                }
                if doc.features.iter().any(|feature| feature.id == *id) {
                    return Err(Refusal::refused("a feature with that id already exists"));
                }
                doc.features.push(TestFeature {
                    id: id.clone(),
                    label: label.clone(),
                    note: None,
                    value: 0,
                });
                Ok(Applied {
                    created: vec![id.clone()],
                    touched: vec![id.clone()],
                    scaled: None,
                })
            }
            Self::Set { id, value } => {
                let feature = doc
                    .feature_mut(id)
                    .ok_or_else(|| Refusal::refused("that feature is not in the document"))?;
                feature.value = *value;
                Ok(Applied {
                    created: Vec::new(),
                    touched: vec![id.clone()],
                    scaled: None,
                })
            }
            Self::Delete { id } => {
                let before = doc.features.len();
                doc.features.retain(|feature| feature.id != *id);
                if doc.features.len() == before {
                    return Ok(Applied::empty());
                }
                Ok(Applied {
                    created: Vec::new(),
                    touched: vec![id.clone()],
                    scaled: None,
                })
            }
            Self::Rename { id, label } => {
                let feature = doc
                    .feature_mut(id)
                    .ok_or_else(|| Refusal::refused("that feature is not in the document"))?;
                feature.label = label.clone();
                Ok(Applied {
                    created: Vec::new(),
                    touched: vec![id.clone()],
                    scaled: None,
                })
            }
            Self::Bump { by } => {
                doc.counter += by;
                Ok(Applied::empty())
            }
            Self::Noop => Ok(Applied::empty()),
        }
    }
}
