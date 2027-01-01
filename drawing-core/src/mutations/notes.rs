//! Note and text mutations: a text item attached to a sheet or a view, with a
//! leader (a note) or without one (a text).

use doc_core::document::Applied;
use doc_core::ids::IdSource;
use doc_core::refusal::Refusal;

use crate::doc::features::{
    Anchor, DrawingFeature, LeaderStyle, NoteAttach, NoteDef, NoteLeader, TextDef,
};
use crate::doc::DrawingDoc;
use crate::mutations::dimensions::anchor_is_usable;
use crate::mutations::family::{NoteField, NoteFieldValue, TextField, TextFieldValue};
use crate::mutations::{finite_point, pick_id};

pub(crate) fn add_note(
    doc: &mut DrawingDoc,
    ids: &mut IdSource,
    given_id: Option<&str>,
    mut note: NoteDef,
) -> Result<Applied, Refusal> {
    // The payload boundary already normalises; direct construction is held to
    // the same stored spelling here.
    note.attach = note.attach.normalized();
    attach_is_usable(doc, &note.attach, "note")?;
    if note.text.as_deref() == Some("")
        && note
            .leader
            .anchor
            .as_ref()
            .is_some_and(|anchor| anchor.role.is_mark())
    {
        note.text = None;
    }
    note_text_is_usable(&note.text, note.leader.anchor.as_ref(), "note")?;
    finite_point(note.at, "note position")?;
    leader_is_usable(doc, &note.attach, &note.leader)?;
    let id = pick_id(doc, ids, given_id)?;
    doc.features.push(DrawingFeature::Note {
        id: id.clone(),
        label: None,
        visible: None,
        note,
    });
    Ok(added(id))
}

pub(crate) fn add_text(
    doc: &mut DrawingDoc,
    ids: &mut IdSource,
    given_id: Option<&str>,
    attach: NoteAttach,
    at: [f64; 2],
    text: &str,
) -> Result<Applied, Refusal> {
    let attach = attach.normalized();
    attach_is_usable(doc, &attach, "text")?;
    text_is_usable(text, "text")?;
    finite_point(at, "text position")?;
    let id = pick_id(doc, ids, given_id)?;
    doc.features.push(DrawingFeature::Text {
        id: id.clone(),
        label: None,
        visible: None,
        text: TextDef {
            attach,
            at,
            text: text.to_string(),
        },
    });
    Ok(added(id))
}

pub(crate) fn set_note_field(
    doc: &mut DrawingDoc,
    target: &str,
    field: NoteField,
    value: &NoteFieldValue,
) -> Result<Applied, Refusal> {
    // Edited as a copy and written back whole, so a refusal half way through a
    // placement leaves the document as it was.
    let (id, mut next) = match doc.feature(target) {
        None => return Err(Refusal::refused("that note is not in the drawing")),
        Some(DrawingFeature::Note { id, note, .. }) => (id.clone(), note.clone()),
        Some(_) => return Err(Refusal::refused("that target is not a note")),
    };
    match (field, value) {
        (NoteField::Text, NoteFieldValue::Text(text)) => {
            if text.is_empty()
                && next
                    .leader
                    .anchor
                    .as_ref()
                    .is_some_and(|a| a.role.is_mark())
            {
                next.text = None;
            } else {
                text_is_usable(text, "note")?;
                next.text = Some(text.clone());
            }
        }
        (NoteField::Text, NoteFieldValue::Clear(_)) => {
            next.text = None;
        }
        (NoteField::At, NoteFieldValue::At(at)) => {
            finite_point(*at, "note position")?;
            next.at = *at;
        }
        (NoteField::Leader, NoteFieldValue::Leader(leader)) => {
            leader_is_usable(doc, &next.attach, leader)?;
            next.leader = leader.clone();
        }
        (NoteField::LeaderStyle, NoteFieldValue::Text(name)) => {
            next.leader_style = Some(leader_style_named(name)?);
        }
        (NoteField::LeaderStyle, NoteFieldValue::Clear(_)) => next.leader_style = None,
        (NoteField::Attach, NoteFieldValue::Attach(placement)) => {
            let attach = placement.attach.normalized();
            attach_is_usable(doc, &attach, "note")?;
            finite_point(placement.at, "note position")?;
            leader_is_usable(doc, &attach, &placement.leader)?;
            next.attach = attach;
            next.at = placement.at;
            next.leader = placement.leader.clone();
        }
        _ => return Err(Refusal::refused("that value is not valid for that field")),
    }
    note_text_is_usable(&next.text, next.leader.anchor.as_ref(), "note")?;
    if let Some(DrawingFeature::Note { note, .. }) = doc.feature_mut(&id) {
        *note = next;
    }
    Ok(changed(id))
}

pub(crate) fn set_text_field(
    doc: &mut DrawingDoc,
    target: &str,
    field: TextField,
    value: &TextFieldValue,
) -> Result<Applied, Refusal> {
    let (id, def) = match doc.feature_mut(target) {
        None => return Err(Refusal::refused("that text is not in the drawing")),
        Some(DrawingFeature::Text { id, text, .. }) => (id.clone(), text),
        Some(_) => return Err(Refusal::refused("that target is not a text")),
    };
    match (field, value) {
        (TextField::Text, TextFieldValue::Text(text)) => {
            text_is_usable(text, "text")?;
            def.text = text.clone();
        }
        (TextField::At, TextFieldValue::At(at)) => {
            finite_point(*at, "text position")?;
            def.at = *at;
        }
        _ => return Err(Refusal::refused("that value is not valid for that field")),
    }
    Ok(changed(id))
}

fn attach_is_usable(doc: &DrawingDoc, attach: &NoteAttach, what: &str) -> Result<(), Refusal> {
    let Some(feature) = doc.feature(attach.target().target()) else {
        return Err(Refusal::refused(if attach.is_sheet() {
            "that sheet is not in the drawing"
        } else {
            "that view is not in the drawing"
        }));
    };
    let kind_ok = match attach {
        NoteAttach::Sheet(_) => feature.is_sheet(),
        NoteAttach::View(_) => feature.is_view(),
    };
    if kind_ok {
        Ok(())
    } else {
        Err(Refusal::refused(format!(
            "the {what} is attached to a feature of the wrong kind"
        )))
    }
}

fn text_is_usable(text: &str, what: &str) -> Result<(), Refusal> {
    if text.is_empty() {
        return Err(Refusal::refused(format!("a {what} needs text")));
    }
    Ok(())
}

fn note_text_is_usable(
    text: &Option<String>,
    anchor: Option<&Anchor>,
    what: &str,
) -> Result<(), Refusal> {
    match text {
        Some(text) => text_is_usable(text, what),
        None if anchor.is_some_and(|anchor| anchor.role.is_mark()) => Ok(()),
        None => Err(Refusal::refused(format!("a {what} needs text"))),
    }
}

fn leader_style_named(name: &str) -> Result<LeaderStyle, Refusal> {
    match name {
        "none" => Ok(LeaderStyle::None),
        "arrow" => Ok(LeaderStyle::Arrow),
        "dot" => Ok(LeaderStyle::Dot),
        _ => Err(Refusal::refused(format!(
            "\"{name}\" is not a leader style; use \"none\", \"arrow\" or \"dot\""
        ))),
    }
}

fn leader_is_usable(
    doc: &DrawingDoc,
    attach: &NoteAttach,
    leader: &NoteLeader,
) -> Result<(), Refusal> {
    finite_point(leader.at, "leader position")?;
    let Some(anchor) = &leader.anchor else {
        return Ok(());
    };
    if attach.is_sheet() {
        return Err(Refusal::refused(SHEET_NOTE_ANCHOR));
    }
    anchor_is_usable(doc, attach.target().target(), anchor)
}

pub(crate) const SHEET_NOTE_ANCHOR: &str =
    "a sheet note cannot point at an element; attach it to the element's view";

fn added(id: String) -> Applied {
    Applied {
        created: vec![id.clone()],
        scaled: None,
        touched: vec![id],
    }
}

fn changed(id: String) -> Applied {
    Applied {
        created: Vec::new(),
        scaled: None,
        touched: vec![id],
    }
}
