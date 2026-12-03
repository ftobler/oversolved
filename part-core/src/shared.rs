//! Values whose wire spelling is shared by every document kind.

use std::fmt;

use serde::{Deserialize, Serialize};

/// A feature-level reference: a pick query, a builtin name or an `@<id>`.
///
/// The schema keeps the document rule that a feature reference never starts
/// with `$`; `$` is host-local to the operands inside one sketch. The type does
/// not validate on deserialise, so the loader sees the stored spelling.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Ref(String);

// The two generators disagree about a transparent newtype, exactly as
// `drawing-core` records: ts-rs keeps the wrapper, schemars keeps the struct.
// Both views are the string the document stores.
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
        "part_core::shared::Ref".into()
    }

    fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
        schemars::json_schema!({
            "type": "string",
            "pattern": "^(?!\\$)",
        })
    }
}

impl Ref {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl From<&str> for Ref {
    fn from(value: &str) -> Self {
        Self(value.to_string())
    }
}

impl From<String> for Ref {
    fn from(value: String) -> Self {
        Self(value)
    }
}

impl fmt::Display for Ref {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

/// A field the document may spell as one reference or a list of them.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
pub enum RefOrList {
    One(Ref),
    Many(Vec<Ref>),
}

impl RefOrList {
    /// The stored list, with a bare single ref folded to a one-element list.
    /// The pick-field edits normalize in place for the same reason the
    /// TypeScript helper does: the mutation's payload indexes the list, so the
    /// stored spelling has to become the list before it can be reordered.
    pub fn as_list(&self) -> Vec<Ref> {
        match self {
            Self::One(one) => vec![one.clone()],
            Self::Many(many) => many.clone(),
        }
    }

    pub fn to_list(&mut self) -> &mut Vec<Ref> {
        if matches!(self, Self::One(_)) {
            // Move the single ref out through the placeholder, then store the
            // list; the guard above makes the destructure infallible.
            if let Self::One(one) = std::mem::replace(self, Self::Many(Vec::new())) {
                *self = Self::Many(vec![one]);
            }
        }
        match self {
            Self::Many(many) => many,
            Self::One(_) => unreachable!("the fold above always leaves a list"),
        }
    }
}

/// A numeric parameter the author may also enter as a math expression. An
/// expression names a variable by the variable feature's `label`, not its id.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
pub enum NumberOrExpr {
    Number(f64),
    Expr(String),
}

/// A field the document only ever writes as `true`; absent means false.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TrueLiteral;

impl Serialize for TrueLiteral {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_bool(true)
    }
}

impl<'de> Deserialize<'de> for TrueLiteral {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = bool::deserialize(deserializer)?;
        if value {
            Ok(Self)
        } else {
            Err(serde::de::Error::custom("this field is true or absent"))
        }
    }
}

#[cfg(test)]
impl ts_rs::TS for TrueLiteral {
    type WithoutGenerics = Self;
    type OptionInnerType = Self;

    fn name(_: &ts_rs::Config) -> String {
        "true".to_string()
    }

    fn inline(_: &ts_rs::Config) -> String {
        "true".to_string()
    }

    fn decl(_: &ts_rs::Config) -> String {
        String::new()
    }
}

#[cfg(test)]
impl schemars::JsonSchema for TrueLiteral {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        "TrueLiteral".into()
    }

    fn schema_id() -> std::borrow::Cow<'static, str> {
        "part_core::shared::TrueLiteral".into()
    }

    fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
        schemars::json_schema!({ "const": true })
    }
}

/// A constraint operand. The document surface types an operand as a reference
/// string, but the loader's grammar also keeps a resolved dict (`{entity,
/// point}`) and an external origin; both are valid stored operands, so the wire
/// value stays open and the schema leaves it unconstrained.
#[derive(Clone, Debug, PartialEq)]
pub struct ConstraintOperand(pub serde_json::Value);

impl Serialize for ConstraintOperand {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.0.serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for ConstraintOperand {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        serde_json::Value::deserialize(deserializer).map(Self)
    }
}

#[cfg(test)]
impl ts_rs::TS for ConstraintOperand {
    type WithoutGenerics = Self;
    type OptionInnerType = Self;

    fn name(_: &ts_rs::Config) -> String {
        "string".to_string()
    }

    fn inline(_: &ts_rs::Config) -> String {
        "string".to_string()
    }

    fn decl(_: &ts_rs::Config) -> String {
        String::new()
    }
}

#[cfg(test)]
impl schemars::JsonSchema for ConstraintOperand {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        "ConstraintOperand".into()
    }

    fn schema_id() -> std::borrow::Cow<'static, str> {
        "part_core::shared::ConstraintOperand".into()
    }

    fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
        schemars::json_schema!({})
    }
}

/// A field the authored surface requires but an older document may omit in
/// favour of a legacy spelling. It serialises by omission like `Option`, while
/// the generated type and schema still present it as required. The caller must
/// carry `#[serde(skip_serializing_if = "Required::is_none")]`; without it a
/// `None` serialises as a null.
#[derive(Clone, Debug, PartialEq)]
pub struct Required<T>(Option<T>);

impl<T> Default for Required<T> {
    fn default() -> Self {
        Self(None)
    }
}

impl<T> Required<T> {
    pub fn is_none(&self) -> bool {
        self.0.is_none()
    }

    /// The authored value, when the row carries it.
    pub fn get(&self) -> Option<&T> {
        self.0.as_ref()
    }

    pub fn as_mut(&mut self) -> Option<&mut T> {
        self.0.as_mut()
    }

    /// A pick-field edit needs a live slot even when a legacy row stored the
    /// field under its retired spelling, so this is how a reducer materializes
    /// the required list before it indexes it.
    pub fn set(&mut self, value: Option<T>) {
        self.0 = value;
    }

    pub fn some(value: T) -> Self {
        Self(Some(value))
    }
}

impl<T> From<Option<T>> for Required<T> {
    fn from(value: Option<T>) -> Self {
        Self(value)
    }
}

impl<T: Serialize> Serialize for Required<T> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match &self.0 {
            Some(value) => value.serialize(serializer),
            None => serializer.serialize_none(),
        }
    }
}

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Required<T> {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        T::deserialize(deserializer).map(|value| Self(Some(value)))
    }
}

#[cfg(test)]
impl<T: ts_rs::TS> ts_rs::TS for Required<T>
where
    T::WithoutGenerics: ts_rs::TS,
{
    type WithoutGenerics = Self;
    type OptionInnerType = Self;

    fn name(config: &ts_rs::Config) -> String {
        T::name(config)
    }

    fn inline(config: &ts_rs::Config) -> String {
        T::inline(config)
    }

    fn decl(_: &ts_rs::Config) -> String {
        String::new()
    }
}

#[cfg(test)]
impl<T: schemars::JsonSchema> schemars::JsonSchema for Required<T> {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        T::schema_name()
    }

    fn schema_id() -> std::borrow::Cow<'static, str> {
        T::schema_id()
    }

    fn json_schema(generator: &mut schemars::SchemaGenerator) -> schemars::Schema {
        generator.subschema_for::<T>()
    }
}

/// One entry of a linear pattern's skip list: a signed index, or a grid cell.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
pub enum SkipEntry {
    Index(f64),
    Cell([f64; 2]),
}
