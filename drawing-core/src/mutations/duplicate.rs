//! Duplicating a base view, a note or a text.
//!
//! The copy clones the stored def rather than replaying an `add_*` payload, so
//! a field added to a def later is copied without touching this reducer. A base
//! view brings its local cuts, which are part of its picture. Its projected,
//! section and detail children and every annotation on it stay with the
//! original, the same rule as an assembly instance copied without its mates.

use doc_core::document::Applied;
use doc_core::ids::IdSource;
use doc_core::refusal::Refusal;

use crate::context::DrawingContext;
use crate::doc::features::{DrawingFeature, NoteAttach};
use crate::doc::refs::Ref;
use crate::doc::{split_numbered_name, DrawingDoc};
use crate::mutations::{finite_point, pick_id};
use crate::sheet;

pub(crate) fn duplicate_feature(
    doc: &mut DrawingDoc,
    ctx: &DrawingContext,
    ids: &mut IdSource,
    target: &str,
    given_id: Option<&str>,
    offset: [f64; 2],
) -> Result<Applied, Refusal> {
    let Some(original) = doc.feature(target) else {
        return Err(Refusal::refused("that feature is not in the drawing"));
    };
    finite_point(offset, "duplicate offset")?;
    let original_id = original.id().to_string();
    let mut copy = original.clone();
    match &mut copy {
        DrawingFeature::BaseView { base_view, .. } => {
            let at = shifted(base_view.at, offset);
            base_view.at = clamp_to_frame(doc, ctx, base_view.sheet.target(), at);
        }
        DrawingFeature::Note { note, .. } => {
            let from = note.at;
            note.at = shifted_item(doc, ctx, &note.attach, from, offset);
            // An anchored tip stays on its element; a free one keeps its place
            // against the text, by the shift the frame left over.
            if note.leader.anchor.is_none() {
                let moved = [note.at[0] - from[0], note.at[1] - from[1]];
                note.leader.at = shifted(note.leader.at, moved);
            }
        }
        DrawingFeature::Text { text, .. } => {
            text.at = shifted_item(doc, ctx, &text.attach, text.at, offset);
        }
        // A projected view's side of its parent is unique, a section or
        // detail letter is one per cut, a sheet would have to bring all it
        // holds, and a second annotation on the same anchors is noise.
        _ => {
            return Err(Refusal::refused(
                "only a base view, a note or a text can be duplicated",
            ));
        }
    }
    let copy_name = match &copy {
        DrawingFeature::BaseView {
            label: Some(name), ..
        } => {
            // Count on from the original's own number, so a typed `Front 2024`
            // copies to 2025; a name without one is the first of its kind.
            let (stem, number) = split_numbered_name(name).unwrap_or((name, 1));
            Some(doc.numbered_view_name(stem, number.saturating_add(1)))
        }
        _ => None,
    };
    // Minted only once the copy is known to be valid, so a refusal leaves the
    // id source where it was.
    let id = pick_id(doc, ids, given_id)?;
    if let DrawingFeature::BaseView {
        id: copy_id,
        label,
        visible,
        ..
    }
    | DrawingFeature::Note {
        id: copy_id,
        label,
        visible,
        ..
    }
    | DrawingFeature::Text {
        id: copy_id,
        label,
        visible,
        ..
    } = &mut copy
    {
        // A fresh label and a shown copy: a named view's copy counts on from
        // that name rather than being a second "Front", and a copy of a hidden
        // feature is visible so the user sees what the command made.
        *copy_id = id.clone();
        *label = copy_name;
        *visible = None;
    }
    // A local cut is part of what its view shows, not an annotation on it, so
    // the copy looks like the original only with its cuts.
    let cuts: Vec<DrawingFeature> = doc
        .local_cuts_of(&[original_id])
        .iter()
        .filter_map(|cut| doc.feature(cut).cloned())
        .collect();
    doc.features.push(copy);
    let mut created = vec![id.clone()];
    for mut cut in cuts {
        if let DrawingFeature::LocalCut {
            id: cut_id,
            local_cut,
            ..
        } = &mut cut
        {
            *cut_id = pick_id(doc, ids, None)?;
            local_cut.view = Ref::new(&id);
            created.push(cut_id.clone());
        }
        doc.features.push(cut);
    }
    Ok(Applied {
        created: created.clone(),
        scaled: None,
        touched: created,
    })
}

fn shifted(at: [f64; 2], offset: [f64; 2]) -> [f64; 2] {
    [at[0] + offset[0], at[1] + offset[1]]
}

/// A note's or text's copied position. A view item's position is local to its
/// view, whose own sheet placement may be derived from a parent, so only a
/// sheet item has a frame to stay inside. A view item follows its view anyway.
fn shifted_item(
    doc: &DrawingDoc,
    ctx: &DrawingContext,
    attach: &NoteAttach,
    at: [f64; 2],
    offset: [f64; 2],
) -> [f64; 2] {
    let at = shifted(at, offset);
    if attach.is_sheet() {
        clamp_to_frame(doc, ctx, attach.target().target(), at)
    } else {
        at
    }
}

/// Keep a sheet point inside the sheet's frame line. A sheet whose paper size
/// the context does not know has no frame to clamp to, so the point stands.
fn clamp_to_frame(
    doc: &DrawingDoc,
    ctx: &DrawingContext,
    sheet_id: &str,
    at: [f64; 2],
) -> [f64; 2] {
    let Some(DrawingFeature::Sheet { sheet: def, .. }) = doc.feature(sheet_id) else {
        return at;
    };
    let Some(paper) = sheet::paper_of(def, ctx) else {
        return at;
    };
    let frame = sheet::layout(paper, doc.effective_projection()).frame;
    [
        at[0].clamp(frame.x0.min(frame.x1), frame.x0.max(frame.x1)),
        at[1].clamp(frame.y0.min(frame.y1), frame.y0.max(frame.y1)),
    ]
}
