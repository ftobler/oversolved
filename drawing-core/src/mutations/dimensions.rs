//! Dimension mutations: adding one to a view, moving its text, setting one
//! field, and re-picking a lost anchor.

use serde::{Deserialize, Serialize};

use doc_core::document::Applied;
use doc_core::ids::IdSource;
use doc_core::refusal::Refusal;

use crate::doc::features::{
    Anchor, AnchorRole, DimKind, DimensionDef, DrawingFeature, MeasureSpace, SourceKind, Tolerance,
};
use crate::doc::DrawingDoc;
use crate::mutations::family::Clear;
use crate::mutations::{finite_point, pick_id};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum DimensionField {
    Text,
    Precision,
    Tolerance,
    Kind,
    /// `"3d"` or `"2d"`; `null` returns to the view's default.
    Space,
    /// A linear dimension's model direction, as a vector or a name.
    Along,
    /// The model directions of an angle's two rays, the one on `a` first. They
    /// hold its value wherever the text goes; `null` lets the text pick the
    /// wedge again, as an angle without them does.
    Rays,
}

/// A named direction a mutation may give for a linear dimension's `along`.
/// `x`, `y` and `z` are the model axes; `view_x` and `view_y` are the view's
/// sheet right and sheet up, resolved to the model vector they show when the
/// mutation applies. The document always stores the vector.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum AlongName {
    X,
    Y,
    Z,
    ViewX,
    ViewY,
}

/// A linear dimension's direction in a mutation: a model-space vector or a
/// name.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(untagged)]
#[cfg_attr(test, ts(untagged))]
pub enum AlongInput {
    Name(AlongName),
    Vector([f64; 3]),
}

/// Which end of the dimension a re-pick repairs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum AnchorSlot {
    A,
    B,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(untagged)]
#[cfg_attr(test, ts(untagged))]
pub enum DimensionFieldValue {
    // A string that spells a kind parses as Kind before Text, so the text arm
    // also accepts Kind and stores its spelling to keep every override usable.
    Kind(DimKind),
    Text(String),
    Precision(u8),
    Vector([f64; 3]),
    Rays([[f64; 3]; 2]),
    Tolerance(Tolerance),
    Clear(Clear),
}

/// The stored unit vector for a mutation's `along`, read against the view it
/// is drawn in for the `view_x` / `view_y` names.
fn resolve_along(doc: &DrawingDoc, view: &str, along: AlongInput) -> Result<[f64; 3], Refusal> {
    let vector = match along {
        AlongInput::Vector(vector) => vector,
        AlongInput::Name(AlongName::X) => [1.0, 0.0, 0.0],
        AlongInput::Name(AlongName::Y) => [0.0, 1.0, 0.0],
        AlongInput::Name(AlongName::Z) => [0.0, 0.0, 1.0],
        AlongInput::Name(name @ (AlongName::ViewX | AlongName::ViewY)) => {
            let Some(frame) = crate::layout::view_frame(doc, view) else {
                return Err(Refusal::refused(
                    "that view has no orientation to measure along",
                ));
            };
            if name == AlongName::ViewX {
                frame.x
            } else {
                frame.y
            }
        }
    };
    unit_along(vector)
        .ok_or_else(|| Refusal::refused("a linear direction must be a finite nonzero vector"))
}

/// The refusal for `along` on a kind that has no direction.
const ALONG_KINDS: &str = "only a linear dimension or a one-anchor diameter takes `along`";

/// A direction scaled to unit length, or `None` for a zero or non-finite one.
/// Zero components are stored as `+0.0`: a frame axis computed through a
/// cross product carries `-0.0`, which serializes differently from the `0.0`
/// the loader re-derives, so a saved document would not reopen byte-for-byte.
pub(crate) fn unit_along(vector: [f64; 3]) -> Option<[f64; 3]> {
    let length = (vector[0] * vector[0] + vector[1] * vector[1] + vector[2] * vector[2]).sqrt();
    if !length.is_finite() || length <= 1e-12 {
        return None;
    }
    let clean = |component: f64| {
        if component == 0.0 {
            0.0
        } else {
            component / length
        }
    };
    Some([clean(vector[0]), clean(vector[1]), clean(vector[2])])
}

/// An angle's two rays scaled to unit length, or `None` when either is no
/// direction.
pub(crate) fn unit_rays([on_a, on_b]: [[f64; 3]; 2]) -> Option<[[f64; 3]; 2]> {
    Some([unit_along(on_a)?, unit_along(on_b)?])
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn add_dimension(
    doc: &mut DrawingDoc,
    ids: &mut IdSource,
    given_id: Option<&str>,
    view: &str,
    kind: DimKind,
    along: Option<AlongInput>,
    a: Anchor,
    b: Option<Anchor>,
    text_at: [f64; 2],
) -> Result<Applied, Refusal> {
    let Some(feature) = doc.feature(view) else {
        return Err(Refusal::refused("that view is not in the drawing"));
    };
    if !feature.is_view() {
        return Err(Refusal::refused("a dimension is added to a view"));
    }
    let view = feature.id().to_string();
    finite_point(text_at, "dimension text position")?;
    let along = match (kind, along) {
        (DimKind::Linear, Some(along)) => Some(resolve_along(doc, &view, along)?),
        (DimKind::Linear, None) => {
            return Err(Refusal::refused(
                "a linear dimension needs `along`: x, y, z, view_x, view_y or a vector",
            ))
        }
        (DimKind::Diameter, Some(along)) if b.is_none() => Some(resolve_along(doc, &view, along)?),
        (_, Some(_)) => return Err(Refusal::refused(ALONG_KINDS)),
        (_, None) => None,
    };
    anchor_is_usable(doc, &view, &a)?;
    if let Some(anchor) = &b {
        anchor_is_usable(doc, &view, anchor)?;
        if kind == DimKind::Radius {
            return Err(Refusal::refused("a radius dimension takes one anchor"));
        }
    }
    if kind == DimKind::Angle && b.is_none() {
        return Err(Refusal::refused("an angle dimension needs two anchors"));
    }
    let id = pick_id(doc, ids, given_id)?;
    doc.features.push(DrawingFeature::Dimension {
        id: id.clone(),
        label: None,
        visible: None,
        dimension: DimensionDef {
            view: crate::doc::refs::Ref::new(&view),
            kind,
            along,
            rays: None,
            space: None,
            a,
            b,
            text_at,
            text: None,
            precision: None,
            tolerance: None,
            last: None,
        },
    });
    Ok(Applied {
        created: vec![id.clone()],
        scaled: None,
        touched: vec![id, view],
    })
}

pub(crate) fn move_dimension_text(
    doc: &mut DrawingDoc,
    target: &str,
    to: [f64; 2],
) -> Result<Applied, Refusal> {
    let id = dimension_id(doc, target)?;
    finite_point(to, "dimension text position")?;
    if let Some(DrawingFeature::Dimension { dimension, .. }) = doc.feature_mut(&id) {
        dimension.text_at = to;
    }
    let view = dimension_view(doc, &id);
    Ok(Applied {
        created: Vec::new(),
        scaled: None,
        touched: touched_dimension(id, view),
    })
}

pub(crate) fn set_dimension_field(
    doc: &mut DrawingDoc,
    target: &str,
    field: DimensionField,
    value: &DimensionFieldValue,
) -> Result<Applied, Refusal> {
    let id = dimension_id(doc, target)?;
    match (field, value) {
        (DimensionField::Text, DimensionFieldValue::Text(text)) => {
            if text.is_empty() {
                return Err(Refusal::refused("a dimension text cannot be empty"));
            }
            if let Some(DrawingFeature::Dimension { dimension, .. }) = doc.feature_mut(&id) {
                dimension.text = Some(text.clone());
            }
        }
        (DimensionField::Text, DimensionFieldValue::Kind(kind)) => {
            if let Some(DrawingFeature::Dimension { dimension, .. }) = doc.feature_mut(&id) {
                dimension.text = Some(kind.as_str().to_string());
            }
        }
        (DimensionField::Text, DimensionFieldValue::Clear(_)) => {
            if let Some(DrawingFeature::Dimension { dimension, .. }) = doc.feature_mut(&id) {
                dimension.text = None;
            }
        }
        (DimensionField::Precision, DimensionFieldValue::Precision(precision)) => {
            if let Some(DrawingFeature::Dimension { dimension, .. }) = doc.feature_mut(&id) {
                dimension.precision = Some(*precision);
            }
        }
        (DimensionField::Precision, DimensionFieldValue::Clear(_)) => {
            if let Some(DrawingFeature::Dimension { dimension, .. }) = doc.feature_mut(&id) {
                dimension.precision = None;
            }
        }
        (DimensionField::Tolerance, DimensionFieldValue::Tolerance(tolerance)) => {
            if let Some(problem) = tolerance.problem() {
                return Err(Refusal::refused(problem));
            }
            if let Some(DrawingFeature::Dimension { dimension, .. }) = doc.feature_mut(&id) {
                dimension.tolerance = Some(tolerance.clone());
            }
        }
        (DimensionField::Tolerance, DimensionFieldValue::Clear(_)) => {
            if let Some(DrawingFeature::Dimension { dimension, .. }) = doc.feature_mut(&id) {
                dimension.tolerance = None;
            }
        }
        (DimensionField::Kind, DimensionFieldValue::Kind(kind)) => {
            let (current, has_second) = match doc.feature(&id) {
                Some(DrawingFeature::Dimension { dimension, .. }) => {
                    (dimension.kind, dimension.b.is_some())
                }
                _ => return Err(Refusal::refused("that dimension is not in the drawing")),
            };
            let radial =
                |candidate: DimKind| matches!(candidate, DimKind::Radius | DimKind::Diameter);
            if !radial(current) || !radial(*kind) {
                return Err(Refusal::refused(
                    "only radius and diameter can be swapped; redraw the dimension for another kind",
                ));
            }
            // A radius takes one anchor; a two-anchor outline diameter cannot
            // become a radius without redrawing it.
            if *kind == DimKind::Radius && has_second {
                return Err(Refusal::refused("a radius dimension takes one anchor"));
            }
            if let Some(DrawingFeature::Dimension { dimension, .. }) = doc.feature_mut(&id) {
                dimension.kind = *kind;
                // A radius has no linear form, so a linear diameter swapped to
                // a radius drops its direction and draws radial.
                if *kind == DimKind::Radius {
                    dimension.along = None;
                }
            }
        }
        (DimensionField::Space, DimensionFieldValue::Text(text)) => {
            let space = match text.as_str() {
                "3d" => MeasureSpace::Model,
                "2d" => MeasureSpace::ViewPlane,
                _ => return Err(Refusal::refused("a dimension space is \"3d\" or \"2d\"")),
            };
            if let Some(DrawingFeature::Dimension { dimension, .. }) = doc.feature_mut(&id) {
                dimension.space = Some(space);
            }
        }
        (DimensionField::Space, DimensionFieldValue::Clear(_)) => {
            if let Some(DrawingFeature::Dimension { dimension, .. }) = doc.feature_mut(&id) {
                dimension.space = None;
            }
        }
        (DimensionField::Along, DimensionFieldValue::Vector(vector)) => {
            set_along(doc, &id, AlongInput::Vector(*vector))?;
        }
        (DimensionField::Along, DimensionFieldValue::Text(name)) => {
            let name: AlongName = serde_json::from_value(serde_json::Value::String(name.clone()))
                .map_err(|_| {
                Refusal::refused("a linear direction is x, y, z, view_x, view_y or a vector")
            })?;
            set_along(doc, &id, AlongInput::Name(name))?;
        }
        (DimensionField::Along, DimensionFieldValue::Clear(_)) => {
            // Clearing returns a linear diameter to its radial leader; a
            // linear dimension cannot lose the direction it measures along.
            let kind = match doc.feature(&id) {
                Some(DrawingFeature::Dimension { dimension, .. }) => dimension.kind,
                _ => return Err(Refusal::refused("that dimension is not in the drawing")),
            };
            if kind != DimKind::Diameter {
                return Err(Refusal::refused(
                    "only a diameter can drop its direction; a linear dimension needs one",
                ));
            }
            if let Some(DrawingFeature::Dimension { dimension, .. }) = doc.feature_mut(&id) {
                dimension.along = None;
            }
        }
        (DimensionField::Rays, DimensionFieldValue::Rays(rays)) => {
            let rays = unit_rays(*rays).ok_or_else(|| {
                Refusal::refused("an angle's ray must be a finite nonzero vector")
            })?;
            set_rays(doc, &id, Some(rays))?;
        }
        (DimensionField::Rays, DimensionFieldValue::Clear(_)) => set_rays(doc, &id, None)?,
        _ => return Err(Refusal::refused("that value is not valid for that field")),
    }
    let view = dimension_view(doc, &id);
    Ok(Applied {
        created: Vec::new(),
        scaled: None,
        touched: touched_dimension(id, view),
    })
}

/// Re-aim a linear dimension, or turn a one-anchor diameter linear. Every
/// other kind has no direction to set.
fn set_along(doc: &mut DrawingDoc, id: &str, input: AlongInput) -> Result<(), Refusal> {
    let (kind, has_second, view) = match doc.feature(id) {
        Some(DrawingFeature::Dimension { dimension, .. }) => (
            dimension.kind,
            dimension.b.is_some(),
            dimension.view.target().to_string(),
        ),
        _ => return Err(Refusal::refused("that dimension is not in the drawing")),
    };
    let takes_along = kind == DimKind::Linear || (kind == DimKind::Diameter && !has_second);
    if !takes_along {
        return Err(Refusal::refused(ALONG_KINDS));
    }
    let along = resolve_along(doc, &view, input)?;
    if let Some(DrawingFeature::Dimension { dimension, .. }) = doc.feature_mut(id) {
        dimension.along = Some(along);
    }
    Ok(())
}

/// Hold an angle in one wedge, or let its text pick the wedge again.
fn set_rays(doc: &mut DrawingDoc, id: &str, rays: Option<[[f64; 3]; 2]>) -> Result<(), Refusal> {
    match doc.feature_mut(id) {
        Some(DrawingFeature::Dimension { dimension, .. }) if dimension.kind == DimKind::Angle => {
            dimension.rays = rays;
            Ok(())
        }
        _ => Err(Refusal::refused("only an angle dimension takes `rays`")),
    }
}

pub(crate) fn reattach_anchor(
    doc: &mut DrawingDoc,
    target: &str,
    which: Option<AnchorSlot>,
    anchor: Anchor,
) -> Result<Applied, Refusal> {
    let Some(feature) = doc.feature(target) else {
        return Err(Refusal::refused(
            "that dimension, note or centre mark is not in the drawing",
        ));
    };
    match feature {
        DrawingFeature::Note { id, note, .. } => {
            let id = id.clone();
            if note.attach.is_sheet() {
                return Err(Refusal::refused(crate::mutations::notes::SHEET_NOTE_ANCHOR));
            }
            let view = note.attach.target().target().to_string();
            anchor_is_usable(doc, &view, &anchor)?;
            if let Some(DrawingFeature::Note { note, .. }) = doc.feature_mut(&id) {
                note.leader.anchor = Some(anchor);
            }
            Ok(Applied {
                created: Vec::new(),
                scaled: None,
                touched: vec![id, view],
            })
        }
        DrawingFeature::Dimension { .. } => {
            let Some(which) = which else {
                return Err(Refusal::refused("a dimension re-pick needs an anchor slot"));
            };
            let id = feature.id().to_string();
            let view = dimension_view(doc, &id)
                .into_iter()
                .next()
                .unwrap_or_default();
            anchor_is_usable(doc, &view, &anchor)?;
            // Every rule runs before the write, so a refusal leaves the
            // document (and its hash) exactly as it was.
            let (kind, linear_diameter) = match doc.feature(&id) {
                Some(DrawingFeature::Dimension { dimension, .. }) => (
                    dimension.kind,
                    dimension.kind == DimKind::Diameter && dimension.along.is_some(),
                ),
                _ => return Err(Refusal::refused("that dimension is not in the drawing")),
            };
            if which == AnchorSlot::B && kind == DimKind::Radius {
                return Err(Refusal::refused("a radius dimension takes one anchor"));
            }
            if which == AnchorSlot::B && linear_diameter {
                return Err(Refusal::refused("a linear diameter takes one anchor"));
            }
            if kind == DimKind::Angle && anchor.role == AnchorRole::Vertex {
                // An angle between two points has no direction, on either slot;
                // the value engine would only refuse it later, so say so where
                // the pick lands.
                return Err(Refusal::refused(
                    "an angle dimension needs two line anchors",
                ));
            }
            if let Some(DrawingFeature::Dimension { dimension, .. }) = doc.feature_mut(&id) {
                match which {
                    AnchorSlot::A => dimension.a = anchor.clone(),
                    AnchorSlot::B => dimension.b = Some(anchor.clone()),
                }
            }
            let view = dimension_view(doc, &id);
            Ok(Applied {
                created: Vec::new(),
                scaled: None,
                touched: touched_dimension(id, view),
            })
        }
        DrawingFeature::CentreMark {
            id, centre_mark, ..
        } => {
            let id = id.clone();
            let view = centre_mark.view.target().to_string();
            anchor_is_usable(doc, &view, &anchor)?;
            crate::mutations::centre_marks::centre_mark_anchor_usable(&anchor)?;
            if crate::mutations::centre_marks::duplicate_centre_mark(doc, &view, &anchor, Some(&id))
            {
                return Err(Refusal::refused(
                    crate::mutations::centre_marks::duplicate_message(&anchor),
                ));
            }
            if let Some(DrawingFeature::CentreMark { centre_mark, .. }) = doc.feature_mut(&id) {
                centre_mark.anchor = anchor;
            }
            Ok(Applied {
                created: Vec::new(),
                scaled: None,
                touched: vec![id, view],
            })
        }
        _ => Err(Refusal::refused(
            "that target is not a dimension, note or centre mark",
        )),
    }
}

pub(crate) fn anchor_is_usable(
    doc: &DrawingDoc,
    view: &str,
    anchor: &Anchor,
) -> Result<(), Refusal> {
    if anchor.r#ref.is_empty() {
        return Err(Refusal::refused("an anchor needs a reference"));
    }
    if anchor.rank_without_extreme() {
        return Err(Refusal::refused(
            "a section edge's rank needs the extreme it is counted from",
        ));
    }
    if let Some(instance) = &anchor.instance {
        if instance.is_empty() {
            return Err(Refusal::refused("an anchor instance cannot be empty"));
        }
    }
    let assembly_view = matches!(
        doc.root_base_view(view),
        Some(DrawingFeature::BaseView { base_view, .. })
            if base_view.source.kind == SourceKind::Assembly
    );
    if assembly_view && anchor.instance.is_none() {
        return Err(Refusal::refused(
            "an anchor in an assembly view needs an instance",
        ));
    }
    Ok(())
}

fn dimension_id(doc: &DrawingDoc, target: &str) -> Result<String, Refusal> {
    match doc.feature(target) {
        Some(feature) if feature.is_dimension() => Ok(feature.id().to_string()),
        Some(_) => Err(Refusal::refused("that target is not a dimension")),
        None => Err(Refusal::refused("that dimension is not in the drawing")),
    }
}

fn dimension_view(doc: &DrawingDoc, id: &str) -> Vec<String> {
    doc.feature(id)
        .and_then(|feature| feature.dimension_view())
        .map(|view| vec![view.target().to_string()])
        .unwrap_or_default()
}

/// A dimension's own group and the view's, so a text move redraws both.
fn touched_dimension(id: String, view: Vec<String>) -> Vec<String> {
    let mut touched = vec![id];
    touched.extend(view);
    touched
}

#[cfg(test)]
mod tests {
    use super::unit_along;

    #[test]
    fn unit_along_stores_positive_zero() {
        // A view frame's zero axis divides to -0.0; stored as-is it would
        // serialize as -0 in YAML and reopen as 0 through JSON.
        let unit = unit_along([-0.0, -0.0, -1.0]).expect("a nonzero vector");
        assert_eq!(unit, [0.0, 0.0, -1.0]);
        assert!(unit[0].is_sign_positive() && unit[1].is_sign_positive());
    }
}
