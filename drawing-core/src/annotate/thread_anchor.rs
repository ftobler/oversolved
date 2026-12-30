//! Resolving an anchor on a drawn thread line.
//!
//! The anchor names the bore face and a part of the thread's representation;
//! the geometry comes from the projection's thread table, so a dimension on it
//! follows the model from M6 to M8 as it follows an edge that moves.

use std::f64::consts::TAU;

use crate::doc::features::{Anchor, AnchorRole, ThreadPart};
use crate::frames::ViewFrame;
use crate::layout::ellipse_point;
use crate::projection::{Curve2d, Projection};

use super::anchor::{
    circle_geometry, line_between, midpoint, project, AnchorAnswer, AnchorClass, AnchorGeometry,
};
use super::model::{line3_between, midpoint3, Depth3, Model3};
use super::thread::{SeenThread, ThreadView};

/// What a diameter needs to know of the thread it is hung on.
#[derive(Clone, Debug, PartialEq)]
pub struct ThreadMajor {
    /// The thread table's row, which tells whether two anchors are one thread.
    pub(super) row: usize,
    /// The thread as the part names it (`M6x1`), which the dimension prints.
    pub(super) designation: Option<String>,
    pub(super) radius: f64,
    /// Both major lines' ends where the view sees the bore from the side.
    pub(super) lines: Option<[[[f64; 2]; 2]; 2]>,
}

/// The thread on the bore face an anchor names, and its row in the table.
fn seen<'a>(
    projection: &'a Projection,
    frame: ViewFrame,
    minted: &str,
    instance: Option<&str>,
) -> Option<(usize, SeenThread<'a>)> {
    projection
        .threads
        .iter()
        .enumerate()
        .find_map(|(row, thread)| {
            let face = projection.faces.get(thread.face as usize)?;
            let named = projection.body_matches_instance(face.body, instance)
                && projection.face_query(face) == Some(minted);
            Some((
                row,
                SeenThread::new(projection, thread, frame).filter(|_| named)?,
            ))
        })
}

/// The geometry of one thread part, or `None` when the face has no thread.
pub(super) fn thread(
    projection: &Projection,
    frame: ViewFrame,
    minted: &str,
    part: ThreadPart,
    instance: Option<&str>,
) -> Option<AnchorAnswer> {
    let (row, seen) = seen(projection, frame, minted, instance)?;
    let face = seen.row.face as usize;
    let body = projection.faces[face].body;
    let ends = |part| {
        seen.span(part)
            .map(|span| span.map(|end| project(frame, end)))
    };
    let major = (part != ThreadPart::End).then(|| ThreadMajor {
        row,
        designation: projection.thread_name(seen.row),
        radius: seen.row.major,
        lines: ends(ThreadPart::Major)
            .zip(ends(ThreadPart::MajorB))
            .map(|(first, second)| [first, second]),
    });
    if seen.view == ThreadView::Side {
        let span3 = seen.span(part)?;
        let span = ends(part)?;
        return Some(AnchorAnswer::resolved(AnchorGeometry {
            point: midpoint(span[0], span[1]),
            line: line_between(span[0], span[1]),
            circle: None,
            arc_span: None,
            span: Some(span),
            axis: None,
            body,
            face: Some(face),
            class: AnchorClass::Line,
            thread: major,
            model: Model3 {
                point: midpoint3(span3[0], span3[1]),
                line: line3_between(span3[0], span3[1]),
                span: Some(span3),
                circle: None,
                depth: Depth3::Known,
            },
        }));
    }
    let Some(curve) = seen.curve(part) else {
        return Some(AnchorAnswer::unresolved(
            "its thread end is not drawn in this view",
        ));
    };
    // The thread circle is whole; only its picture leaves a quarter open. An
    // external thread's arc sits at the minor radius, inside the shaft outline.
    let mut answer = circle_geometry(
        frame,
        body,
        seen.centre(),
        seen.thread_radius(),
        seen.axis,
        frame.x,
        0.0,
        TAU,
        &AnchorRole::Whole,
    );
    if let Some(geometry) = &mut answer.geometry {
        geometry.face = Some(face);
        geometry.arc_span = drawn_span(&curve);
        geometry.thread = major;
    }
    Some(answer)
}

/// The screen angles between which the arc is drawn, so a radius leader to the
/// open quarter overreaches the arc as it does on any other.
fn drawn_span(curve: &Curve2d) -> Option<(f64, f64)> {
    let polar =
        |centre: [f64; 2], point: [f64; 2]| (point[1] - centre[1]).atan2(point[0] - centre[0]);
    let (start, end) = match curve {
        Curve2d::Arc {
            angle_start,
            angle_end,
            ..
        } => (*angle_start, *angle_end),
        Curve2d::Ellipse {
            center,
            a,
            b,
            rotation,
            t0,
            t1,
        } => {
            let at = |t| polar(*center, ellipse_point(*center, *a, *b, *rotation, t));
            (at(*t0), at(*t1))
        }
        Curve2d::Line { .. } | Curve2d::Polyline { .. } => return None,
    };
    let start = start.rem_euclid(TAU);
    Some((start, start + (end - start).rem_euclid(TAU)))
}

/// The line the view has for an anchored thread part, for a leader to touch.
pub(super) fn thread_curve(
    projection: &Projection,
    frame: ViewFrame,
    minted: &str,
    part: ThreadPart,
    instance: Option<&str>,
) -> Option<Curve2d> {
    seen(projection, frame, minted, instance)?.1.curve(part)
}

/// What a centre mark on a thread line marks: the bore it is cut into. Seen
/// along its axis that is the bore's own circle, from the side the bore face.
/// An oblique view takes no centre mark.
pub(super) fn centre_mark_anchor(
    projection: &Projection,
    frame: ViewFrame,
    minted: &str,
    instance: Option<&str>,
) -> Option<Anchor> {
    let (_, seen) = seen(projection, frame, minted, instance)?;
    let (query, role) = match seen.view {
        ThreadView::Side => (minted, AnchorRole::Axis),
        ThreadView::End => {
            let edge = projection.edges.get(seen.front_rim(projection)?)?;
            (projection.edge_query(edge)?, AnchorRole::Center)
        }
        ThreadView::Oblique => return None,
    };
    Some(Anchor {
        r#ref: query.to_string(),
        role,
        instance: instance.map(str::to_string),
    })
}
