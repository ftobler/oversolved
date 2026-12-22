//! Centre-mark mutation: adding one authored mark to a view.
//!
//! A mark is one click on a circle edge (role `center`) or an axial face (role
//! `axis`); the anchor decides which geometry the render derives.

use doc_core::document::Applied;
use doc_core::ids::IdSource;
use doc_core::refusal::Refusal;

use crate::doc::features::{Anchor, AnchorRole, CentreMarkDef, DrawingFeature};
use crate::doc::refs::Ref;
use crate::doc::DrawingDoc;
use crate::mutations::dimensions::anchor_is_usable;
use crate::mutations::pick_id;

pub(crate) fn add_centre_mark(
    doc: &mut DrawingDoc,
    ids: &mut IdSource,
    given_id: Option<&str>,
    view: &str,
    anchor: Anchor,
) -> Result<Applied, Refusal> {
    let Some(feature) = doc.feature(view) else {
        return Err(Refusal::refused("that view is not in the drawing"));
    };
    if !feature.is_view() {
        return Err(Refusal::refused("a centre mark is added to a view"));
    }
    let view_id = feature.id().to_string();
    anchor_is_usable(doc, &view_id, &anchor)?;
    centre_mark_anchor_usable(&anchor)?;
    if duplicate_centre_mark(doc, &view_id, &anchor, None) {
        return Err(Refusal::refused(duplicate_message(&anchor)));
    }
    let id = pick_id(doc, ids, given_id)?;
    doc.features.push(DrawingFeature::CentreMark {
        id: id.clone(),
        label: None,
        visible: None,
        centre_mark: CentreMarkDef {
            view: Ref::new(&view_id),
            anchor,
            last: None,
        },
    });
    Ok(Applied {
        created: vec![id.clone()],
        scaled: None,
        touched: vec![id, view_id],
    })
}

pub(crate) fn centre_mark_anchor_usable(anchor: &Anchor) -> Result<(), Refusal> {
    if !matches!(anchor.role, AnchorRole::Center | AnchorRole::Axis) {
        return Err(Refusal::refused(
            "a centre mark anchor must be a circle centre or a face axis",
        ));
    }
    Ok(())
}

pub(crate) fn duplicate_centre_mark(
    doc: &DrawingDoc,
    view: &str,
    anchor: &Anchor,
    except: Option<&str>,
) -> bool {
    doc.features.iter().any(|feature| match feature {
        DrawingFeature::CentreMark {
            id, centre_mark, ..
        } => {
            Some(id.as_str()) != except
                && centre_mark.view.target() == view
                && centre_mark.anchor.r#ref == anchor.r#ref
                && centre_mark.anchor.instance == anchor.instance
        }
        _ => false,
    })
}

pub(crate) fn duplicate_message(anchor: &Anchor) -> &'static str {
    match anchor.role {
        AnchorRole::Axis => "That face already has a centre line.",
        _ => "That circle already has a centre mark.",
    }
}
