//! Notes and texts: the text itself, and a note's bare leader line that bends
//! into an underline. A view note's tip may sit on an element, resolved here;
//! a free tip is drawn where it is stored.

use export_2d::text;
use export_2d::{Primitive, Style};

use crate::annotate::{self, AnchorState};
use crate::doc::features::TextItem;
use crate::doc::DrawingDoc;
use crate::layout::Placement;
use crate::projection::Projection;
use crate::resolutions::ResolutionStore;
use crate::section::ViewLabel;
use crate::style;

use super::{DerivedNotes, NoteReport, PickTarget};

/// The view-local notes and texts of a view, in document order.
pub(super) fn view_items(
    placement: &Placement,
    items: &[TextItem<'_>],
    projection: Option<&Projection>,
    generation: Option<&str>,
    resolutions: &ResolutionStore,
) -> DerivedNotes {
    let mut derived = DerivedNotes::default();
    let DerivedNotes {
        primitives,
        picks,
        reports,
    } = &mut derived;
    for item in items {
        let at = placement.to_sheet(item.at);
        push_text(primitives, picks, item, at);
        let Some(leader) = item.leader else {
            continue;
        };
        let stored = placement.to_sheet(leader.at);
        let tip = match &leader.anchor {
            None => Ok(stored),
            Some(anchor) => annotate::leader_tip(
                anchor,
                placement,
                projection,
                generation,
                resolutions,
                stored,
            )
            .map_err(|state| match state {
                AnchorState::Pending => ("pending", "Leader target pending"),
                _ => ("error", "Leader target lost"),
            }),
        };
        let (status, message) = match tip {
            Ok(tip) => {
                push_leader(primitives, picks, item, at, tip);
                ("ok", None)
            }
            Err((status, message)) => {
                // No line may claim a target that is gone, but the tip stays
                // grabbable where it was, since dragging it is the repair.
                push_tip(primitives, picks, item, stored);
                (status, Some(message.to_string()))
            }
        };
        reports.push(NoteReport {
            id: item.id.to_string(),
            view: Some(placement.id.clone()),
            status,
            message,
        });
    }
    derived
}

/// The notes and texts of a sheet. A sheet note's tip is always free, so there
/// is nothing to resolve and nothing to report.
pub(super) fn sheet_items(
    primitives: &mut Vec<Primitive>,
    picks: &mut Vec<(String, PickTarget)>,
    items: &[TextItem<'_>],
) {
    for item in items {
        push_text(primitives, picks, item, item.at);
        if let Some(leader) = item.leader {
            push_leader(primitives, picks, item, item.at, leader.at);
        }
    }
}

/// A view's own label. Only a base view's can be dragged, so only it is a pick
/// target of its own.
pub(super) fn push_view_label(
    derived: &mut DerivedNotes,
    doc: &DrawingDoc,
    placement: &Placement,
    label: &ViewLabel,
) {
    let draggable = doc
        .feature(&placement.id)
        .is_some_and(|feature| feature.is_base_view());
    let pick = draggable.then(|| format!("vl:{}", placement.id));
    derived.primitives.push(label.primitive(pick.clone()));
    if let Some(pick) = pick {
        let view = placement.id.clone();
        let at = label.centre;
        derived
            .picks
            .push((pick, PickTarget::ViewLabel { view, at }));
    }
}

/// The pick of a note's or a text's own shapes.
fn item_pick(item: &TextItem<'_>) -> String {
    format!("n:{}", item.id)
}

fn push_text(
    primitives: &mut Vec<Primitive>,
    picks: &mut Vec<(String, PickTarget)>,
    item: &TextItem<'_>,
    at: [f64; 2],
) {
    let pick = item_pick(item);
    primitives.push(Primitive::Text {
        at,
        height: style::TEXT_NORMAL_MM,
        text: item.text.to_string(),
        angle: 0.0,
        style: Style::new(style::TEXT, style::LAYERS[style::TEXT as usize])
            .with_pick(Some(pick.clone())),
    });
    let feature = item.id.to_string();
    picks.push((
        pick,
        if item.leader.is_some() {
            PickTarget::Note { feature }
        } else {
            PickTarget::Text { feature }
        },
    ));
}

/// The leader and the underline as one bent line: the underline spans the
/// whole note under its last line, and the leader runs from the tip to the end
/// of it that faces the tip.
fn push_leader(
    primitives: &mut Vec<Primitive>,
    picks: &mut Vec<(String, PickTarget)>,
    item: &TextItem<'_>,
    text_at: [f64; 2],
    tip: [f64; 2],
) {
    let height = style::TEXT_NORMAL_MM;
    let width = text::width(item.text, height);
    let last_line = item.text.matches('\n').count() as f64;
    let y = text_at[1] - last_line * height * text::LINE_ADVANCE - style::NOTE_UNDERLINE_GAP_MM;
    let left = [text_at[0], y];
    let right = [text_at[0] + width, y];
    let near = if text_at[0] + width * 0.5 >= tip[0] {
        left
    } else {
        right
    };
    for (a, b) in [(tip, near), (left, right)] {
        primitives.push(Primitive::Line {
            a,
            b,
            style: Style::new(style::DIM, style::LAYERS[style::DIM as usize])
                .with_pick(Some(item_pick(item))),
        });
    }
    push_tip(primitives, picks, item, tip);
}

/// The unpainted disc that makes the tip its own drag target. It comes after
/// the leader line so it wins the pick where the two meet; no export draws it.
fn push_tip(
    primitives: &mut Vec<Primitive>,
    picks: &mut Vec<(String, PickTarget)>,
    item: &TextItem<'_>,
    tip: [f64; 2],
) {
    let pick = format!("{}:tip", item_pick(item));
    primitives.push(Primitive::Circle {
        centre: tip,
        radius: style::NOTE_TIP_HIT_RADIUS_MM,
        style: Style::new(style::HIT, style::LAYERS[style::TITLE as usize])
            .with_pick(Some(pick.clone())),
    });
    picks.push((
        pick,
        PickTarget::NoteTip {
            feature: item.id.to_string(),
        },
    ));
}
