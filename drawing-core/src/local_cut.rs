//! What a local cut asks of the projection, and what its tool asks while the
//! user draws and reshapes the border.
//!
//! The document side (the stored border and depth) is in
//! [`crate::doc::local_cut`].

use export_2d::{Primitive, Style};
use serde::{Deserialize, Serialize};

use crate::annotate::model::scale3;
use crate::doc::features::DrawingFeature;
use crate::doc::local_cut::{border_edges, LocalCutDef};
use crate::doc::DrawingDoc;
use crate::layout::Placement;
use crate::projection::{Curve2d, Projection};
use crate::render::ProjectionSlot;
use crate::style;

/// One local cut as the Worker gets it, in model units.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct CutRequest {
    /// A point on the plane the cut goes down to.
    pub depth_origin: [f64; 3],
    /// Towards the viewer: the material on that side is removed inside the
    /// border.
    pub normal: [f64; 3],
    /// The closed border in the view's own axes, from the model origin, as
    /// straight edges between neighbouring corners.
    pub boundary: Vec<[[f64; 2]; 2]>,
    /// The bodies the Worker leaves whole.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub uncut: Vec<String>,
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

/// The cuts of one view as requests, or none while its uncut projection has
/// not told us where the front is. A depth is measured from that front: the
/// nearest point of the part to the viewer along the view normal.
pub(crate) fn requests(
    doc: &DrawingDoc,
    placement: &Placement,
    plain: Option<&ProjectionSlot>,
) -> Vec<CutRequest> {
    let Some(projection) = plain.map(|slot| &slot.projection) else {
        return Vec::new();
    };
    let Some([near, _far]) = depth_range(projection) else {
        return Vec::new();
    };
    shown_cuts(doc, &placement.id)
        .filter_map(|(_, def)| request(def, placement, near))
        .collect()
}

fn depth_range(projection: &Projection) -> Option<[f64; 2]> {
    projection
        .depth_extent
        .map(|extent| [extent.near, extent.far])
}

/// Whether a drawn break line of `projection` lies on this border, within
/// `tolerance`. A cut with none of them has no visible trace and shows its
/// dashed border on the screen.
pub(crate) fn border_traced(
    boundary: &[[f64; 2]],
    projection: &Projection,
    tolerance: f64,
) -> bool {
    if boundary.len() < 3 {
        return false;
    }
    let edges: Vec<[[f64; 2]; 2]> = (0..boundary.len())
        .map(|index| [boundary[index], boundary[(index + 1) % boundary.len()]])
        .collect();
    projection.segments.iter().any(|segment| {
        if !style::is_break(segment.class) || segment.class & 0x01 == 0 {
            return false;
        }
        match &segment.curve {
            Curve2d::Line { p0, p1 } => leg_on_border(*p0, *p1, &edges, tolerance),
            Curve2d::Polyline { points } => points
                .windows(2)
                .any(|leg| leg_on_border(leg[0], leg[1], &edges, tolerance)),
            _ => false,
        }
    })
}

/// The kernel's `borderTolerance`, in model units: a hundredth of a
/// millimetre, or finer on the smallest of the view's cuts.
pub(crate) fn border_tolerance(boundaries: &[&[[f64; 2]]], unit_to_mm: f64) -> f64 {
    let mut size = f64::INFINITY;
    for boundary in boundaries {
        let mut low = [f64::MAX; 2];
        let mut high = [f64::MIN; 2];
        for point in *boundary {
            for axis in 0..2 {
                low[axis] = low[axis].min(point[axis]);
                high[axis] = high[axis].max(point[axis]);
            }
        }
        let extent = (high[0] - low[0]).min(high[1] - low[1]).max(0.0);
        size = size.min(extent);
    }
    let size = if size.is_finite() { size } else { 0.0 };
    let unit = if unit_to_mm.is_finite() && unit_to_mm > 0.0 {
        unit_to_mm
    } else {
        1.0
    };
    (0.01 / unit).min(size / 2000.0)
}

/// Whether the straight leg `a..b` lies along the border within `tolerance`.
/// Samples along it rather than one edge so a collinear corner the kernel
/// merged into one wall does not split a break line.
fn leg_on_border(a: [f64; 2], b: [f64; 2], edges: &[[[f64; 2]; 2]], tolerance: f64) -> bool {
    (0..=4).all(|step| {
        let t = step as f64 / 4.0;
        let point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        edges
            .iter()
            .any(|[from, to]| point_segment_distance(point, *from, *to) <= tolerance)
    })
}

fn point_segment_distance(point: [f64; 2], from: [f64; 2], to: [f64; 2]) -> f64 {
    let along = [to[0] - from[0], to[1] - from[1]];
    let length2 = along[0] * along[0] + along[1] * along[1];
    let t = if length2 > 0.0 {
        (((point[0] - from[0]) * along[0] + (point[1] - from[1]) * along[1]) / length2)
            .clamp(0.0, 1.0)
    } else {
        0.0
    };
    let nearest = [from[0] + t * along[0], from[1] + t * along[1]];
    (point[0] - nearest[0]).hypot(point[1] - nearest[1])
}

fn request(def: &LocalCutDef, placement: &Placement, front: f64) -> Option<CutRequest> {
    if !def.depth.is_finite() || def.depth <= 0.0 || !front.is_finite() {
        return None;
    }
    Some(CutRequest {
        depth_origin: scale3(placement.frame.n, front - def.depth),
        normal: placement.frame.n,
        boundary: border_edges(&def.boundary).ok()?,
        uncut: def.uncut.clone().unwrap_or_default(),
    })
}

// ─── The border on the screen ───

/// A border while it is drawn or reshaped, on the sheet and as it would be
/// stored.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct BorderPicture {
    /// One SVG group in the paper's coordinates.
    pub svg: String,
    /// Sheet millimetres.
    pub sheet: Vec<[f64; 2]>,
    /// The points the border is shaped by, sheet millimetres.
    pub handles: Vec<[f64; 2]>,
    /// The boundary in the view's model units, for the document.
    pub boundary: Vec<[f64; 2]>,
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

pub fn boundary_on_sheet(boundary: &[[f64; 2]], placement: &Placement) -> Vec<[f64; 2]> {
    boundary
        .iter()
        .map(|point| placement.model_to_sheet(*point))
        .collect()
}

pub fn border_picture(
    sheet: Vec<[f64; 2]>,
    placement: &Placement,
    paper_height: f64,
) -> BorderPicture {
    let boundary: Vec<[f64; 2]> = sheet
        .iter()
        .map(|point| placement.sheet_to_model(*point))
        .collect();
    let problem = border_edges(&boundary).err();
    BorderPicture {
        svg: export_2d::svg::write_group(
            "local-cut-border",
            paper_height,
            &outline(&sheet),
            &style::table(),
            export_2d::svg::Mode::Interactive,
        ),
        handles: sheet.clone(),
        sheet,
        boundary,
        problem,
    }
}

/// The line itself, also one that cannot be stored: an unfinished loop is drawn
/// straight from point to point, and a closed one joins its last corner to its
/// first.
fn outline(points: &[[f64; 2]]) -> Vec<Primitive> {
    if points.len() < 2 {
        return Vec::new();
    }
    let thin = Style::new(style::THIN, style::LAYERS[style::THIN as usize]);
    vec![Primitive::LwPolyline {
        points: points.to_vec(),
        closed: points.len() >= 3,
        style: thin,
    }]
}

/// What a press at `at` takes hold of: a point first, else the line. Boundary,
/// press and tolerance are in sheet millimetres.
pub fn border_grab(boundary: &[[f64; 2]], at: [f64; 2], tolerance: f64) -> Option<BorderGrab> {
    let away = |point: [f64; 2]| (point[0] - at[0]).hypot(point[1] - at[1]);
    let nearest = |distances: Vec<f64>| {
        distances
            .into_iter()
            .enumerate()
            .filter(|(_, distance)| *distance <= tolerance)
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .map(|(index, _)| index)
    };
    let points = boundary.iter().copied().map(away).collect();
    if let Some(index) = nearest(points) {
        return Some(BorderGrab::Point(index));
    }
    if boundary.len() < 2 {
        return None;
    }
    let sides = (0..boundary.len())
        .map(|index| {
            let a = boundary[index];
            let b = boundary[(index + 1) % boundary.len()];
            let along = [b[0] - a[0], b[1] - a[1]];
            let length2 = along[0] * along[0] + along[1] * along[1];
            let t =
                (((at[0] - a[0]) * along[0] + (at[1] - a[1]) * along[1]) / length2).clamp(0.0, 1.0);
            away([a[0] + t * along[0], a[1] + t * along[1]])
        })
        .collect();
    nearest(sides).map(BorderGrab::Side)
}

/// The border after its held part moved to `to`. Pulling a line puts a new
/// corner there; dropping a corner within `tolerance` of a neighbour removes
/// it, as long as three corners are left.
pub fn border_dragged(
    boundary: &[[f64; 2]],
    grab: BorderGrab,
    to: [f64; 2],
    tolerance: f64,
) -> Vec<[f64; 2]> {
    let mut points = boundary.to_vec();
    match grab {
        BorderGrab::Point(index) => {
            let count = points.len();
            if index >= count {
                return points;
            }
            if count > 3 && tolerance >= 0.0 {
                let prev = points[(index + count - 1) % count];
                let next = points[(index + 1) % count];
                let near =
                    |point: [f64; 2]| (point[0] - to[0]).hypot(point[1] - to[1]) <= tolerance;
                if near(prev) || near(next) {
                    points.remove(index);
                    return points;
                }
            }
            points[index] = to;
        }
        BorderGrab::Side(index) => {
            if index < points.len() {
                points.insert(index + 1, to);
            }
        }
    }
    points
}
