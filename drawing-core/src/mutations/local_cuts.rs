//! Local cut mutations: opening an area of a view, and changing its border, its
//! depth or the parts it leaves whole.

use doc_core::document::Applied;
use doc_core::ids::IdSource;
use doc_core::refusal::Refusal;
use serde::{Deserialize, Serialize};

use crate::doc::features::DrawingFeature;
use crate::doc::local_cut::{CutBoundary, CutDepth, LocalCutDef};
use crate::doc::refs::Ref;
use crate::doc::DrawingDoc;
use crate::mutations::dimensions::anchor_is_usable;
use crate::mutations::pick_id;
use crate::mutations::views::value_does_not_fit;

/// The fields a local cut owns. Its view is fixed: a border has no meaning in
/// another one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum LocalCutField {
    Boundary,
    Depth,
    Uncut,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(untagged)]
#[cfg_attr(test, ts(untagged))]
pub enum LocalCutFieldValue {
    Boundary(CutBoundary),
    Depth(CutDepth),
    Uncut { uncut: Vec<String> },
}

pub(crate) fn add_local_cut(
    doc: &mut DrawingDoc,
    ids: &mut IdSource,
    given_id: Option<&str>,
    view: &str,
    boundary: &CutBoundary,
    depth: &CutDepth,
    uncut: Option<&[String]>,
) -> Result<Applied, Refusal> {
    let Some(feature) = doc.feature(view) else {
        return Err(Refusal::refused("that view is not in the drawing"));
    };
    if !(feature.is_base_view() || feature.is_projected_view()) {
        return Err(Refusal::refused(
            "a local cut is made in a base or projected view",
        ));
    }
    let view_id = feature.id().to_string();
    let def = LocalCutDef {
        view: Ref::new(&view_id),
        boundary: boundary.clone(),
        depth: depth.clone(),
        uncut: stored_uncut(uncut.unwrap_or_default()),
        last: None,
    };
    usable(doc, &def)?;
    let id = pick_id(doc, ids, given_id)?;
    doc.features.push(DrawingFeature::LocalCut {
        id: id.clone(),
        label: None,
        visible: None,
        local_cut: def,
    });
    Ok(Applied {
        created: vec![id.clone()],
        scaled: None,
        touched: vec![id, view_id],
    })
}

pub(crate) fn set_local_cut_field(
    doc: &mut DrawingDoc,
    target: &str,
    field: LocalCutField,
    value: &LocalCutFieldValue,
) -> Result<Applied, Refusal> {
    let Some(feature) = doc.feature(target) else {
        return Err(Refusal::refused("that feature is not in the drawing"));
    };
    let id = feature.id().to_string();
    let DrawingFeature::LocalCut { local_cut, .. } = feature else {
        return Err(Refusal::refused("that target is not a local cut"));
    };
    let mut next = local_cut.clone();
    match (field, value) {
        (LocalCutField::Boundary, LocalCutFieldValue::Boundary(boundary)) => {
            next.boundary = boundary.clone()
        }
        (LocalCutField::Depth, LocalCutFieldValue::Depth(depth)) => next.depth = depth.clone(),
        (LocalCutField::Uncut, LocalCutFieldValue::Uncut { uncut }) => {
            next.uncut = stored_uncut(uncut)
        }
        _ => return Err(value_does_not_fit()),
    }
    usable(doc, &next)?;
    let view = next.view.target().to_string();
    if let Some(DrawingFeature::LocalCut { local_cut, .. }) = doc.feature_mut(&id) {
        *local_cut = next;
    }
    Ok(Applied {
        created: Vec::new(),
        scaled: None,
        touched: vec![id, view],
    })
}

/// None is how an empty list is stored, so removing the last body leaves the
/// cut as if none had ever been named.
fn stored_uncut(uncut: &[String]) -> Option<Vec<String>> {
    (!uncut.is_empty()).then(|| uncut.to_vec())
}

fn usable(doc: &DrawingDoc, def: &LocalCutDef) -> Result<(), Refusal> {
    def.boundary.curves().map_err(Refusal::refused)?;
    match &def.depth {
        CutDepth::Through { anchor } => anchor_is_usable(doc, def.view.target(), anchor),
        CutDepth::At { depth } if !depth.is_finite() => {
            Err(Refusal::refused("the depth must be a finite number"))
        }
        CutDepth::At { .. } => Ok(()),
    }
}
