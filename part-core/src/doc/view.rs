//! The per-document viewer options: how the viewport draws the document.
//!
//! These live in the document so an export carries them and an edit is undoable
//! like every other document change. Every field is optional and only a
//! non-default value is written, the same "absence is the default" rule
//! `length_unit` follows: a document that never changed a viewer option carries
//! no `view` key at all, so existing files and fixtures stay byte-identical.
//!
//! The cross-field rules are the ones the viewport has always applied (the two
//! drawn layers cannot both be off, the analysis materials replace one material
//! so at most one is on, and an analysis material clears ambient occlusion).
//! They run in one place, shared by the loader's normalisation and the
//! `set_view_option` reducer, so a hand-edited file and a reducer write cannot
//! disagree about what a legal view is.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use doc_core::refusal::Refusal;

use crate::mutations::js_round;

pub const MIN_BRIGHTNESS: f64 = 0.25;
pub const MAX_BRIGHTNESS: f64 = 4.0;
pub const BRIGHTNESS_STEP: f64 = 0.05;
pub const MIN_ZEBRA_STRIPES: u32 = 2;
pub const MAX_ZEBRA_STRIPES: u32 = 40;
const DEFAULT_BRIGHTNESS: f64 = 1.0;
const DEFAULT_ZEBRA_STRIPES: u32 = 12;

/// The two curvature measures the analysis material can paint. The default is
/// mean, so gaussian is the only spelling a document stores.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum CurvatureKind {
    #[default]
    Mean,
    Gaussian,
}

impl CurvatureKind {
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "mean" => Some(Self::Mean),
            "gaussian" => Some(Self::Gaussian),
            _ => None,
        }
    }
}

/// The stored block: every key is optional and absent means the default.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ViewBlock {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub shading: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub edges: Option<bool>,
    /// The renderer's toneMappingExposure, 0.25 to 4 on a 0.05 grid.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub brightness: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub zebra: Option<bool>,
    /// Whole stripe periods across the reflected view direction.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub zebra_stripes: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub curvature: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub curvature_kind: Option<CurvatureKind>,
    /// Absent (or null) means the scene's auto range with its outliers clamped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub curvature_range: Option<[f64; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub ambient_occlusion: Option<bool>,
}

impl ViewBlock {
    pub fn is_empty(&self) -> bool {
        *self == Self::default()
    }

    /// Read a stored block leniently: a stale or hand-edited field falls back to
    /// its default on its own instead of losing the rest of the view. A value
    /// that is not a record reads as no block at all.
    pub fn from_json(value: Option<&Value>) -> Option<Self> {
        let map = value?.as_object()?;
        Some(Self {
            shading: map.get("shading").and_then(Value::as_bool),
            edges: map.get("edges").and_then(Value::as_bool),
            brightness: map
                .get("brightness")
                .and_then(Value::as_f64)
                .filter(|value| value.is_finite()),
            zebra: map.get("zebra").and_then(Value::as_bool),
            zebra_stripes: map
                .get("zebra_stripes")
                .and_then(Value::as_f64)
                .filter(|value| value.is_finite())
                .map(|value| js_round(value).clamp(0.0, u32::MAX as f64) as u32),
            curvature: map.get("curvature").and_then(Value::as_bool),
            curvature_kind: map
                .get("curvature_kind")
                .and_then(Value::as_str)
                .and_then(CurvatureKind::parse),
            curvature_range: parse_range(map.get("curvature_range")),
            ambient_occlusion: map.get("ambient_occlusion").and_then(Value::as_bool),
        })
    }
}

fn parse_range(value: Option<&Value>) -> Option<[f64; 2]> {
    let values = value?.as_array()?;
    if values.len() != 2 {
        return None;
    }
    let lo = values[0].as_f64()?;
    let hi = values[1].as_f64()?;
    (lo.is_finite() && hi.is_finite()).then_some([lo, hi])
}

/// The resolved view: every field has its value, defaults filled in and the
/// cross-field rules applied. This is what the reducer edits before writing the
/// canonical block back.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct View {
    pub shading: bool,
    pub edges: bool,
    pub brightness: f64,
    pub zebra: bool,
    pub zebra_stripes: u32,
    pub curvature: bool,
    pub curvature_kind: CurvatureKind,
    pub curvature_range: Option<[f64; 2]>,
    pub ambient_occlusion: bool,
}

impl Default for View {
    fn default() -> Self {
        Self {
            shading: true,
            edges: true,
            brightness: DEFAULT_BRIGHTNESS,
            zebra: false,
            zebra_stripes: DEFAULT_ZEBRA_STRIPES,
            curvature: false,
            curvature_kind: CurvatureKind::Mean,
            curvature_range: None,
            ambient_occlusion: false,
        }
    }
}

impl View {
    /// Fill a stored block over the defaults and make it legal. A value outside
    /// its range is clamped, because a hand-edited file must still render.
    pub fn from_block(block: Option<&ViewBlock>) -> Self {
        let d = Self::default();
        let brightness = block
            .and_then(|block| block.brightness)
            .unwrap_or(d.brightness);
        let zebra_stripes = block
            .and_then(|block| block.zebra_stripes)
            .unwrap_or(d.zebra_stripes)
            .clamp(MIN_ZEBRA_STRIPES, MAX_ZEBRA_STRIPES);
        let mut view = Self {
            shading: block.and_then(|block| block.shading).unwrap_or(d.shading),
            edges: block.and_then(|block| block.edges).unwrap_or(d.edges),
            brightness: snap_brightness(brightness),
            zebra: block.and_then(|block| block.zebra).unwrap_or(d.zebra),
            zebra_stripes,
            curvature: block
                .and_then(|block| block.curvature)
                .unwrap_or(d.curvature),
            curvature_kind: block
                .and_then(|block| block.curvature_kind)
                .unwrap_or(d.curvature_kind),
            curvature_range: block
                .and_then(|block| block.curvature_range)
                .filter(|[lo, hi]| lo.is_finite() && hi.is_finite() && lo < hi),
            ambient_occlusion: block
                .and_then(|block| block.ambient_occlusion)
                .unwrap_or(d.ambient_occlusion),
        };
        view.legalise(None);
        view
    }

    /// The stored spelling: a default value is the absence of its key.
    pub fn to_block(&self) -> ViewBlock {
        ViewBlock {
            shading: (!self.shading).then_some(self.shading),
            edges: (!self.edges).then_some(self.edges),
            brightness: (self.brightness != DEFAULT_BRIGHTNESS).then_some(self.brightness),
            zebra: self.zebra.then_some(true),
            zebra_stripes: (self.zebra_stripes != DEFAULT_ZEBRA_STRIPES)
                .then_some(self.zebra_stripes),
            curvature: self.curvature.then_some(true),
            curvature_kind: (self.curvature_kind != CurvatureKind::Mean)
                .then_some(self.curvature_kind),
            curvature_range: self.curvature_range,
            ambient_occlusion: self.ambient_occlusion.then_some(true),
        }
    }

    /// `prefer` names the option the caller just set, because turning one
    /// analysis material on must turn the other off. Without a preference (a
    /// loaded file) zebra wins, the rule the TypeScript normaliser has always
    /// applied.
    fn legalise(&mut self, prefer: Option<&str>) {
        if !self.shading && !self.edges {
            self.edges = true;
        }
        if !self.shading {
            self.zebra = false;
            self.curvature = false;
            self.ambient_occlusion = false;
        }
        if self.zebra && self.curvature {
            if prefer == Some("curvature") {
                self.zebra = false;
            } else {
                self.curvature = false;
            }
        }
        if self.zebra || self.curvature {
            self.ambient_occlusion = false;
        }
    }
}

/// The stored brightness snaps to the slider's 0.05 grid and its 0.25 to 4
/// range, the same function the TypeScript slider applies.
pub fn snap_brightness(value: f64) -> f64 {
    if !value.is_finite() {
        return DEFAULT_BRIGHTNESS;
    }
    let clamped = value.clamp(MIN_BRIGHTNESS, MAX_BRIGHTNESS);
    let snapped = js_round(clamped / BRIGHTNESS_STEP) * BRIGHTNESS_STEP;
    let rounded = (snapped * 100.0).round() / 100.0;
    rounded.clamp(MIN_BRIGHTNESS, MAX_BRIGHTNESS)
}

/// Apply one `set_view_option` step to a stored block: the key is written, the
/// whole view is made legal with that key preferred, and the block is rebuilt
/// without every key that holds its default.
pub fn apply_option(
    block: &mut Option<ViewBlock>,
    key: &str,
    value: &Value,
) -> Result<(), Refusal> {
    let mut view = View::from_block(block.as_ref());
    match key {
        "shading" => view.shading = boolean_value(key, value)?,
        "edges" => view.edges = boolean_value(key, value)?,
        "zebra" => view.zebra = boolean_value(key, value)?,
        "curvature" => view.curvature = boolean_value(key, value)?,
        "ambient_occlusion" => view.ambient_occlusion = boolean_value(key, value)?,
        "brightness" => view.brightness = snap_brightness(number_value(key, value)?),
        "zebra_stripes" => {
            let stripes = js_round(number_value(key, value)?) as u32;
            view.zebra_stripes = stripes.clamp(MIN_ZEBRA_STRIPES, MAX_ZEBRA_STRIPES);
        }
        "curvature_kind" => {
            view.curvature_kind =
                value
                    .as_str()
                    .and_then(CurvatureKind::parse)
                    .ok_or_else(|| {
                        Refusal::refused("curvature_kind must be \"mean\" or \"gaussian\"")
                    })?;
        }
        "curvature_range" => view.curvature_range = range_value(value)?,
        _ => {
            return Err(Refusal::refused(format!("unknown view option `{key}`")));
        }
    }
    view.legalise(Some(key));
    let next = view.to_block();
    *block = (!next.is_empty()).then_some(next);
    Ok(())
}

fn boolean_value(key: &str, value: &Value) -> Result<bool, Refusal> {
    value
        .as_bool()
        .ok_or_else(|| Refusal::refused(format!("{key} must be true or false")))
}

fn number_value(key: &str, value: &Value) -> Result<f64, Refusal> {
    value
        .as_f64()
        .filter(|number| number.is_finite())
        .ok_or_else(|| Refusal::refused(format!("{key} must be a finite number")))
}

fn range_value(value: &Value) -> Result<Option<[f64; 2]>, Refusal> {
    if value.is_null() {
        return Ok(None);
    }
    let values = value.as_array().filter(|values| values.len() == 2);
    let Some(values) = values else {
        return Err(Refusal::refused(
            "curvature_range must be two increasing numbers or null",
        ));
    };
    let Some(lo) = values[0].as_f64() else {
        return Err(Refusal::refused(
            "curvature_range must be two increasing numbers or null",
        ));
    };
    let Some(hi) = values[1].as_f64() else {
        return Err(Refusal::refused(
            "curvature_range must be two increasing numbers or null",
        ));
    };
    if !lo.is_finite() || !hi.is_finite() || lo >= hi {
        return Err(Refusal::refused(
            "curvature_range must be two increasing numbers or null",
        ));
    }
    Ok(Some([lo, hi]))
}

/// Canonicalise a document's stored block on load: a legal view keeps its
/// values, an illegal one is repaired, and a key holding its default is dropped
/// so a hand-edited file cannot leave the document in a shape the reducer would
/// never write.
pub fn normalize_document(doc: &mut Value) {
    let Some(map) = doc.as_object_mut() else {
        return;
    };
    if !map.contains_key("view") {
        return;
    }
    let block = ViewBlock::from_json(map.get("view"))
        .map(|block| View::from_block(Some(&block)).to_block())
        .filter(|block| !block.is_empty());
    match block {
        Some(block) => {
            map.insert(
                "view".to_string(),
                serde_json::to_value(block).expect("a view block serialises"),
            );
        }
        None => {
            map.shift_remove("view");
        }
    }
}

/// Apply one view option to a raw part document, the shape the part reducer
/// holds. The block is read leniently, so a value the loader would have
/// repaired cannot fail the mutation.
pub fn apply_to_document(doc: &mut Value, key: &str, value: &Value) -> Result<(), Refusal> {
    let Some(map) = doc.as_object_mut() else {
        return Err(Refusal::refused("the document must be an object"));
    };
    let mut block = ViewBlock::from_json(map.get("view"));
    apply_option(&mut block, key, value)?;
    match block {
        Some(block) => {
            map.insert(
                "view".to_string(),
                serde_json::to_value(block).map_err(|error| {
                    Refusal::refused(format!("the view block cannot be serialised: {error}"))
                })?,
            );
        }
        None => {
            map.shift_remove("view");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn doc() -> Value {
        json!({ "version": 10, "kind": "part", "features": [] })
    }

    fn option(doc: &mut Value, key: &str, value: Value) {
        apply_to_document(doc, key, &value).expect("the option applies");
    }

    #[test]
    fn only_a_non_default_value_is_written() {
        let mut doc = doc();
        option(&mut doc, "edges", json!(false));
        assert_eq!(doc["view"], json!({ "edges": false }));
        option(&mut doc, "zebra", json!(true));
        assert_eq!(doc["view"], json!({ "edges": false, "zebra": true }));
    }

    #[test]
    fn setting_a_key_back_to_its_default_removes_it() {
        let mut doc = doc();
        option(&mut doc, "edges", json!(false));
        option(&mut doc, "edges", json!(true));
        assert!(doc.get("view").is_none());
    }

    #[test]
    fn the_whole_view_map_is_removed_when_it_becomes_empty() {
        let mut doc = doc();
        option(&mut doc, "brightness", json!(1.4));
        option(&mut doc, "brightness", json!(1));
        assert!(doc.get("view").is_none());
    }

    #[test]
    fn an_illegal_layer_pair_is_normalised() {
        let mut doc = doc();
        option(&mut doc, "edges", json!(false));
        option(&mut doc, "shading", json!(false));
        // Turning the last drawn layer off keeps edges on.
        assert_eq!(doc["view"], json!({ "shading": false }));
    }

    #[test]
    fn an_analysis_material_clears_its_sibling_and_ambient_occlusion() {
        let mut doc = doc();
        option(&mut doc, "zebra", json!(true));
        option(&mut doc, "ambient_occlusion", json!(true));
        assert_eq!(doc["view"], json!({ "zebra": true }));
        option(&mut doc, "curvature", json!(true));
        assert_eq!(doc["view"], json!({ "curvature": true }));
        option(&mut doc, "zebra", json!(true));
        assert_eq!(doc["view"], json!({ "zebra": true }));
    }

    #[test]
    fn brightness_clamps_and_snaps_to_the_slider_grid() {
        let mut doc = doc();
        option(&mut doc, "brightness", json!(9));
        assert_eq!(doc["view"], json!({ "brightness": 4.0 }));
        option(&mut doc, "brightness", json!(1.234));
        assert_eq!(doc["view"], json!({ "brightness": 1.25 }));
    }

    #[test]
    fn an_unknown_key_or_a_wrong_typed_value_is_refused() {
        let mut doc = doc();
        assert!(apply_to_document(&mut doc, "orbit_around_cursor", &json!(false)).is_err());
        assert!(apply_to_document(&mut doc, "shading", &json!("yes")).is_err());
        assert!(apply_to_document(&mut doc, "brightness", &json!(null)).is_err());
        assert!(apply_to_document(&mut doc, "curvature_kind", &json!("principal")).is_err());
        assert!(apply_to_document(&mut doc, "curvature_range", &json!([2, 1])).is_err());
        assert!(doc.get("view").is_none(), "a refusal wrote nothing: {doc}");
    }

    #[test]
    fn the_resolved_view_fills_defaults_from_a_partial_block() {
        let block = ViewBlock::from_json(Some(&json!({ "zebra": true })));
        let view = View::from_block(block.as_ref());
        assert!(view.shading);
        assert_eq!(view.brightness, 1.0);
        assert_eq!(view.zebra_stripes, 12);
        assert!(view.zebra);
    }

    #[test]
    fn the_loader_normalisation_repairs_an_illegal_pair_and_drops_defaults() {
        let mut doc = json!({
            "version": 10, "kind": "part",
            "view": { "shading": false, "edges": false, "brightness": 99, "zebra": true }
        });
        normalize_document(&mut doc);
        // Shading off clears the analysis material; edges stay on because the
        // last drawn layer cannot turn off; brightness clamps.
        assert_eq!(doc["view"], json!({ "shading": false, "brightness": 4.0 }));
    }

    #[test]
    fn a_document_without_a_view_block_is_unchanged() {
        let mut doc = doc();
        normalize_document(&mut doc);
        assert_eq!(
            doc,
            json!({ "version": 10, "kind": "part", "features": [] })
        );
    }
}
