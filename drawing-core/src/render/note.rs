//! Notes and texts: the text itself, and a note's bare leader line that bends
//! into an underline. A view note's tip may sit on an element, resolved here;
//! a free tip is drawn where it is stored.

use export_2d::text;
use export_2d::{Primitive, Style};

use crate::annotate::anchor::{self, AnchorGeometry, AnchorState};
use crate::doc::features::{Anchor, TextItem};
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
    let tip_on = |anchor: &Anchor, hint: [f64; 2]| {
        let answer = anchor::resolve(
            anchor,
            projection,
            placement.frame,
            generation,
            placement.source.doc_id.as_str(),
            resolutions,
            placement.scale,
        );
        match (answer.state, answer.geometry) {
            (AnchorState::Resolved, Some(geometry)) => Ok(nearest_tip(&geometry, placement, hint)),
            (AnchorState::Pending, _) => Err(("pending", "Leader target pending")),
            _ => Err(("error", "Leader target lost")),
        }
    };
    for item in items {
        let at = placement.to_sheet(item.at);
        push_text(primitives, picks, item, at);
        let Some(leader) = item.leader else {
            continue;
        };
        let stored = placement.to_sheet(leader.at);
        let tip = match &leader.anchor {
            None => Ok(stored),
            Some(anchor) => tip_on(anchor, leader.at),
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
        height: style::NOTE_TEXT_HEIGHT_MM,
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

/// The element point nearest the user's hint. A line or section curve clamps
/// to its projected span, a circle keeps the hint's direction, and a vertex or
/// silhouette extreme is its own point.
fn nearest_tip(geometry: &AnchorGeometry, placement: &Placement, hint: [f64; 2]) -> [f64; 2] {
    let to_sheet = |point: [f64; 2]| placement.model_to_sheet(point);
    let hint_sheet = placement.to_sheet(hint);
    if let Some(span) = geometry.span {
        return closest_on_segment(to_sheet(span[0]), to_sheet(span[1]), hint_sheet);
    }
    if let Some(circle) = geometry.circle {
        let centre = to_sheet(circle.centre);
        let radius = circle.radius * placement.scale;
        let dx = hint_sheet[0] - centre[0];
        let dy = hint_sheet[1] - centre[1];
        let length = (dx * dx + dy * dy).sqrt();
        if length.is_finite() && length > 1e-12 && radius > 0.0 {
            return [
                centre[0] + dx / length * radius,
                centre[1] + dy / length * radius,
            ];
        }
    }
    if let Some(line) = geometry.line {
        let base = to_sheet(line.point);
        let along =
            (hint_sheet[0] - base[0]) * line.dir[0] + (hint_sheet[1] - base[1]) * line.dir[1];
        return [base[0] + line.dir[0] * along, base[1] + line.dir[1] * along];
    }
    to_sheet(geometry.point)
}

fn closest_on_segment(a: [f64; 2], b: [f64; 2], point: [f64; 2]) -> [f64; 2] {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let length_squared = dx * dx + dy * dy;
    if !length_squared.is_finite() || length_squared <= 1e-24 {
        return a;
    }
    let t = (((point[0] - a[0]) * dx + (point[1] - a[1]) * dy) / length_squared).clamp(0.0, 1.0);
    [a[0] + dx * t, a[1] + dy * t]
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
    let height = style::NOTE_TEXT_HEIGHT_MM;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_closest_point_clamps_to_the_segment() {
        let a = [0.0, 0.0];
        let b = [10.0, 0.0];
        assert_eq!(closest_on_segment(a, b, [4.0, 3.0]), [4.0, 0.0]);
        assert_eq!(closest_on_segment(a, b, [-3.0, 3.0]), a);
        assert_eq!(closest_on_segment(a, b, [13.0, -2.0]), b);
    }
}
