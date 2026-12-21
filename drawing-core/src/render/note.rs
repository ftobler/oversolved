//! View note leaders: resolving the anchor to a tip, placing the landing line
//! against the text, and choosing the arrowhead or surface dot.

use export_2d::text;
use export_2d::{Primitive, Style};

use crate::annotate::anchor::{self, AnchorClass, AnchorGeometry, AnchorState};
use crate::doc::features::{NoteDef, Standard};
use crate::layout::Placement;
use crate::projection::Projection;
use crate::resolutions::ResolutionStore;
use crate::style;

use super::{DerivedNotes, NoteReport, PickTarget};

/// ISO 128-22 / ASME Y14.2: how a leader ends at its target.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Termination {
    Arrow,
    Dot,
}

/// The termination rule in one place. An edge, outline or vertex takes the
/// standard's dimension arrowhead; a surface takes a filled dot. In v1 the
/// only surface target is a section region face, whose `SectionEdge` anchor
/// names the face cut; a later face anchor can reuse this function.
fn termination_for(class: AnchorClass) -> Termination {
    match class {
        AnchorClass::SectionEdge => Termination::Dot,
        AnchorClass::Point
        | AnchorClass::Line
        | AnchorClass::Circle
        | AnchorClass::Arc
        | AnchorClass::Ellipse
        | AnchorClass::EllipseArc => Termination::Arrow,
        AnchorClass::Outline => Termination::Arrow,
        AnchorClass::Axis => Termination::Arrow,
    }
}

pub(super) fn view_notes(
    placement: &Placement,
    notes: &[(&str, &NoteDef)],
    projection: Option<&Projection>,
    generation: Option<&str>,
    resolutions: &ResolutionStore,
    standard: Standard,
) -> DerivedNotes {
    let mut primitives = Vec::new();
    let mut picks = Vec::new();
    let mut reports = Vec::new();
    for (id, note) in notes {
        let pick = format!("n:{id}");
        let at = placement.to_sheet(note.at);
        let height = super::derive::note_height(note);
        primitives.push(Primitive::Text {
            at,
            height,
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
                        draw_leader(
                            &mut primitives,
                            note,
                            height,
                            at,
                            tip,
                            &geometry,
                            &pick,
                            standard,
                        );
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

#[allow(clippy::too_many_arguments)]
fn draw_leader(
    primitives: &mut Vec<Primitive>,
    note: &NoteDef,
    height: f64,
    text_at: [f64; 2],
    tip: [f64; 2],
    geometry: &AnchorGeometry,
    pick: &str,
    standard: Standard,
) {
    let dim_style = || {
        Style::new(style::DIM, style::LAYERS[style::DIM as usize]).with_pick(Some(pick.to_string()))
    };
    let width = text::width(&note.text, height);
    let mid_y = text_at[1] + height * 0.5;
    let text_center = text_at[0] + width * 0.5;
    let (landing_outer, landing_inner) = if text_center >= tip[0] {
        (
            [text_at[0] - style::NOTE_LANDING_MM, mid_y],
            [text_at[0], mid_y],
        )
    } else {
        (
            [text_at[0] + width + style::NOTE_LANDING_MM, mid_y],
            [text_at[0] + width, mid_y],
        )
    };
    primitives.push(Primitive::Line {
        a: tip,
        b: landing_outer,
        style: dim_style(),
    });
    primitives.push(Primitive::Line {
        a: landing_outer,
        b: landing_inner,
        style: dim_style(),
    });
    match termination_for(geometry.class) {
        Termination::Arrow => push_arrow(primitives, tip, landing_outer, standard, dim_style()),
        Termination::Dot => primitives.push(Primitive::Circle {
            centre: tip,
            radius: style::NOTE_DOT_DIAMETER_MM * 0.5,
            style: dim_style(),
        }),
    }
}

fn push_arrow(
    primitives: &mut Vec<Primitive>,
    tip: [f64; 2],
    from: [f64; 2],
    standard: Standard,
    style: Style,
) {
    let dx = tip[0] - from[0];
    let dy = tip[1] - from[1];
    let length = (dx * dx + dy * dy).sqrt();
    if !length.is_finite() || length <= 1e-12 {
        return;
    }
    let direction = [dx / length, dy / length];
    let head = style::arrow_head(standard);
    let base = [
        tip[0] - direction[0] * head.length_mm,
        tip[1] - direction[1] * head.length_mm,
    ];
    let across = [-direction[1], direction[0]];
    let half = head.half_width_mm;
    primitives.push(Primitive::LwPolyline {
        points: vec![
            tip,
            [base[0] + across[0] * half, base[1] + across[1] * half],
            [base[0] - across[0] * half, base[1] - across[1] * half],
        ],
        closed: true,
        style,
    });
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
