//! What the section view tool asks while the user points: where a cut line
//! through the pointer would run, and what it holds on to there.
//!
//! Pure over one projection and its placement, like [`crate::annotate::anchor_at`].
//! The answer is a stored [`SectionLine`] per orientation, because the tool only
//! learns the orientation from where the section is placed afterwards.

use serde::Serialize;

use crate::annotate::anchor::{
    edge_geometry, edge_on, face_on, project, AnchorAnswer, AnchorState,
};
use crate::annotate::body_shown;
use crate::annotate::model::{cross, length3, normalised, sub3};
use crate::doc::features::{
    Anchor, AnchorRole, LineOrientation, SectionLine, SectionLineLabels, Side,
};
use crate::frames::Vec3;
use crate::layout::{curve_bbox, sweep_of, Placement};
use crate::projection::{EdgeGeom, Projection, SurfaceFacts};
use crate::section::{section_line_primitives, DrawnLine};
use crate::style;

/// Two candidates this close along the perpendicular give the same cut.
const SAME_CUT_MM: f64 = 1e-6;

/// The least sweep of a round a cut is meant for. A fillet has a centre and an
/// axis too, but nobody cuts through one: it would only pull the line off the
/// edge beside it.
const HALF_TURN: f64 = std::f64::consts::PI - 1e-9;

/// How far off a face's axis a circle's centre may lie, in model millimetres, to
/// still belong to that round.
const COAXIAL_MM: f64 = 1e-4;

/// One cut line through the pointer.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SectionLineOption {
    pub line: SectionLine,
    /// Sheet millimetres from the parent's annotation origin along the line's
    /// perpendicular, the unit [`crate::section::section_line_primitives`] draws.
    pub coordinate: f64,
    /// The line's two ends on the sheet.
    pub segment: [[f64; 2]; 2],
    /// The sheet point the line holds on to; absent on a free line.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snapped: Option<[f64; 2]>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SectionLineAt {
    pub vertical: SectionLineOption,
    pub horizontal: SectionLineOption,
}

/// Something a line can hold on to: a point, or an axis running along the line.
struct Candidate {
    anchor: Anchor,
    /// Sheet millimetres.
    at: [f64; 2],
    /// The one orientation an axis suits; a point suits both.
    only: Option<LineOrientation>,
    /// A centre or an axis is what a cut is usually meant for, so it wins a tie
    /// with an edge's point.
    centre: bool,
}

/// The cut lines through sheet point `pointer`. A line moves onto a candidate
/// that is at most `tolerance` sheet millimetres beside it; zero snaps nothing.
pub fn section_line_at(
    placement: &Placement,
    projection: &Projection,
    pointer: [f64; 2],
    tolerance: f64,
) -> SectionLineAt {
    let candidates = if tolerance > 0.0 {
        candidates(placement, projection, pointer, tolerance)
    } else {
        Vec::new()
    };
    let option = |orientation| line_option(placement, &candidates, pointer, tolerance, orientation);
    SectionLineAt {
        vertical: option(LineOrientation::Vertical),
        horizontal: option(LineOrientation::Horizontal),
    }
}

fn line_option(
    placement: &Placement,
    candidates: &[Candidate],
    pointer: [f64; 2],
    tolerance: f64,
    orientation: LineOrientation,
) -> SectionLineOption {
    let axis = orientation.position_axis();
    let mut best: Option<(&Candidate, Rank)> = None;
    for candidate in candidates {
        if candidate.only.is_some_and(|only| only != orientation) {
            continue;
        }
        let rank = Rank::of(candidate, pointer, axis, tolerance);
        if rank.beside <= tolerance && best.as_ref().is_none_or(|(_, seen)| rank.beats(seen)) {
            best = Some((candidate, rank));
        }
    }
    let (line, position, snapped) = match best {
        Some((candidate, _)) => {
            let mut at = candidate.at;
            // An axis has no point of its own: the mark goes beside the pointer.
            if candidate.only.is_some() {
                at[1 - axis] = pointer[1 - axis];
            }
            let line = SectionLine::Through {
                orientation,
                anchor: candidate.anchor.clone(),
            };
            (line, candidate.at[axis], Some(at))
        }
        None => {
            let line = SectionLine::At {
                orientation,
                position: placement.sheet_to_model(pointer)[axis] - placement.box_centre[axis],
            };
            (line, pointer[axis], None)
        }
    };
    let coordinate = position - placement.origin_on_sheet[axis];
    SectionLineOption {
        line,
        coordinate,
        segment: DrawnLine {
            orientation,
            coordinate,
            ends: None,
        }
        .segment(placement),
        snapped,
    }
}

/// A cut line as the drawing will show it, as one SVG group in the paper's
/// coordinates, for a line that is not in the document yet.
pub fn preview_svg(
    letter: &str,
    line: DrawnLine,
    from: Side,
    parent: &Placement,
    line_labels: Option<SectionLineLabels>,
    paper_height: f64,
) -> String {
    let drawing = section_line_primitives(letter, line, from, parent, line_labels);
    export_2d::svg::write_group(
        "section-line-preview",
        paper_height,
        &drawing.primitives,
        &style::table(),
        export_2d::svg::Mode::Interactive,
    )
}

struct Rank {
    /// The pointer is on the candidate itself, not only in line with it.
    on_it: bool,
    beside: f64,
    centre: bool,
    along: f64,
}

impl Rank {
    fn of(candidate: &Candidate, pointer: [f64; 2], axis: usize, tolerance: f64) -> Self {
        let beside = (candidate.at[axis] - pointer[axis]).abs();
        let along = if candidate.only.is_some() {
            0.0
        } else {
            (candidate.at[1 - axis] - pointer[1 - axis]).abs()
        };
        Self {
            on_it: beside.hypot(along) <= tolerance,
            beside,
            centre: candidate.centre,
            along,
        }
    }

    fn beats(&self, other: &Self) -> bool {
        if self.on_it != other.on_it {
            return self.on_it;
        }
        if (self.beside - other.beside).abs() > SAME_CUT_MM {
            return self.beside < other.beside;
        }
        if self.centre != other.centre {
            return self.centre;
        }
        self.along < other.along
    }
}

fn candidates(
    placement: &Placement,
    projection: &Projection,
    pointer: [f64; 2],
    tolerance: f64,
) -> Vec<Candidate> {
    let mut out = Vec::new();
    let DrawnEdges { drawn, near } = drawn_edges(placement, projection, pointer, tolerance);
    for (index, edge) in projection.edges.iter().enumerate() {
        let Some(query) = projection
            .edge_query(edge)
            .filter(|query| !query.is_empty())
        else {
            continue;
        };
        if !row_shown(placement, projection, edge.body) {
            continue;
        }
        for (role, centre) in edge_roles(placement, &edge.geom) {
            // A centre pulls from anywhere along the line, but only one the
            // reader can see; the other points only where the pointer is.
            if !(if centre { drawn[index] } else { near[index] }) {
                continue;
            }
            let Some(AnchorAnswer {
                state: AnchorState::Resolved,
                geometry: Some(geometry),
                ..
            }) = edge_geometry(placement.frame, edge.body, &edge.geom, &role)
            else {
                continue;
            };
            out.push(Candidate {
                anchor: anchor(projection, edge.body, query, role),
                at: placement.model_to_sheet(geometry.point),
                only: None,
                centre,
            });
        }
    }
    // An axis seen from the side stays a candidate even with hidden lines off:
    // a bore nobody can see is the usual reason to cut there.
    for face in &projection.faces {
        let (SurfaceFacts::Cylinder { origin, axis, .. } | SurfaceFacts::Cone { origin, axis, .. }) =
            &face.facts
        else {
            continue;
        };
        let Some(query) = projection
            .face_query(face)
            .filter(|query| !query.is_empty())
        else {
            continue;
        };
        let only = if face_on(*axis, placement.frame.y) {
            LineOrientation::Vertical
        } else if face_on(*axis, placement.frame.x) {
            LineOrientation::Horizontal
        } else {
            continue;
        };
        if row_shown(placement, projection, face.body)
            && goes_half_round(projection, face.body, *origin, *axis)
        {
            out.push(Candidate {
                anchor: anchor(projection, face.body, query, AnchorRole::Axis),
                at: placement.model_to_sheet(project(placement.frame, *origin)),
                only: Some(only),
                centre: true,
            });
        }
    }
    out
}

/// The points of one edge a cut can hold on to, and whether each is a centre.
fn edge_roles(placement: &Placement, geom: &EdgeGeom) -> Vec<(AnchorRole, bool)> {
    let ends = [AnchorRole::Start, AnchorRole::End, AnchorRole::Mid];
    let points = || ends.iter().cloned().map(|role| (role, false)).collect();
    match geom {
        EdgeGeom::Line { .. } => points(),
        EdgeGeom::Circle {
            axis,
            angle_start,
            angle_end,
            ..
        } => {
            let sweep = sweep_of(*angle_start, *angle_end);
            let full = sweep >= std::f64::consts::TAU - 1e-9;
            if face_on(*axis, placement.frame.n) {
                let mut roles: Vec<(AnchorRole, bool)> = if full { Vec::new() } else { points() };
                if sweep >= HALF_TURN {
                    roles.push((AnchorRole::Center, true));
                }
                roles
            } else if full && edge_on(*axis, placement.frame.n) {
                points()
            } else {
                Vec::new()
            }
        }
        EdgeGeom::Ellipse { .. } | EdgeGeom::Spline { .. } => Vec::new(),
    }
}

/// Whether a round about this axis goes at least half way round, told by the
/// circles that bound it: the face row itself does not carry its sweep.
fn goes_half_round(projection: &Projection, body: u32, origin: Vec3, axis: Vec3) -> bool {
    projection.edges.iter().any(|edge| {
        let EdgeGeom::Circle {
            center,
            axis: turn,
            angle_start,
            angle_end,
            ..
        } = &edge.geom
        else {
            return false;
        };
        edge.body == body
            && sweep_of(*angle_start, *angle_end) >= HALF_TURN
            && face_on(*turn, axis)
            && normalised(axis)
                .is_some_and(|along| length3(cross(sub3(*center, origin), along)) <= COAXIAL_MM)
    })
}

/// Per edge row, judged by the pieces the view really draws.
struct DrawnEdges {
    /// The view draws some of it.
    drawn: Vec<bool>,
    /// The pointer is at one of those pieces.
    near: Vec<bool>,
}

fn drawn_edges(
    placement: &Placement,
    projection: &Projection,
    pointer: [f64; 2],
    tolerance: f64,
) -> DrawnEdges {
    let point = placement.sheet_to_model(pointer);
    let reach = tolerance / placement.scale;
    let mut drawn = vec![false; projection.edges.len()];
    let mut near = drawn.clone();
    for segment in &projection.segments {
        let index = segment.source as usize;
        if segment.source_kind != 0
            || index >= drawn.len()
            || near[index]
            || style::segment_style(segment.class, placement.options).is_none()
        {
            continue;
        }
        drawn[index] = true;
        let bbox = curve_bbox(&segment.curve);
        near[index] = (0..2).all(|axis| {
            point[axis] >= bbox.min[axis] - reach && point[axis] <= bbox.max[axis] + reach
        });
    }
    DrawnEdges { drawn, near }
}

/// Whether the view draws this body at all.
fn row_shown(placement: &Placement, projection: &Projection, body: u32) -> bool {
    let instance_shown = || {
        let Some(instances) = placement.instances.as_deref() else {
            return true;
        };
        projection
            .bodies
            .get(body as usize)
            .and_then(|row| projection.body_instance_path(row))
            .is_some_and(|path| instances.iter().any(|wanted| wanted == path))
    };
    body_shown(projection, body, placement.bodies.as_deref()) && instance_shown()
}

fn anchor(projection: &Projection, body: u32, query: &str, role: AnchorRole) -> Anchor {
    Anchor {
        r#ref: query.to_string(),
        role,
        instance: projection
            .bodies
            .get(body as usize)
            .and_then(|row| projection.body_instance_path(row))
            .map(str::to_string),
    }
}
