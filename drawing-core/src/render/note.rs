//! Notes and texts: the text itself, and a note's leader line that bends into
//! an underline and ends in an arrow, a dot or nothing at its tip. A view note's
//! tip may sit on an element, resolved here; a free tip is drawn where it is
//! stored.

use export_2d::text;
use export_2d::{Primitive, Style};

use crate::annotate::{self, AnchorState, GrabPoint, GrabShapes, GrabSlot};
use crate::doc::features::{Anchor, LeaderStyle, TextItem};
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
        grabs,
    } = &mut derived;
    for item in items {
        let at = placement.to_sheet(item.at);
        let text = item_text(item, projection);
        push_text(primitives, picks, item, &text, at);
        let Some(leader) = item.leader else {
            grabs.push(grab(item, &text, at, None));
            continue;
        };
        let stored = placement.to_sheet(leader.at);
        let tip = match leader.anchor {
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
        grabs.push(grab(item, &text, at, Some(tip.unwrap_or(stored))));
        let (status, message) = match tip {
            Ok(tip) => {
                let leader_style = leader.styles.leader_style;
                push_leader(primitives, item, &text, leader_style, at, tip);
                ("ok", None)
            }
            // No line may claim a target that is gone.
            Err((status, message)) => (status, Some(message.to_string())),
        };
        reports.push(NoteReport {
            id: item.id.to_string(),
            view: Some(placement.id.clone()),
            status,
            message,
            styles: leader.styles,
        });
    }
    derived
}

/// The notes and texts of a sheet. A sheet note's tip is always free, so there
/// is nothing to resolve and nothing to report.
pub(super) fn sheet_items(
    primitives: &mut Vec<Primitive>,
    picks: &mut Vec<(String, PickTarget)>,
    grabs: &mut Vec<(String, GrabShapes)>,
    items: &[TextItem<'_>],
) {
    for item in items {
        let text = item_text(item, None);
        push_text(primitives, picks, item, &text, item.at);
        grabs.push(grab(
            item,
            &text,
            item.at,
            item.leader.map(|leader| leader.at),
        ));
        if let Some(leader) = item.leader {
            let leader_style = leader.styles.leader_style;
            push_leader(primitives, item, &text, leader_style, item.at, leader.at);
        }
    }
}

/// The words a note prints: its typed text, or when it has none, the surface
/// mark name its anchor carries in this view. A mark note therefore follows a
/// changed pitch or pattern until the user types a text of their own.
fn item_text(item: &TextItem<'_>, projection: Option<&Projection>) -> String {
    if let Some(text) = item.text {
        return text.to_string();
    }
    let Some(anchor) = item
        .leader
        .as_ref()
        .and_then(|leader| leader.anchor.as_ref())
    else {
        return String::new();
    };
    if !anchor.role.is_mark() {
        return String::new();
    }
    let Some(projection) = projection else {
        return String::new();
    };
    mark_text(projection, anchor).unwrap_or_default()
}

fn mark_text(projection: &Projection, anchor: &Anchor) -> Option<String> {
    projection.threads.iter().find_map(|row| {
        let face = projection.faces.get(row.face as usize)?;
        let same = projection.body_matches_instance(face.body, anchor.instance.as_deref())
            && projection.face_query(face) == Some(anchor.r#ref.as_str());
        same.then(|| projection.thread_name(row)).flatten()
    })
}

/// A view's own title. Every view with a title is a pick target of its own; a
/// projected view has none and shares its parent's name.
pub(super) fn push_view_label(
    derived: &mut DerivedNotes,
    doc: &DrawingDoc,
    placement: &Placement,
    label: &ViewLabel,
) {
    let draggable = doc.feature(&placement.id).is_some_and(|feature| {
        matches!(
            feature,
            crate::doc::features::DrawingFeature::BaseView { .. }
                | crate::doc::features::DrawingFeature::SectionView { .. }
                | crate::doc::features::DrawingFeature::DetailView { .. }
        )
    });
    let pick = draggable.then(|| format!("vl:{}", placement.id));
    derived.primitives.push(label.primitive(pick.clone()));
    if let Some(pick) = pick {
        let view = placement.id.clone();
        let at = label.centre;
        derived.grabs.push((view.clone(), label.grab_shapes()));
        derived
            .picks
            .push((pick, PickTarget::ViewLabel { view, at }));
    }
}

/// What a drag can take hold of on a note or a text: its words, and the tip of
/// its leader. A lost target leaves the tip where it was stored, since
/// dragging it is the repair.
fn grab(
    item: &TextItem<'_>,
    text: &str,
    at: [f64; 2],
    tip: Option<[f64; 2]>,
) -> (String, GrabShapes) {
    let shapes = GrabShapes {
        text: annotate::note_box(at, text),
        points: tip
            .map(|at| GrabPoint {
                at,
                slot: GrabSlot::Tip,
                keeps: None,
            })
            .into_iter()
            .collect(),
    };
    (item.id.to_string(), shapes)
}

/// The pick of a note's or a text's own shapes.
fn item_pick(item: &TextItem<'_>) -> String {
    format!("n:{}", item.id)
}

fn push_text(
    primitives: &mut Vec<Primitive>,
    picks: &mut Vec<(String, PickTarget)>,
    item: &TextItem<'_>,
    text: &str,
    at: [f64; 2],
) {
    let pick = item_pick(item);
    primitives.push(Primitive::Text {
        at,
        height: style::TEXT_NORMAL_MM,
        text: text.to_string(),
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
    item: &TextItem<'_>,
    text: &str,
    leader_style: LeaderStyle,
    text_at: [f64; 2],
    tip: [f64; 2],
) {
    let height = style::TEXT_NORMAL_MM;
    let width = text::width(text, height);
    let last_line = text.matches('\n').count() as f64;
    let y = text_at[1] - last_line * height * text::LINE_ADVANCE - style::NOTE_UNDERLINE_GAP_MM;
    let left = [text_at[0], y];
    let right = [text_at[0] + width, y];
    let near = if text_at[0] + width * 0.5 >= tip[0] {
        left
    } else {
        right
    };
    let pen =
        Style::new(style::DIM, style::LAYERS[style::DIM as usize]).with_pick(Some(item_pick(item)));
    for (a, b) in [(tip, near), (left, right)] {
        primitives.push(Primitive::Line {
            a,
            b,
            style: pen.clone(),
        });
    }
    primitives.extend(symbol(leader_style, tip, near, pen));
}

/// The symbol at the tip of a leader that comes from `from`. A leader shorter
/// than an arrowhead has none: the head would run over the underline and the
/// words.
fn symbol(
    leader_style: LeaderStyle,
    tip: [f64; 2],
    from: [f64; 2],
    pen: Style,
) -> Option<Primitive> {
    match leader_style {
        LeaderStyle::None => None,
        LeaderStyle::Arrow => {
            let along = [tip[0] - from[0], tip[1] - from[1]];
            if along[0].hypot(along[1]) < style::arrow_head().length_mm {
                return None;
            }
            let points = annotate::arrow_points(tip, along)?;
            Some(Primitive::LwPolyline {
                points: points.to_vec(),
                closed: true,
                style: pen,
            })
        }
        LeaderStyle::Dot => Some(Primitive::Circle {
            centre: tip,
            radius: style::NOTE_DOT_DIAMETER_MM * 0.5,
            style: pen,
        }),
    }
}
