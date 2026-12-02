//! References between drawing features.
//!
//! A reference is stored as `@<id>`. The `@` is part of the wire spelling so a
//! reference can never be mistaken for a label or a query string, and so the
//! document loader can tell a dangling reference from a missing field. A bare
//! `id` in a payload is normalized on deserialise; a stored reference that is
//! not canonical is a validation finding, never silently repaired.

use serde::{Deserialize, Serialize};

// A stored reference keeps the spelling the document carried: a bare `s1` is
// a validation finding, never silently repaired. Payload inputs that accept a
// bare name normalise at their own boundary (`NoteAttach` in `add_note`).
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Ref(String);

// The two generators do not agree on serde's transparent newtype: ts-rs keeps
// the field wrapper, schemars keeps the struct. Both views are a plain string,
// so both are stated here rather than bent into the generated document shape.
#[cfg(test)]
impl ts_rs::TS for Ref {
    type WithoutGenerics = Self;
    type OptionInnerType = Self;

    fn name(_: &ts_rs::Config) -> String {
        "Ref".to_string()
    }

    fn inline(_: &ts_rs::Config) -> String {
        "string".to_string()
    }

    fn decl(_: &ts_rs::Config) -> String {
        "type Ref = string;".to_string()
    }
}

#[cfg(test)]
impl schemars::JsonSchema for Ref {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        "Ref".into()
    }

    fn schema_id() -> std::borrow::Cow<'static, str> {
        "drawing_core::doc::refs::Ref".into()
    }

    fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
        schemars::json_schema!({"type": "string"})
    }
}

impl Ref {
    /// A reference to `id`, adding the `@` the document spelling carries.
    pub fn new(id: &str) -> Self {
        if id.starts_with('@') {
            Self(id.to_string())
        } else {
            Self(format!("@{id}"))
        }
    }

    /// The feature id a reference names, without the `@`.
    pub fn target(&self) -> &str {
        self.0.strip_prefix('@').unwrap_or(&self.0)
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Whether this reference carries the document spelling. A stored bare
    /// reference is a validation finding.
    pub fn is_canonical(&self) -> bool {
        self.0.starts_with('@')
    }

    /// A reference with whatever spelling the caller held, for the validator
    /// test that proves a stored bare reference is named.
    #[cfg(test)]
    pub(crate) fn bare(value: &str) -> Self {
        Self(value.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stored_reference_keeps_its_spelling_for_the_validator() {
        let reference: Ref = serde_json::from_str("\"s1\"").expect("a reference parses");
        assert_eq!(reference.as_str(), "s1");
        assert!(!reference.is_canonical());
        let canonical: Ref = serde_json::from_str("\"@s1\"").expect("a reference parses");
        assert!(canonical.is_canonical());
    }

    #[test]
    fn a_new_reference_is_canonical() {
        assert!(!Ref::bare("s1").is_canonical());
        assert!(Ref::new("s1").is_canonical());
    }
}
