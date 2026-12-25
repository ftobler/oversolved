//! What a local cut asks of the projection, and what its tool asks while the
//! user draws the border and picks the depth.
//!
//! The document side (the stored border and depth) is in
//! [`crate::doc::local_cut`].

use export_2d::{Primitive, Style};
use geom_core::fit_spline::{bezier_closest_t, bezier_eval, FitSpline};
use serde::{Deserialize, Serialize};

use crate::annotate::anchor::{self, edge_on, face_on, AnchorState};
use crate::annotate::model::{dot, scale3, Depth3};
use crate::doc::features::{Anchor, AnchorRole, DrawingFeature};
use crate::doc::local_cut::{BorderCurve, CutBoundary, CutDepth, LocalCutDef};
use crate::doc::DrawingDoc;
use crate::last_good::LastGood;
use crate::layout::{sweep_of, Placement};
use crate::projection::{EdgeGeom, Projection, SurfaceFacts};
use crate::render::{PickTarget, ProjectionSlot};
use crate::resolutions::ResolutionStore;
use crate::style;

const LOST: &str = "Local cut lost what sets its depth. Click a new depth.";

/// One local cut as the Worker gets it, in model units.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CutRequest {
    /// A point on the plane the cut goes down to.
    pub depth_origin: [f64; 3],
    /// Towards the viewer: the material on that side is removed inside the
    /// border.
    pub normal: [f64; 3],
    /// The closed border in the view's own axes, from the model origin.
    pub boundary: Vec<BorderCurve>,
    /// The bodies the Worker leaves whole.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub uncut: Vec<String>,
}

/// How deep a cut goes right now, along the view's normal.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum DepthNow {
    At(f64),
    /// The anchor has no answer yet. A cut that has been drawn before stays
    /// where it was meanwhile, so an edit elsewhere does not flash it away.
    Waiting(Option<f64>),
    /// The anchor names nothing any more; the cut stays at its last depth.
    Lost(Option<f64>),
}

impl DepthNow {
    pub(crate) fn place(self) -> Option<f64> {
        match self {
            Self::At(depth) => Some(depth),
            Self::Waiting(last) | Self::Lost(last) => last,
        }
    }

    pub(crate) fn lost_message(self) -> Option<&'static str> {
        matches!(self, Self::Lost(_)).then_some(LOST)
    }
}

/// One shown cut of a view.
pub(crate) struct ViewCut<'a> {
    pub id: &'a str,
    pub def: &'a LocalCutDef,
    pub depth: DepthNow,
}

impl ViewCut<'_> {
    fn request(&self, placement: &Placement) -> Option<CutRequest> {
        Some(CutRequest {
            depth_origin: scale3(placement.frame.n, self.depth.place()?),
            normal: placement.frame.n,
            boundary: self.def.boundary.curves().ok()?,
            uncut: self.def.uncut.clone().unwrap_or_default(),
        })
    }
}

/// The shown cuts of one view. `plain` is the view's projection without any
/// cut: a depth read from the cut picture would move with the cut it sets.
pub(crate) fn view_cuts<'a>(
    doc: &'a DrawingDoc,
    placement: &Placement,
    plain: Option<&ProjectionSlot>,
    resolutions: &ResolutionStore,
    last_good: &LastGood,
) -> Vec<ViewCut<'a>> {
    shown_cuts(doc, &placement.id)
        .map(|(id, def)| ViewCut {
            id,
            def,
            depth: depth_now(doc, id, def, placement, plain, resolutions, last_good),
        })
        .collect()
}

pub(crate) fn requests_of(cuts: &[ViewCut<'_>], placement: &Placement) -> Vec<CutRequest> {
    cuts.iter()
        .filter_map(|cut| cut.request(placement))
        .collect()
}

/// The anchors that set the depth of a view's shown cuts.
pub(crate) fn depth_anchors<'a>(
    doc: &'a DrawingDoc,
    view: &'a str,
) -> impl Iterator<Item = &'a Anchor> {
    shown_cuts(doc, view).filter_map(|(_, def)| match &def.depth {
        CutDepth::Through { anchor } => Some(anchor),
        CutDepth::At { .. } => None,
    })
}

pub(crate) fn has_cuts(doc: &DrawingDoc, view: &str) -> bool {
    shown_cuts(doc, view).next().is_some()
}

fn shown_cuts<'a, 'v>(
    doc: &'a DrawingDoc,
    view: &'v str,
) -> impl Iterator<Item = (&'a str, &'a LocalCutDef)> + use<'a, 'v> {
    doc.features
        .iter()
        .filter_map(move |feature| match feature {
            DrawingFeature::LocalCut {
                id,
                visible,
                local_cut,
                ..
            } if *visible != Some(false) && local_cut.view.target() == view => {
                Some((id.as_str(), local_cut))
            }
            _ => None,
        })
}

fn depth_now(
    doc: &DrawingDoc,
    id: &str,
    def: &LocalCutDef,
    placement: &Placement,
    plain: Option<&ProjectionSlot>,
    resolutions: &ResolutionStore,
    last_good: &LastGood,
) -> DepthNow {
    let anchor = match &def.depth {
        CutDepth::At { depth } => return DepthNow::At(*depth),
        CutDepth::Through { anchor } => anchor,
    };
    let last = last_good.local_cut(doc, id, def);
    let Some(plain) = plain else {
        return DepthNow::Waiting(last);
    };
    let answer = anchor::resolve(
        anchor,
        Some(&plain.projection),
        placement.frame,
        Some(plain.generation.as_str()),
        placement.source.doc_id.as_str(),
        resolutions,
        placement.scale,
    );
    let known = answer
        .geometry
        .filter(|geometry| geometry.model.depth == Depth3::Known);
    match (known, answer.state) {
        (Some(geometry), _) => DepthNow::At(dot(geometry.model.point, placement.frame.n)),
        (None, AnchorState::Pending) => DepthNow::Waiting(last),
        (None, _) => DepthNow::Lost(last),
    }
}

// ─── The depth pick ───

/// Why a click names no depth.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoDepth {
    /// It is on no line of the projection.
    NoLine,
    /// The line runs through many depths and has no middle to cut to: an
    /// ellipse, a free curve, the outline of a slanted round.
    Varies,
}

/// What a click on a line of the view sets the depth to: the middle of a round,
/// the nearest named point of a straight edge.
pub fn depth_anchor(
    target: &PickTarget,
    placement: &Placement,
    projection: &Projection,
    click: [f64; 2],
) -> Result<Anchor, NoDepth> {
    let make = |query: &str, instance: &Option<String>, role| Anchor {
        r#ref: query.to_string(),
        role,
        instance: instance.clone(),
    };
    match target {
        PickTarget::Edge {
            minted, instance, ..
        } => {
            let edge = projection
                .edges
                .iter()
                .find(|edge| {
                    projection.edge_query(edge) == Some(minted)
                        && projection.body_matches_instance(edge.body, instance.as_deref())
                })
                .ok_or(NoDepth::NoLine)?;
            let role = match &edge.geom {
                EdgeGeom::Line { start, end } => nearest_role(placement, *start, *end, click),
                EdgeGeom::Circle {
                    axis,
                    angle_start,
                    angle_end,
                    ..
                } => {
                    // A round seen along its axis lies at one depth, and one
                    // that goes half way round has a middle to cut to. A slanted
                    // fillet has neither.
                    let half = sweep_of(*angle_start, *angle_end) >= std::f64::consts::PI - 1e-9;
                    if half || face_on(*axis, placement.frame.n) {
                        AnchorRole::Center
                    } else {
                        AnchorRole::Mid
                    }
                }
                EdgeGeom::Ellipse { .. } | EdgeGeom::Spline { .. } => {
                    return Err(NoDepth::Varies);
                }
            };
            Ok(make(minted, instance, role))
        }
        PickTarget::Outline { face, instance, .. } | PickTarget::Thread { face, instance, .. } => {
            let row = projection
                .faces
                .iter()
                .find(|row| {
                    projection.face_query(row) == Some(face)
                        && projection.body_matches_instance(row.body, instance.as_deref())
                })
                .ok_or(NoDepth::NoLine)?;
            let has_middle = match &row.facts {
                SurfaceFacts::Sphere { .. } => true,
                SurfaceFacts::Cylinder { axis, .. }
                | SurfaceFacts::Cone { axis, .. }
                | SurfaceFacts::Torus { axis, .. } => edge_on(*axis, placement.frame.n),
                SurfaceFacts::Flat { .. } | SurfaceFacts::Freeform { .. } => false,
            };
            has_middle
                .then(|| make(face, instance, AnchorRole::Axis))
                .ok_or(NoDepth::Varies)
        }
        _ => Err(NoDepth::NoLine),
    }
}

fn nearest_role(
    placement: &Placement,
    start: [f64; 3],
    end: [f64; 3],
    click: [f64; 2],
) -> AnchorRole {
    let depth = |point| dot(point, placement.frame.n);
    if (depth(start) - depth(end)).abs() * placement.scale <= 1e-6 {
        return AnchorRole::Whole;
    }
    let mid = [0, 1, 2].map(|axis| (start[axis] + end[axis]) / 2.0);
    let away = |point| {
        let at = placement.model_to_sheet(anchor::project(placement.frame, point));
        (at[0] - click[0]).hypot(at[1] - click[1])
    };
    [
        (away(start), AnchorRole::Start),
        (away(end), AnchorRole::End),
        (away(mid), AnchorRole::Mid),
    ]
    .into_iter()
    .min_by(|a, b| a.0.total_cmp(&b.0))
    .map(|(_, role)| role)
    .expect("three candidates")
}

// ─── The border on the screen ───

/// A border while it is drawn or reshaped, on the sheet and as it would be
/// stored.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct BorderPicture {
    /// One SVG group in the paper's coordinates.
    pub svg: String,
    /// Sheet millimetres.
    pub sheet: CutBoundary,
    /// The points the border is shaped by, sheet millimetres.
    pub handles: Vec<[f64; 2]>,
    /// The boundary in the view's model units, for the document.
    pub boundary: CutBoundary,
    /// Why it cannot be stored as it is; absent when it can.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

/// What a drag of a border holds: one of its points, or the line between point
/// `side` and the next one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BorderGrab {
    Point(usize),
    Side(usize),
}

pub fn boundary_on_sheet(boundary: &CutBoundary, placement: &Placement) -> CutBoundary {
    mapped(boundary, |point| placement.model_to_sheet(point))
}

pub fn border_picture(
    sheet: CutBoundary,
    placement: &Placement,
    paper_height: f64,
) -> BorderPicture {
    let boundary = mapped(&sheet, |point| placement.sheet_to_model(point));
    let problem = boundary.curves().err();
    BorderPicture {
        svg: export_2d::svg::write_group(
            "local-cut-border",
            paper_height,
            &outline(&sheet),
            &style::table(),
            export_2d::svg::Mode::Interactive,
        ),
        handles: sheet.handles(),
        sheet,
        boundary,
        problem,
    }
}

fn mapped(boundary: &CutBoundary, to: impl Fn([f64; 2]) -> [f64; 2]) -> CutBoundary {
    match boundary {
        CutBoundary::Points(points) => CutBoundary::Points(points.iter().map(|p| to(*p)).collect()),
        CutBoundary::Rect([a, b]) => CutBoundary::Rect([to(*a), to(*b)]),
    }
}

/// Straight steps per piece of a smooth border on the screen.
const STEPS_PER_PIECE: usize = 16;

/// The line itself, also one that cannot be stored: an unfinished loop is drawn
/// straight from point to point.
fn outline(boundary: &CutBoundary) -> Vec<Primitive> {
    let thin = Style::new(style::THIN, style::LAYERS[style::THIN as usize]);
    if let CutBoundary::Points(points) = boundary {
        if let Ok(loop_) = FitSpline::closed(points) {
            let along = |piece| {
                let poles = loop_.piece(piece);
                (0..STEPS_PER_PIECE)
                    .map(move |step| bezier_eval(&poles, step as f64 / STEPS_PER_PIECE as f64))
            };
            return vec![Primitive::LwPolyline {
                points: (0..loop_.piece_count()).flat_map(along).collect(),
                closed: true,
                style: thin,
            }];
        }
    }
    let points = boundary.handles();
    if points.len() < 2 {
        return Vec::new();
    }
    vec![Primitive::LwPolyline {
        points,
        closed: matches!(boundary, CutBoundary::Rect(_)),
        style: thin,
    }]
}

/// What a press at `at` takes hold of: a point first, else the line. Boundary,
/// press and tolerance are in sheet millimetres.
pub fn border_grab(boundary: &CutBoundary, at: [f64; 2], tolerance: f64) -> Option<BorderGrab> {
    let away = |point: [f64; 2]| (point[0] - at[0]).hypot(point[1] - at[1]);
    let nearest = |distances: Vec<f64>| {
        distances
            .into_iter()
            .enumerate()
            .filter(|(_, distance)| *distance <= tolerance)
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(index, _)| index)
    };
    let points = boundary.handles().into_iter().map(away).collect();
    if let Some(index) = nearest(points) {
        return Some(BorderGrab::Point(index));
    }
    let sides = boundary
        .curves()
        .ok()?
        .iter()
        .map(|curve| match curve {
            BorderCurve::Line([a, b]) => {
                let along = [b[0] - a[0], b[1] - a[1]];
                let length2 = along[0] * along[0] + along[1] * along[1];
                let t = ((at[0] - a[0]) * along[0] + (at[1] - a[1]) * along[1]) / length2;
                let t = t.clamp(0.0, 1.0);
                away([a[0] + t * along[0], a[1] + t * along[1]])
            }
            BorderCurve::Bezier(poles) => away(bezier_eval(poles, bezier_closest_t(poles, at))),
        })
        .collect();
    nearest(sides).map(BorderGrab::Side)
}

/// The border after its held part moved to `to`. Pulling the line between two
/// points of a loop puts a new point there; a rectangle stays one.
pub fn border_dragged(boundary: &CutBoundary, grab: BorderGrab, to: [f64; 2]) -> CutBoundary {
    match boundary {
        CutBoundary::Points(points) => {
            let mut points = points.clone();
            match grab {
                BorderGrab::Point(index) => {
                    if let Some(point) = points.get_mut(index) {
                        *point = to;
                    }
                }
                BorderGrab::Side(index) => points.insert((index + 1).min(points.len()), to),
            }
            CutBoundary::Points(points)
        }
        CutBoundary::Rect([a, b]) => {
            let (mut a, mut b) = (*a, *b);
            // The corners go round from the first: a, below or above b, b,
            // below or above a. Side i runs from corner i to the next.
            match grab {
                BorderGrab::Point(0) => a = to,
                BorderGrab::Point(1) => (b[0], a[1]) = (to[0], to[1]),
                BorderGrab::Point(2) => b = to,
                BorderGrab::Point(_) => (a[0], b[1]) = (to[0], to[1]),
                BorderGrab::Side(0) => a[1] = to[1],
                BorderGrab::Side(1) => b[0] = to[0],
                BorderGrab::Side(2) => b[1] = to[1],
                BorderGrab::Side(_) => a[0] = to[0],
            }
            CutBoundary::Rect([a, b])
        }
    }
}
