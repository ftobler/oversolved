//! Model-to-sheet placement for views and their view-local annotations.
//!
//! `sheet = at + scale * unit_to_mm * (u, v)`, where `at` is the centre of the
//! projection's 2D bounding box and `(u, v)` are the DVP's view coordinates.
//! The view therefore places its picture, not its model origin. Annotations are
//! measured from the projected model origin instead:
//! `origin_on_sheet = at - scale * unit_to_mm * box_centre`, so a part that grows
//! on one side recentres the view and still leaves a note against its geometry.
//! A section is the exception on the axis it shares with its parent: there its
//! model origin sits on the parent's and `at` follows ([`align_sections`]).

use std::collections::HashMap;
use std::f64::consts::{PI, TAU};

use serde::Serialize;

use crate::doc::features::{DrawingFeature, HlrAlgo, Ratio, Side, SourceRef, ViewOrientation};
use crate::doc::DrawingDoc;
use crate::frames::ViewFrame;
use crate::projection::{Curve2d, Projection};
use crate::style::LineOptions;

/// An axis-aligned box in view or sheet coordinates.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bbox {
    pub min: [f64; 2],
    pub max: [f64; 2],
}

impl Bbox {
    pub fn centre(self) -> [f64; 2] {
        [
            (self.min[0] + self.max[0]) * 0.5,
            (self.min[1] + self.max[1]) * 0.5,
        ]
    }

    pub fn size(self) -> [f64; 2] {
        [self.max[0] - self.min[0], self.max[1] - self.min[1]]
    }

    pub fn include(&mut self, point: [f64; 2]) {
        self.min[0] = self.min[0].min(point[0]);
        self.min[1] = self.min[1].min(point[1]);
        self.max[0] = self.max[0].max(point[0]);
        self.max[1] = self.max[1].max(point[1]);
    }

    fn empty() -> Bbox {
        Bbox {
            min: [f64::INFINITY, f64::INFINITY],
            max: [f64::NEG_INFINITY, f64::NEG_INFINITY],
        }
    }

    /// Whether a circle's square around `centre` touches this box.
    pub fn near_circle(self, centre: [f64; 2], radius: f64) -> bool {
        [0, 1].iter().all(|&axis| {
            self.min[axis] <= centre[axis] + radius && self.max[axis] >= centre[axis] - radius
        })
    }

    fn is_empty(self) -> bool {
        self.min[0] > self.max[0] || self.min[1] > self.max[1]
    }
}

/// Everything derived about one view's placement and options, before any
/// primitive is built.
#[derive(Clone, Debug, PartialEq)]
pub struct Placement {
    pub id: String,
    /// The view whose projection this placement draws: itself, or the parent
    /// for a detail view (which has no projection of its own).
    pub projection_view: String,
    pub sheet: String,
    pub source: SourceRef,
    pub frame: ViewFrame,
    /// Centre of the projection's bounding box, in sheet millimetres.
    pub at: [f64; 2],
    /// Paper millimetres per model unit, including the source's `unit_to_mm`.
    pub scale: f64,
    pub box_centre: [f64; 2],
    pub box_size: [f64; 2],
    /// Sheet position of the projected model origin.
    pub origin_on_sheet: [f64; 2],
    pub options: LineOptions,
    pub algo: HlrAlgo,
    pub bodies: Option<Vec<String>>,
    pub instances: Option<Vec<String>>,
}

impl Placement {
    /// A view-local point in sheet millimetres.
    pub fn to_sheet(&self, local: [f64; 2]) -> [f64; 2] {
        [
            self.origin_on_sheet[0] + local[0],
            self.origin_on_sheet[1] + local[1],
        ]
    }

    /// The sheet position of a model-space view point `(u, v)`.
    pub fn model_to_sheet(&self, point: [f64; 2]) -> [f64; 2] {
        [
            self.at[0] + self.scale * (point[0] - self.box_centre[0]),
            self.at[1] + self.scale * (point[1] - self.box_centre[1]),
        ]
    }

    /// The circle a detail view cuts out of its parent, middle and radius in
    /// model units; `None` for a view that draws all of its projection.
    pub fn detail_circle(&self) -> Option<([f64; 2], f64)> {
        (self.id != self.projection_view).then(|| (self.box_centre, self.box_size[0] * 0.5))
    }

    /// The model-space view point `(u, v)` drawn at a sheet position, the
    /// inverse of [`Self::model_to_sheet`].
    pub fn sheet_to_model(&self, point: [f64; 2]) -> [f64; 2] {
        [
            self.box_centre[0] + (point[0] - self.at[0]) / self.scale,
            self.box_centre[1] + (point[1] - self.at[1]) / self.scale,
        ]
    }
}

/// One view's derivation, keyed by its id for the render step.
pub fn plan_views(doc: &DrawingDoc, projections: &HashMap<String, &Projection>) -> Vec<Placement> {
    plan_views_around(doc, projections, &HashMap::new())
}

/// The same with the box of some views taken from another projection than the
/// one they show: `boxes`, by view id.
pub(crate) fn plan_views_around(
    doc: &DrawingDoc,
    projections: &HashMap<String, &Projection>,
    boxes: &HashMap<String, &Projection>,
) -> Vec<Placement> {
    let mut plan = Vec::new();
    for feature in &doc.features {
        if !feature.is_view() || feature.is_detail_view() || !view_is_visible(doc, feature.id()) {
            continue;
        }
        let Some((frame, at)) = pose(doc, feature.id()) else {
            continue;
        };
        let Some(root) = doc.root_base_view(feature.id()) else {
            continue;
        };
        let DrawingFeature::BaseView { base_view, .. } = root else {
            continue;
        };
        let sheet_id = base_view.sheet.target().to_string();
        let sheet_scale = match doc.feature(&sheet_id) {
            Some(DrawingFeature::Sheet { sheet, .. }) => sheet.scale,
            _ => continue,
        };
        // A section view inherits its parent's ratio; only a base view can
        // author one, so the root's choice reaches every derived view.
        let ratio = base_view.scale.unwrap_or(sheet_scale);
        let projection = projections.get(feature.id()).copied();
        let unit_to_mm = projection.map(|p| p.unit_to_mm).unwrap_or(1.0);
        let bbox = projection
            .map(|shown| projection_bbox(boxes.get(feature.id()).copied().unwrap_or(shown)));
        let box_centre = bbox.map(Bbox::centre).unwrap_or([0.0, 0.0]);
        let box_size = bbox.map(Bbox::size).unwrap_or([0.0, 0.0]);
        let scale = unit_to_mm * ratio.0 as f64 / ratio.1 as f64;
        let origin_on_sheet = [at[0] - scale * box_centre[0], at[1] - scale * box_centre[1]];
        let (options, algo, bodies, instances) = view_options(doc, feature.id());
        plan.push(Placement {
            id: feature.id().to_string(),
            projection_view: feature.id().to_string(),
            sheet: sheet_id,
            source: base_view.source.clone(),
            frame,
            at,
            scale,
            box_centre,
            box_size,
            origin_on_sheet,
            options,
            algo,
            bodies,
            instances,
        });
    }

    align_sections(doc, projections, &mut plan);
    centre_shortened_sections(doc, projections, boxes, &mut plan);

    // A detail view draws its parent's projection through its own scale and
    // circle. It is placed freely, so its `at` is authored; everywhere else
    // follows from the parent's placement.
    for feature in &doc.features {
        let DrawingFeature::DetailView { detail_view, .. } = feature else {
            continue;
        };
        if !view_is_visible(doc, feature.id()) {
            continue;
        }
        let Some(parent) = plan
            .iter()
            .find(|placement| placement.id == detail_view.parent.target())
        else {
            continue;
        };
        let parent = parent.clone();
        let scale = parent.scale * detail_view.scale.0 as f64
            / detail_view.scale.1 as f64
            / parent_ratio(doc, &parent.id);
        // The detail's box is its own circle.
        let box_centre = detail_view.center;
        let box_size = [2.0 * detail_view.radius; 2];
        let at = detail_view.at;
        let origin_on_sheet = [at[0] - scale * box_centre[0], at[1] - scale * box_centre[1]];
        plan.push(Placement {
            id: feature.id().to_string(),
            projection_view: parent.id.clone(),
            sheet: detail_view.sheet.target().to_string(),
            source: parent.source.clone(),
            frame: parent.frame,
            at,
            scale,
            box_centre,
            box_size,
            origin_on_sheet,
            options: parent.options,
            algo: parent.algo,
            bodies: parent.bodies.clone(),
            instances: parent.instances.clone(),
        });
    }

    // A projected view's annotation origin uses the parent's box centre on the
    // shared axis, never the child's own: a top view's x origin is the front
    // view's, so a note lines up with the parent even when the child's own box
    // is wider. The non-shared axis keeps the child's own origin. A chain uses
    // the parent's final origin, not its pre-adjustment one.
    let index_by_id: HashMap<String, usize> = plan
        .iter()
        .enumerate()
        .map(|(index, view)| (view.id.clone(), index))
        .collect();
    let mut memo: Vec<Option<[f64; 2]>> = vec![None; plan.len()];
    fn final_origin(
        index: usize,
        plan: &[Placement],
        doc: &DrawingDoc,
        index_by_id: &HashMap<String, usize>,
        memo: &mut [Option<[f64; 2]>],
    ) -> [f64; 2] {
        if let Some(origin) = memo[index] {
            return origin;
        }
        let mut origin = plan[index].origin_on_sheet;
        if let Some(DrawingFeature::ProjectedView { projected_view, .. }) =
            doc.feature(&plan[index].id)
        {
            if let Some(parent) = index_by_id.get(projected_view.parent.target()) {
                let parent_origin = final_origin(*parent, plan, doc, index_by_id, memo);
                // A diagonal shares no parent axis, so it keeps its own origin
                // and is not snapped onto the parent's.
                match projected_view.from.axis() {
                    Some(Side::Above | Side::Below) => origin[0] = parent_origin[0],
                    Some(Side::Left | Side::Right) => origin[1] = parent_origin[1],
                    None => {}
                }
            }
        }
        memo[index] = Some(origin);
        origin
    }
    for index in 0..plan.len() {
        let origin = final_origin(index, &plan, doc, &index_by_id, &mut memo);
        plan[index].origin_on_sheet = origin;
    }
    plan
}

/// Line every section up with its parent on the axis they share: a point of the
/// model sits at the same height (or the same x) in both, however much of the
/// part the cut takes away. The section's picture moves for that, so `at` stays
/// its centre and everything measured from it (label, lasso, box) follows.
fn align_sections(
    doc: &DrawingDoc,
    projections: &HashMap<String, &Projection>,
    plan: &mut [Placement],
) {
    for index in 0..plan.len() {
        let Some(DrawingFeature::SectionView { section_view, .. }) = doc.feature(&plan[index].id)
        else {
            continue;
        };
        // A section pulled out of line stands where it was dropped.
        if section_view.at.is_some() {
            continue;
        }
        let parent = section_view.parent.target();
        let Some(origin) = plan
            .iter()
            .find(|view| view.id == parent && projections.contains_key(parent))
            .map(|view| view.model_to_sheet([0.0, 0.0]))
        else {
            continue;
        };
        let shared = match section_view.from {
            Side::Left | Side::Right => 1,
            Side::Above | Side::Below => 0,
        };
        let section = &mut plan[index];
        section.origin_on_sheet[shared] = origin[shared];
        // With no picture there is nothing to line up: a pending section, and one
        // whose cut leaves no material, stay where the document puts them.
        let has_picture = projections.get(&section.id).is_some_and(|projection| {
            !projection.segments.is_empty() || !projection.regions.is_empty()
        });
        if has_picture {
            section.at[shared] = origin[shared] + section.scale * section.box_centre[shared];
        }
    }
}

/// Put the box of a section that is placed by its whole picture back around the
/// part of it that is shown, so its label and its selection box sit at what is
/// there. Nothing on the sheet moves for it.
fn centre_shortened_sections(
    doc: &DrawingDoc,
    projections: &HashMap<String, &Projection>,
    boxes: &HashMap<String, &Projection>,
    plan: &mut [Placement],
) {
    for section in plan {
        let is_section = matches!(
            doc.feature(&section.id),
            Some(DrawingFeature::SectionView { .. })
        );
        if !is_section || !boxes.contains_key(&section.id) {
            continue;
        }
        let Some(shown) = projections.get(&section.id) else {
            continue;
        };
        let shown = projection_bbox(shown);
        section.at = section.model_to_sheet(shown.centre());
        section.box_centre = shown.centre();
        section.box_size = shown.size();
    }
}

/// The bbox of a projection's 2D geometry: every visible and hidden piece, and
/// the cut faces of a section. An empty projection has a zero box at the view
/// origin, which a pending view never uses for a picture.
pub fn projection_bbox(projection: &Projection) -> Bbox {
    let mut bbox = Bbox::empty();
    for segment in &projection.segments {
        include_curve(&mut bbox, &segment.curve);
    }
    let loops = projection.regions.iter().flat_map(|region| &region.loops);
    for curve in loops.flat_map(|loop_| &loop_.curves) {
        include_curve(&mut bbox, &curve.curve);
    }
    if bbox.is_empty() {
        Bbox {
            min: [0.0, 0.0],
            max: [0.0, 0.0],
        }
    } else {
        bbox
    }
}

/// The box of one projected curve, in its view's model units.
pub(crate) fn curve_bbox(curve: &Curve2d) -> Bbox {
    let mut bbox = Bbox::empty();
    include_curve(&mut bbox, curve);
    bbox
}

fn include_curve(bbox: &mut Bbox, curve: &Curve2d) {
    match curve {
        Curve2d::Line { p0, p1 } => {
            bbox.include(*p0);
            bbox.include(*p1);
        }
        Curve2d::Arc {
            center,
            radius,
            angle_start,
            angle_end,
        } => {
            let sweep = sweep_of(*angle_start, *angle_end);
            bbox.include([
                center[0] + radius * angle_start.cos(),
                center[1] + radius * angle_start.sin(),
            ]);
            bbox.include([
                center[0] + radius * (angle_start + sweep).cos(),
                center[1] + radius * (angle_start + sweep).sin(),
            ]);
            for quarter in 0..4 {
                let angle = quarter as f64 * PI / 2.0;
                if angle_in_sweep(angle, *angle_start, sweep) {
                    bbox.include([
                        center[0] + radius * angle.cos(),
                        center[1] + radius * angle.sin(),
                    ]);
                }
            }
        }
        Curve2d::Ellipse {
            center,
            a,
            b,
            rotation,
            t0,
            t1,
        } => {
            let sweep = sweep_of(*t0, *t1);
            let point = |t: f64| ellipse_point(*center, *a, *b, *rotation, t);
            bbox.include(point(*t0));
            bbox.include(point(*t0 + sweep));
            let (sin_r, cos_r) = rotation.sin_cos();
            for candidate in [(-b * sin_r).atan2(a * cos_r), (b * cos_r).atan2(a * sin_r)] {
                if candidate.is_finite() {
                    for offset in [0.0, PI] {
                        let t = candidate + offset;
                        if angle_in_sweep(t, *t0, sweep) {
                            bbox.include(point(t));
                        }
                    }
                }
            }
        }
        Curve2d::Polyline { points } => {
            for point in points {
                bbox.include(*point);
            }
        }
    }
}

pub(crate) fn sweep_of(start: f64, end: f64) -> f64 {
    let sweep = (end - start).rem_euclid(TAU);
    if sweep <= 1e-12 {
        TAU
    } else {
        sweep
    }
}

fn angle_in_sweep(angle: f64, start: f64, sweep: f64) -> bool {
    (angle - start).rem_euclid(TAU) <= sweep + 1e-12
}

pub(crate) fn ellipse_point(center: [f64; 2], a: f64, b: f64, rotation: f64, t: f64) -> [f64; 2] {
    let (sin_r, cos_r) = rotation.sin_cos();
    let (sin_t, cos_t) = t.sin_cos();
    let ax = a * cos_t;
    let by = b * sin_t;
    [
        center[0] + ax * cos_r - by * sin_r,
        center[1] + ax * sin_r + by * cos_r,
    ]
}

/// The frame a view looks through, from the document alone.
pub(crate) fn view_frame(doc: &DrawingDoc, id: &str) -> Option<ViewFrame> {
    pose(doc, id).map(|(frame, _)| frame)
}

/// The frame and box-centre position of one view, following projected parents.
fn pose(doc: &DrawingDoc, id: &str) -> Option<(ViewFrame, [f64; 2])> {
    match doc.feature(id)? {
        DrawingFeature::BaseView { base_view, .. } => {
            let frame = match &base_view.orientation {
                ViewOrientation::Named { named } => ViewFrame::named(*named),
                ViewOrientation::Dir { dir, up } => ViewFrame::custom(*dir, *up)?,
            };
            Some((frame, base_view.at))
        }
        DrawingFeature::ProjectedView { projected_view, .. } => {
            let (parent_frame, parent_at) = pose(doc, projected_view.parent.target())?;
            let frame = ViewFrame::projected(parent_frame, projected_view.from);
            let [dx, dy] = doc.projected_shift(projected_view)?;
            Some((frame, [parent_at[0] + dx, parent_at[1] + dy]))
        }
        DrawingFeature::SectionView { section_view, .. } => {
            let (parent_frame, parent_at) = pose(doc, section_view.parent.target())?;
            let frame = ViewFrame::projected(parent_frame, section_view.from.into());
            if let Some(at) = section_view.at {
                return Some((frame, at));
            }
            let [dx, dy] = doc.side_sheet_direction(section_view.from);
            Some((
                frame,
                [
                    parent_at[0] + dx * section_view.offset,
                    parent_at[1] + dy * section_view.offset,
                ],
            ))
        }
        // A detail's own centre is authored; its frame follows its parent and
        // is filled in from the parent's full placement.
        DrawingFeature::DetailView { detail_view, .. } => {
            let (frame, _) = pose(doc, detail_view.parent.target())?;
            Some((frame, detail_view.at))
        }
        _ => None,
    }
}

/// The effective ratio a view draws at: the base view's authored ratio, else
/// the sheet's.
pub(crate) fn view_ratio(doc: &DrawingDoc, view: &str) -> Ratio {
    doc.root_base_view(view)
        .and_then(|root| match root {
            DrawingFeature::BaseView { base_view, .. } => Some(base_view.scale),
            _ => None,
        })
        .flatten()
        .or_else(|| {
            let sheet = doc.view_sheet(view)?;
            match doc.feature(&sheet) {
                Some(DrawingFeature::Sheet { sheet, .. }) => Some(sheet.scale),
                _ => None,
            }
        })
        .unwrap_or(Ratio::ONE_TO_ONE)
}

/// A detail divides by its parent's ratio to turn its own into a scale.
fn parent_ratio(doc: &DrawingDoc, view: &str) -> f64 {
    let ratio = view_ratio(doc, view);
    ratio.0 as f64 / ratio.1 as f64
}

/// A view is drawn only when it and every projected ancestor are visible.
pub(crate) fn view_is_visible(doc: &DrawingDoc, id: &str) -> bool {
    let mut current = id;
    let mut visited: Vec<&str> = Vec::new();
    loop {
        if visited.contains(&current) {
            return false;
        }
        visited.push(current);
        let Some(feature) = doc.feature(current) else {
            return false;
        };
        if feature.visible() == Some(false) {
            return false;
        }
        match feature.view_parent() {
            Some(parent) => current = parent.target(),
            None => return true,
        }
    }
}

/// The line options a view draws with, after inheritance: the base view's,
/// with a projected or section view's own choices layered on top.
fn line_options(doc: &DrawingDoc, id: &str) -> LineOptions {
    let mut options = LineOptions::default();
    if let Some(DrawingFeature::BaseView { base_view, .. }) = doc.root_base_view(id) {
        options.hidden_lines = base_view.hidden_lines.unwrap_or(options.hidden_lines);
        options.tangent_edges = base_view.tangent_edges.unwrap_or(options.tangent_edges);
    }
    match doc.feature(id) {
        Some(DrawingFeature::ProjectedView { projected_view, .. }) => {
            options.hidden_lines = projected_view.hidden_lines.unwrap_or(options.hidden_lines);
            options.tangent_edges = projected_view
                .tangent_edges
                .unwrap_or(options.tangent_edges);
        }
        // A section keeps the base view's tangent treatment but defaults its
        // own hidden lines off, the ISO practice for a cut view.
        Some(DrawingFeature::SectionView { section_view, .. }) => {
            options.hidden_lines = section_view.hidden_lines.unwrap_or(false);
        }
        _ => {}
    }
    options
}

/// One view's line options in effect, for a card or a reply that shows them.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ViewLineOptions {
    pub view: String,
    #[serde(flatten)]
    pub options: LineOptions,
}

/// The line options in effect for every base, projected and section view, in
/// document order. A detail view copies its parent's lines and has none.
pub fn view_line_options(doc: &DrawingDoc) -> Vec<ViewLineOptions> {
    doc.features
        .iter()
        .filter(|feature| feature.is_view() && !feature.is_detail_view())
        .map(|feature| ViewLineOptions {
            view: feature.id().to_string(),
            options: line_options(doc, feature.id()),
        })
        .collect()
}

/// A view's line options beside what it takes from its base view alone: the
/// hidden-line algorithm and the body and instance filters.
fn view_options(
    doc: &DrawingDoc,
    id: &str,
) -> (
    LineOptions,
    HlrAlgo,
    Option<Vec<String>>,
    Option<Vec<String>>,
) {
    let (mut algo, mut bodies, mut instances) = (HlrAlgo::Exact, None, None);
    if let Some(DrawingFeature::BaseView { base_view, .. }) = doc.root_base_view(id) {
        algo = base_view.algo.unwrap_or(HlrAlgo::Exact);
        bodies = base_view.bodies.clone();
        instances = base_view.instances.clone();
    }
    (line_options(doc, id), algo, bodies, instances)
}

/// A hand-built projection for tests and the pending placeholder: one polyline
/// or a set of line segments in view coordinates.
#[cfg(test)]
pub(crate) fn synthetic_projection(unit_to_mm: f64, segments: Vec<Curve2d>) -> Projection {
    Projection {
        version: crate::projection::DVP_VERSION,
        unit_to_mm,
        frame: crate::projection::Frame {
            origin: [0.0, 0.0, 0.0],
            dir: [0.0, 0.0, -1.0],
            x_dir: [1.0, 0.0, 0.0],
        },
        strings: vec!["q".to_string()],
        bodies: vec![crate::projection::Body {
            id: 0,
            instance_path: None,
        }],
        edges: Vec::new(),
        vertices: Vec::new(),
        faces: Vec::new(),
        segments: segments
            .into_iter()
            .map(|curve| crate::projection::Segment {
                class: 3,
                source_kind: 0,
                source: 0,
                curve,
            })
            .collect(),
        regions: Vec::new(),
        threads: Vec::new(),
        depth_extent: None,
        hlr_ms: 0.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::doc::features::{
        BaseViewDef, DrawingFeature as Feature, NamedView, Orientation, ProjectedSide,
        ProjectedViewDef, Ratio, SheetDef, SheetSize, SourceKind,
    };
    use crate::doc::refs::Ref;

    fn doc_with(views: Vec<Feature>, scale: Ratio) -> DrawingDoc {
        let mut doc = DrawingDoc::new_default();
        if let Some(Feature::Sheet { sheet, .. }) = doc.features.first_mut() {
            *sheet = SheetDef {
                size: SheetSize::A3,
                orientation: Orientation::Landscape,
                scale,
                title_block: Default::default(),
            };
        }
        doc.features.extend(views);
        doc
    }

    fn base_view(id: &str, at: [f64; 2], named: NamedView) -> Feature {
        Feature::BaseView {
            id: id.to_string(),
            label: None,
            visible: None,
            base_view: BaseViewDef {
                sheet: Ref::new("s1"),
                source: SourceRef {
                    doc_id: "part-demo".to_string(),
                    kind: SourceKind::Part,
                },
                orientation: ViewOrientation::Named { named },
                scale: None,
                at,
                label_offset: None,
                hidden_lines: None,
                tangent_edges: None,
                algo: None,
                bodies: None,
                instances: None,
                _legacy_centre_marks: None,
            },
        }
    }

    fn projected_view(id: &str, parent: &str, from: ProjectedSide, offset: f64) -> Feature {
        Feature::ProjectedView {
            id: id.to_string(),
            label: None,
            visible: None,
            projected_view: ProjectedViewDef {
                parent: Ref::new(parent),
                from,
                offset: Some(offset),
                shift: None,
                hidden_lines: None,
                tangent_edges: None,
                _legacy_centre_marks: None,
            },
        }
    }

    fn isometric_view(id: &str, parent: &str, from: ProjectedSide, shift: [f64; 2]) -> Feature {
        Feature::ProjectedView {
            id: id.to_string(),
            label: None,
            visible: None,
            projected_view: ProjectedViewDef {
                parent: Ref::new(parent),
                from,
                offset: None,
                shift: Some(shift),
                hidden_lines: None,
                tangent_edges: None,
                _legacy_centre_marks: None,
            },
        }
    }

    fn line(p0: [f64; 2], p1: [f64; 2]) -> Curve2d {
        Curve2d::Line { p0, p1 }
    }

    fn map<'a>(entries: &'a [(String, &'a Projection)]) -> HashMap<String, &'a Projection> {
        entries.iter().cloned().collect()
    }

    #[test]
    fn a_projected_view_uses_the_parents_box_centre_on_the_shared_axis() {
        let doc = doc_with(
            vec![
                base_view("v1", [100.0, 100.0], NamedView::Front),
                projected_view("v2", "v1", ProjectedSide::Above, 50.0),
            ],
            Ratio::ONE_TO_ONE,
        );
        let parent = synthetic_projection(1.0, vec![line([-5.0, -10.0], [5.0, 10.0])]);
        // The child's own box is wider and off-centre on the shared x axis.
        let child = synthetic_projection(1.0, vec![line([10.0, 0.0], [210.0, 1.0])]);
        let plan = plan_views(
            &doc,
            &map(&[("v1".to_string(), &parent), ("v2".to_string(), &child)]),
        );
        let v1 = plan.iter().find(|p| p.id == "v1").expect("v1");
        let v2 = plan.iter().find(|p| p.id == "v2").expect("v2");
        assert!((v2.origin_on_sheet[0] - v1.origin_on_sheet[0]).abs() <= 1e-12);
        assert!((v2.origin_on_sheet[1] - 49.5).abs() <= 1e-12);
        assert_eq!(v2.to_sheet([5.0, 5.0]), [105.0, 54.5]);
        assert_eq!(v2.at, [100.0, 50.0]);
    }

    #[test]
    fn an_isometric_view_sits_at_its_parent_plus_its_shift() {
        // Below the parent's axis, so outside the quadrant it looks from.
        let doc = doc_with(
            vec![
                base_view("v1", [100.0, 100.0], NamedView::Front),
                isometric_view("v2", "v1", ProjectedSide::AboveRight, [80.0, -10.0]),
            ],
            Ratio::ONE_TO_ONE,
        );
        let parent = synthetic_projection(1.0, vec![line([-5.0, -10.0], [5.0, 10.0])]);
        // The child's own box is wide and off-centre on both axes.
        let child = synthetic_projection(1.0, vec![line([20.0, 0.0], [220.0, 1.0])]);
        let plan = plan_views(
            &doc,
            &map(&[("v1".to_string(), &parent), ("v2".to_string(), &child)]),
        );
        let v1 = plan.iter().find(|p| p.id == "v1").expect("v1");
        let v2 = plan.iter().find(|p| p.id == "v2").expect("v2");
        assert_eq!(v2.at, [180.0, 90.0]);
        assert_eq!(
            view_frame(&doc, "v2"),
            Some(ViewFrame::projected(
                ViewFrame::named(NamedView::Front),
                ProjectedSide::AboveRight
            )),
            "the shift never changes the corner it looks from"
        );
        assert!(
            (v2.origin_on_sheet[0] - v1.origin_on_sheet[0]).abs() > 1.0,
            "a diagonal keeps its own x origin"
        );
        assert!(
            (v2.origin_on_sheet[1] - v1.origin_on_sheet[1]).abs() > 1.0,
            "a diagonal keeps its own y origin"
        );
    }

    #[test]
    fn a_child_shares_the_parents_centre_even_when_its_box_is_wider() {
        let doc = doc_with(
            vec![
                base_view("v1", [100.0, 100.0], NamedView::Front),
                projected_view("v2", "v1", ProjectedSide::Above, 50.0),
            ],
            Ratio::ONE_TO_ONE,
        );
        let parent = synthetic_projection(1.0, vec![line([-5.0, -10.0], [5.0, 10.0])]);
        let child = synthetic_projection(1.0, vec![line([-100.0, 0.0], [100.0, 1.0])]);
        let plan = plan_views(
            &doc,
            &map(&[("v1".to_string(), &parent), ("v2".to_string(), &child)]),
        );
        let v1 = plan.iter().find(|p| p.id == "v1").expect("v1");
        let v2 = plan.iter().find(|p| p.id == "v2").expect("v2");
        assert!(
            (v1.at[0] - v2.at[0]).abs() <= 1e-12,
            "the x centre is shared"
        );
        assert_eq!(v2.at[1], 50.0, "first angle puts the top view below");
        assert!(v2.box_size[0] > v1.box_size[0], "the child's box is wider");
    }

    #[test]
    fn moving_the_parent_moves_the_child() {
        let mut doc = doc_with(
            vec![
                base_view("v1", [100.0, 100.0], NamedView::Front),
                projected_view("v2", "v1", ProjectedSide::Above, 50.0),
            ],
            Ratio::ONE_TO_ONE,
        );
        let p = synthetic_projection(1.0, vec![line([0.0, 0.0], [10.0, 10.0])]);
        let entries = [("v1".to_string(), &p), ("v2".to_string(), &p)];
        let projections = map(&entries);
        let before = plan_views(&doc, &projections);
        let child_before = before.iter().find(|v| v.id == "v2").expect("v2").at;
        if let Some(Feature::BaseView { base_view, .. }) = doc.feature_mut("v1") {
            base_view.at = [150.0, 120.0];
        }
        let after = plan_views(&doc, &projections);
        let child_after = after.iter().find(|v| v.id == "v2").expect("v2").at;
        assert_eq!(child_before, [100.0, 50.0]);
        assert_eq!(child_after, [150.0, 70.0]);
    }

    #[test]
    fn an_inch_plate_measures_25_4_mm_per_inch_on_the_sheet() {
        let doc = doc_with(
            vec![base_view("v1", [100.0, 100.0], NamedView::Front)],
            Ratio::ONE_TO_ONE,
        );
        let plate = synthetic_projection(25.4, vec![line([0.0, 0.0], [4.0, 3.0])]);
        let plan = plan_views(&doc, &map(&[("v1".to_string(), &plate)]));
        let v1 = &plan[0];
        assert!((v1.scale - 25.4).abs() <= 1e-12);
        assert!((v1.scale * 4.0 - 101.6).abs() <= 1e-12);
    }

    #[test]
    fn a_note_keeps_its_place_against_the_geometry_when_the_box_grows() {
        let doc = doc_with(
            vec![base_view("v1", [100.0, 100.0], NamedView::Front)],
            Ratio::ONE_TO_ONE,
        );
        let plain = synthetic_projection(1.0, vec![line([0.0, 0.0], [10.0, 10.0])]);
        let grown = synthetic_projection(
            1.0,
            vec![
                line([0.0, 0.0], [10.0, 10.0]),
                line([-5.0, 0.0], [0.0, 10.0]),
            ],
        );
        let a = plan_views(&doc, &map(&[("v1".to_string(), &plain)]));
        let b = plan_views(&doc, &map(&[("v1".to_string(), &grown)]));
        let local = [5.0, 5.0];
        let model_point = [5.0, 5.0];
        let note_a = a[0].to_sheet(local);
        let note_b = b[0].to_sheet(local);
        assert_eq!(note_a, a[0].model_to_sheet(model_point));
        assert_eq!(note_b, b[0].model_to_sheet(model_point));
        assert_ne!(
            note_a, note_b,
            "the view recentred, the note followed the part"
        );
    }

    #[test]
    fn switching_the_angle_moves_a_view_across_its_parent_and_keeps_the_frame() {
        let mut doc = doc_with(
            vec![
                base_view("v1", [100.0, 100.0], NamedView::Front),
                projected_view("v2", "v1", ProjectedSide::Above, 50.0),
                projected_view("v3", "v1", ProjectedSide::Right, 60.0),
            ],
            Ratio::ONE_TO_ONE,
        );
        let p = synthetic_projection(1.0, vec![line([0.0, 0.0], [10.0, 10.0])]);
        let entries = [
            ("v1".to_string(), &p),
            ("v2".to_string(), &p),
            ("v3".to_string(), &p),
        ];
        let projections = map(&entries);
        let first = plan_views(&doc, &projections);
        doc.projection = Some(crate::doc::features::ProjectionAngle::ThirdAngle);
        let third = plan_views(&doc, &projections);
        for (a, b) in first.iter().zip(&third) {
            assert_eq!(a.frame, b.frame, "{}: the image is unchanged", a.id);
            if a.id == "v1" {
                assert_eq!(a.at, b.at);
                continue;
            }
            let parent_at = first.iter().find(|v| v.id == "v1").expect("v1").at;
            assert!(
                (a.at[0] - parent_at[0]) + (b.at[0] - parent_at[0]) == 0.0
                    && (a.at[1] - parent_at[1]) + (b.at[1] - parent_at[1]) == 0.0,
                "{}: the third-angle place mirrors the first-angle place",
                a.id
            );
        }
    }

    #[test]
    fn a_hidden_parent_hides_its_projected_views() {
        let mut doc = doc_with(
            vec![
                base_view("v1", [100.0, 100.0], NamedView::Front),
                projected_view("v2", "v1", ProjectedSide::Above, 50.0),
            ],
            Ratio::ONE_TO_ONE,
        );
        if let Some(Feature::BaseView { visible, .. }) = doc.feature_mut("v1") {
            *visible = Some(false);
        }
        let p = synthetic_projection(1.0, vec![line([0.0, 0.0], [10.0, 10.0])]);
        let plan = plan_views(
            &doc,
            &map(&[("v1".to_string(), &p), ("v2".to_string(), &p)]),
        );
        assert!(plan.is_empty());
    }
}
