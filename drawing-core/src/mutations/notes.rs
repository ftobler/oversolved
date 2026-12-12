//! Note mutations: attaching a text item to a sheet or a view.

use doc_core::document::Applied;
use doc_core::ids::IdSource;
use doc_core::refusal::Refusal;

use crate::doc::features::{DrawingFeature, NoteAttach, NoteDef};
use crate::doc::DrawingDoc;
use crate::mutations::family::{NoteField, NoteFieldValue};
use crate::mutations::{finite_point, pick_id};

pub(crate) fn add_note(
    doc: &mut DrawingDoc,
    ids: &mut IdSource,
    given_id: Option<&str>,
    attach: NoteAttach,
    at: [f64; 2],
    text: &str,
    height: Option<f64>,
) -> Result<Applied, Refusal> {
    // The payload boundary already normalises; direct construction is held to
    // the same stored spelling here.
    let attach = attach.normalized();
    let target = doc.feature(attach.target().target());
    let kind_ok = match (&attach, target) {
        (_, None) => false,
        (NoteAttach::Sheet(_), Some(feature)) => feature.is_sheet(),
        (NoteAttach::View(_), Some(feature)) => feature.is_view(),
    };
    if !kind_ok {
        return Err(Refusal::refused(match target {
            None if attach.is_sheet() => "that sheet is not in the drawing",
            None => "that view is not in the drawing",
            Some(_) => "the note is attached to a feature of the wrong kind",
        }));
    }
    if text.is_empty() {
        return Err(Refusal::refused("a note needs text"));
    }
    finite_point(at, "note position")?;
    if let Some(height) = height {
        if !height.is_finite() || height <= 0.0 {
            return Err(Refusal::refused(
                "the text height must be greater than zero",
            ));
        }
    }
    let id = pick_id(doc, ids, given_id)?;
    doc.features.push(DrawingFeature::Note {
        id: id.clone(),
        label: None,
        visible: None,
        note: NoteDef {
            attach,
            at,
            text: text.to_string(),
            height,
        },
    });
    Ok(Applied {
        created: vec![id.clone()],
        scaled: None,
        touched: vec![id],
    })
}

pub(crate) fn set_note_field(
    doc: &mut DrawingDoc,
    target: &str,
    field: NoteField,
    value: &NoteFieldValue,
) -> Result<Applied, Refusal> {
    let Some(feature) = doc.feature(target) else {
        return Err(Refusal::refused("that note is not in the drawing"));
    };
    if !feature.is_note() {
        return Err(Refusal::refused("that target is not a note"));
    }
    let id = feature.id().to_string();
    match (field, value) {
        (NoteField::Text, NoteFieldValue::Text(text)) => {
            if text.is_empty() {
                return Err(Refusal::refused("a note needs text"));
            }
            if let Some(DrawingFeature::Note { note, .. }) = doc.feature_mut(&id) {
                note.text = text.clone();
            }
        }
        (NoteField::At, NoteFieldValue::At(at)) => {
            finite_point(*at, "note position")?;
            if let Some(DrawingFeature::Note { note, .. }) = doc.feature_mut(&id) {
                note.at = *at;
            }
        }
        (NoteField::Height, NoteFieldValue::Height(height)) => {
            if !height.is_finite() || *height <= 0.0 {
                return Err(Refusal::refused(
                    "the text height must be greater than zero",
                ));
            }
            if let Some(DrawingFeature::Note { note, .. }) = doc.feature_mut(&id) {
                note.height = Some(*height);
            }
        }
        (NoteField::Height, NoteFieldValue::Clear(_)) => {
            if let Some(DrawingFeature::Note { note, .. }) = doc.feature_mut(&id) {
                note.height = None;
            }
        }
        _ => return Err(Refusal::refused("that value is not valid for that field")),
    }
    Ok(Applied {
        created: Vec::new(),
        scaled: None,
        touched: vec![id],
    })
}
