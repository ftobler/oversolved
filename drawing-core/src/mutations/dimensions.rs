//! Dimension mutations: adding one to a view, moving its text, setting one
//! field, and re-picking a lost anchor.

use serde::{Deserialize, Serialize};

use doc_core::document::Applied;
use doc_core::ids::IdSource;
use doc_core::refusal::Refusal;

use crate::doc::features::{
    Anchor, AnchorRole, DimKind, DimensionDef, DrawingFeature, SourceKind, Tolerance,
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
    Tolerance(Tolerance),
    Clear(Clear),
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn add_dimension(
    doc: &mut DrawingDoc,
    ids: &mut IdSource,
    given_id: Option<&str>,
    view: &str,
    kind: DimKind,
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
            a,
            b,
            text_at,
            text: None,
            precision: None,
            tolerance: None,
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
            }
        }
        _ => return Err(Refusal::refused("that value is not valid for that field")),
    }
    let view = dimension_view(doc, &id);
    Ok(Applied {
        created: Vec::new(),
        scaled: None,
        touched: touched_dimension(id, view),
    })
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
                return Err(Refusal::refused("a sheet note cannot have a leader"));
            }
            if note.leader.is_none() {
                return Err(Refusal::refused("that note has no leader"));
            }
            let view = note.attach.target().target().to_string();
            anchor_is_usable(doc, &view, &anchor)?;
            if let Some(DrawingFeature::Note { note, .. }) = doc.feature_mut(&id) {
                if let Some(leader) = &mut note.leader {
                    leader.anchor = anchor;
                }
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
            let kind = match doc.feature(&id) {
                Some(DrawingFeature::Dimension { dimension, .. }) => dimension.kind,
                _ => return Err(Refusal::refused("that dimension is not in the drawing")),
            };
            if which == AnchorSlot::B && kind == DimKind::Radius {
                return Err(Refusal::refused("a radius dimension takes one anchor"));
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
