//! View note leaders: resolving the anchor to a tip and drawing the bare line
//! that bends into an underline of the note.

use export_2d::text;
use export_2d::{Primitive, Style};

use crate::annotate::anchor::{self, AnchorGeometry, AnchorState};
use crate::doc::features::NoteDef;
use crate::layout::Placement;
use crate::projection::Projection;
use crate::resolutions::ResolutionStore;
use crate::style;

use super::{DerivedNotes, NoteReport, PickTarget};

pub(super) fn view_notes(
    placement: &Placement,
    notes: &[(&str, &NoteDef)],
    projection: Option<&Projection>,
    generation: Option<&str>,
    resolutions: &ResolutionStore,
) -> DerivedNotes {
    let mut primitives = Vec::new();
    let mut picks = Vec::new();
    let mut reports = Vec::new();
    for (id, note) in notes {
        let pick = format!("n:{id}");
        let at = placement.to_sheet(note.at);
        primitives.push(Primitive::Text {
            at,
            height: style::NOTE_TEXT_HEIGHT_MM,
            text: note.text.clone(),
            angle: 0.0,
            style: Style::new(style::TEXT, style::LAYERS[style::TEXT as usize])
                .with_pick(Some(pick.clone())),
        });
        picks.push((
            pick.clone(),
            PickTarget::Note {
                feature: (*id).to_string(),
            },
        ));
        let (status, message) = match &note.leader {
            None => ("ok", None),
            Some(leader) => {
                let answer = anchor::resolve(
                    &leader.anchor,
                    projection,
                    placement.frame,
                    generation,
                    placement.source.doc_id.as_str(),
                    resolutions,
                    placement.scale,
                );
                match (answer.state, answer.geometry) {
                    (AnchorState::Resolved, Some(geometry)) => {
                        let tip = nearest_tip(&geometry, placement, leader.at);
                        draw_leader(&mut primitives, &note.text, at, tip, &pick);
                        ("ok", None)
                    }
                    (AnchorState::Pending, _) => {
                        ("pending", Some("Leader target pending".to_string()))
                    }
                    _ => ("error", Some("Leader target lost".to_string())),
                }
            }
        };
        reports.push(NoteReport {
            id: (*id).to_string(),
            view: Some(placement.id.clone()),
            status,
            message,
        });
    }
    DerivedNotes {
        primitives,
        picks,
        reports,
    }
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
fn draw_leader(
    primitives: &mut Vec<Primitive>,
    content: &str,
    text_at: [f64; 2],
    tip: [f64; 2],
    pick: &str,
) {
    let height = style::NOTE_TEXT_HEIGHT_MM;
    let width = text::width(content, height);
    let last_line = content.matches('\n').count() as f64;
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
                .with_pick(Some(pick.to_string())),
        });
    }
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
