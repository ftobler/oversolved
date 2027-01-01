//! Turning one placement and its projection into styled sheet primitives.

use std::collections::HashMap;

use export_2d::{Primitive, Style};

use crate::annotate::{self, AnchorState, DimensionContext, GrabShapes};
use crate::doc::features::{
    AnchorRole, CentreMarkDef, DrawingFeature, Extreme, LastCentreMark, LengthUnit,
    ProjectionAngle, SheetDef, TextItem,
};
use crate::doc::DrawingDoc;
use crate::last_good::{LastGood, ViewStates};
use crate::layout::{curve_bbox, sweep_of, Bbox, Placement};
use crate::precedence::{self, Shape, StyledShape};
use crate::projection::{Curve2d, Projection, Segment, Vec3};
use crate::resolutions::ResolutionStore;
use crate::section_cut::{self, CutLine, CutParent};
use crate::section_ends::EndsRequest;
use crate::sheet;
use crate::style;
use crate::title_block;

pub(super) fn geometry(
    placement: &Placement,
    projection: Option<&Projection>,
    // Where the picture stops, for a section with ends.
    ends: Option<&EndsRequest>,
    used_fallback: bool,
) -> super::DerivedGeometry {
    let Some(projection) = projection else {
        return placeholder(placement);
    };
    let mut shapes: Vec<StyledShape> = Vec::new();
    // A section's regions fill before the projected lines draw over them, so
    // the outline is never buried under its own hatch.
    let (mut section_primitives, unhatched) =
        crate::section::hatch(&projection.regions, placement, projection.unit_to_mm);
    let mut drops = super::RenderDrops {
        unhatched,
        ..Default::default()
    };
    let (outline_primitives, outline_picks) =
        crate::section::region_outlines(&projection.regions, placement, projection);
    section_primitives.extend(outline_primitives);
    let mut picks: HashMap<String, super::PickTarget> = HashMap::new();
    for (pick, target) in outline_picks {
        picks.insert(pick, target);
    }
    let extreme_of = |segment| annotate::piece_extreme(projection, placement.frame, segment);
    let circle = placement.detail_circle();
    let mut outline_index: HashMap<String, u32> = HashMap::new();
    for (order, segment) in projection.segments.iter().enumerate() {
        let visible = segment.class & 0x01 != 0;
        let Some(style_id) = style::segment_style(segment.class, placement.options) else {
            // Hidden lines off and a pure tangent under the tangent-edge option
            // are deliberate view-option drops, not lost lines.
            if visible && !style::is_tangent_edge(segment.class) {
                drops.style += 1;
            }
            continue;
        };
        if !body_allowed(
            projection,
            segment,
            placement.bodies.as_deref(),
            placement.instances.as_deref(),
        ) {
            if visible {
                drops.body += 1;
            }
            continue;
        }
        // A break line is no part of the model, so nothing can hold on to it.
        let pick = if style::is_break(segment.class) {
            None
        } else {
            let Some((pick, _, _)) =
                segment_pick(placement, projection, segment, &mut outline_index)
            else {
                drops.pick += 1;
                continue;
            };
            Some(pick)
        };
        let shape = transform_curve(&segment.curve, placement);
        // A detail draws nothing outside its circle, but an outline's extreme is
        // still read off all of the face's pieces.
        if circle
            .is_some_and(|(centre, radius)| !curve_bbox(&segment.curve).near_circle(centre, radius))
        {
            if let Some(pick) = pick {
                if let Some(target) = pick_target(&pick, bbox_of(&shape), extreme_of(segment)) {
                    merge(&mut picks, pick, target);
                }
            }
            continue;
        }
        shapes.push(StyledShape {
            shape,
            style: style_id,
            layer: style::LAYERS[style_id as usize].to_string(),
            pick,
            order,
            visible: segment.class & 0x01 != 0,
        });
    }

    let (visible, hidden): (Vec<_>, Vec<_>) = shapes.into_iter().partition(|shape| shape.visible);
    let mut trimmed = precedence::trim_hidden(hidden, &visible);
    let mut all = visible;
    all.append(&mut trimmed);
    all.sort_by_key(|shape| shape.order);

    let mut primitives = section_primitives;
    for item in all {
        if let Some(primitive) = primitive_for(&item) {
            primitives.push(primitive);
        }
        if let Some(pick) = &item.pick {
            let extreme = extreme_of(&projection.segments[item.order]);
            let target = pick_target(pick, bbox_of(&item.shape), extreme);
            if let Some(target) = target {
                merge(&mut picks, pick.clone(), target);
            }
        }
    }
    // A cosmetic thread or knurl is no geometry, so HLR never draws its
    // representation. It is derived last: over the hatch and the outlines, and
    // clipped with them in a detail view.
    for (primitive, target) in annotate::thread::thread_marks(placement, projection, ends) {
        if let Some(pick) = &primitive.style().pick {
            picks.insert(pick.clone(), target);
        }
        primitives.push(primitive);
    }
    for (primitive, target) in annotate::knurl::knurl_marks(placement, projection, ends) {
        if let Some(pick) = &primitive.style().pick {
            picks.insert(pick.clone(), target);
        }
        primitives.push(primitive);
    }
    picks.insert(
        format!("v:{}", placement.id),
        super::PickTarget::View {
            view: placement.id.clone(),
        },
    );
    let status = if used_fallback {
        super::ViewStatus::Pending { stale: true }
    } else {
        super::ViewStatus::Ok
    };
    super::DerivedGeometry {
        primitives,
        status,
        picks: picks.into_iter().collect(),
        drops,
    }
}

/// A view with no projection at all: a small frame and a pending marker, never
/// guessed geometry.
fn placeholder(placement: &Placement) -> super::DerivedGeometry {
    const WIDTH: f64 = 40.0;
    const HEIGHT: f64 = 25.0;
    let at = placement.at;
    let pick = format!("v:{}", placement.id);
    let half = [WIDTH * 0.5, HEIGHT * 0.5];
    let corners = [
        [at[0] - half[0], at[1] - half[1]],
        [at[0] + half[0], at[1] - half[1]],
        [at[0] + half[0], at[1] + half[1]],
        [at[0] - half[0], at[1] + half[1]],
    ];
    let style_of =
        |id: u32| Style::new(id, style::LAYERS[id as usize]).with_pick(Some(pick.clone()));
    let primitives = vec![
        Primitive::LwPolyline {
            points: corners.to_vec(),
            closed: true,
            style: style_of(style::THIN),
        },
        Primitive::Line {
            a: corners[0],
            b: corners[2],
            style: style_of(style::THIN),
        },
        Primitive::Line {
            a: corners[1],
            b: corners[3],
            style: style_of(style::THIN),
        },
        Primitive::Text {
            at: [at[0] - 14.0, at[1] - style::TEXT_NORMAL_MM * 0.5],
            height: style::TEXT_NORMAL_MM,
            text: "PENDING".to_string(),
            angle: 0.0,
            style: Style::new(style::TEXT, style::LAYERS[style::TEXT as usize])
                .with_pick(Some(pick.clone())),
        },
    ];
    super::DerivedGeometry {
        primitives,
        status: super::ViewStatus::Pending { stale: false },
        picks: vec![(
            pick,
            super::PickTarget::View {
                view: placement.id.clone(),
            },
        )],
        drops: super::RenderDrops::default(),
    }
}

fn body_allowed(
    projection: &Projection,
    segment: &Segment,
    bodies: Option<&[String]>,
    instances: Option<&[String]>,
) -> bool {
    if bodies.is_none() && instances.is_none() {
        return true;
    }
    let row = segment.source as usize;
    let body_index = match segment.source_kind {
        0 => projection.edges.get(row).map(|edge| edge.body),
        1 => projection.faces.get(row).map(|face| face.body),
        _ => Some(segment.source),
    };
    let Some(body_index) = body_index else {
        return false;
    };
    let Some(body) = projection.bodies.get(body_index as usize) else {
        return false;
    };
    if let Some(bodies) = bodies {
        let named = projection
            .body_id(body)
            .map(|id| bodies.iter().any(|wanted| wanted == id))
            .unwrap_or(false);
        if !named {
            return false;
        }
    }
    if let Some(instances) = instances {
        let allowed = projection
            .body_instance_path(body)
            .map(|path| instances.iter().any(|wanted| wanted == path))
            .unwrap_or(false);
        if !allowed {
            return false;
        }
    }
    true
}

/// The pick id for one source segment: every piece of an edge shares its edge
/// pick; a face's outline pieces are numbered in segment order.
fn segment_pick(
    placement: &Placement,
    projection: &Projection,
    segment: &Segment,
    outline_index: &mut HashMap<String, u32>,
) -> Option<(String, Option<String>, Option<String>)> {
    if segment.source_kind == 0 {
        let edge = projection.edges.get(segment.source as usize)?;
        let minted = projection.edge_query(edge)?;
        let instance = projection
            .bodies
            .get(edge.body as usize)
            .and_then(|body| projection.body_instance_path(body))
            .map(str::to_string);
        let pick = match &instance {
            Some(path) => format!("e:{}:{}:{}", placement.id, path, minted),
            None => format!("e:{}:{}", placement.id, minted),
        };
        Some((pick, Some(minted.to_string()), instance))
    } else {
        let face = projection.faces.get(segment.source as usize)?;
        let query = projection.face_query(face)?;
        let instance = projection
            .bodies
            .get(face.body as usize)
            .and_then(|body| projection.body_instance_path(body))
            .map(str::to_string);
        let index = outline_index.entry(query.to_string()).or_insert(0);
        let pick = match &instance {
            Some(path) => format!("o:{}:{}:{}:{}", placement.id, path, query, *index),
            None => format!("o:{}:{}:{}", placement.id, query, *index),
        };
        *index += 1;
        Some((pick, Some(query.to_string()), instance))
    }
}

/// Carry one sheet curve into sheet millimetres.
fn transform_curve(curve: &Curve2d, placement: &Placement) -> Shape {
    match curve {
        Curve2d::Line { p0, p1 } => Shape::Line {
            a: placement.model_to_sheet(*p0),
            b: placement.model_to_sheet(*p1),
        },
        Curve2d::Arc {
            center,
            radius,
            angle_start,
            angle_end,
        } => Shape::Arc {
            centre: placement.model_to_sheet(*center),
            radius: radius * placement.scale,
            start: *angle_start,
            end: *angle_end,
        },
        Curve2d::Ellipse {
            center,
            a,
            b,
            rotation,
            t0,
            t1,
        } => Shape::Ellipse {
            centre: placement.model_to_sheet(*center),
            a: a * placement.scale,
            b: b * placement.scale,
            rotation: *rotation,
            t0: *t0,
            t1: *t1,
        },
        Curve2d::Polyline { points } => Shape::Polyline {
            points: points
                .iter()
                .map(|p| placement.model_to_sheet(*p))
                .collect(),
        },
    }
}

fn primitive_for(item: &StyledShape) -> Option<Primitive> {
    let style = Style::new(item.style, item.layer.clone()).with_pick(item.pick.clone());
    Some(match &item.shape {
        Shape::Line { a, b } => Primitive::Line {
            a: *a,
            b: *b,
            style,
        },
        Shape::Arc {
            centre,
            radius,
            start,
            end,
        } => {
            let sweep = sweep_of(*start, *end);
            if sweep >= std::f64::consts::TAU - 1e-9 {
                Primitive::Circle {
                    centre: *centre,
                    radius: *radius,
                    style,
                }
            } else {
                Primitive::Arc {
                    centre: *centre,
                    radius: *radius,
                    start_angle: *start,
                    end_angle: *start + sweep,
                    ccw: true,
                    style,
                }
            }
        }
        Shape::Ellipse {
            centre,
            a,
            b,
            rotation,
            t0,
            t1,
        } => Primitive::EllipseArc {
            centre: *centre,
            a: *a,
            b: *b,
            rotation: *rotation,
            start_angle: *t0,
            end_angle: *t1,
            style,
        },
        Shape::Polyline { points } => {
            if points.len() < 2 {
                return None;
            }
            Primitive::LwPolyline {
                points: points.clone(),
                closed: false,
                style,
            }
        }
    })
}

/// The sheet bbox of a shape, for an outline piece's extreme ordering.
fn bbox_of(shape: &Shape) -> Bbox {
    let mut bbox = Bbox {
        min: [f64::INFINITY, f64::INFINITY],
        max: [f64::NEG_INFINITY, f64::NEG_INFINITY],
    };
    match shape {
        Shape::Line { a, b } => {
            bbox.include(*a);
            bbox.include(*b);
        }
        Shape::Arc {
            centre,
            radius,
            start,
            end,
        } => {
            let sweep = sweep_of(*start, *end);
            for step in 0..=32 {
                let angle = *start + sweep * step as f64 / 32.0;
                bbox.include([
                    centre[0] + radius * angle.cos(),
                    centre[1] + radius * angle.sin(),
                ]);
            }
        }
        Shape::Ellipse {
            centre,
            a,
            b,
            rotation,
            t0,
            t1,
        } => {
            let sweep = sweep_of(*t0, *t1);
            for step in 0..=32 {
                let t = *t0 + sweep * step as f64 / 32.0;
                bbox.include(crate::layout::ellipse_point(*centre, *a, *b, *rotation, t));
            }
        }
        Shape::Polyline { points } => {
            for point in points {
                bbox.include(*point);
            }
        }
    }
    bbox
}

/// Build a pick target from a source-derived id. Only edge and outline pieces
/// pass through here: a view, note or title pick is minted with its target
/// directly, so those arms do not exist to drift.
fn pick_target(pick: &str, bbox: Bbox, extreme: Option<Extreme>) -> Option<super::PickTarget> {
    if let Some(rest) = pick.strip_prefix("e:") {
        let (view, rest) = rest.split_once(':')?;
        // A minted query starts with '?'; an assembly pick puts the instance
        // path before it, and a handle path never contains ':'.
        let (instance, minted) = match rest.strip_prefix('?') {
            Some(_) => (None, rest),
            None => {
                let (instance, minted) = rest.split_once(':')?;
                (Some(instance.to_string()), minted)
            }
        };
        return Some(super::PickTarget::Edge {
            view: view.to_string(),
            minted: minted.to_string(),
            instance,
        });
    }
    if let Some(rest) = pick.strip_prefix("o:") {
        let (view, rest) = rest.split_once(':')?;
        let (head, index) = rest.rsplit_once(':')?;
        let (instance, face) = match head.strip_prefix('?') {
            Some(_) => (None, head),
            None => {
                let (instance, face) = head.split_once(':')?;
                (Some(instance.to_string()), face)
            }
        };
        return Some(super::PickTarget::Outline {
            view: view.to_string(),
            face: face.to_string(),
            index: index.parse().ok()?,
            bbox,
            extreme,
            instance,
        });
    }
    None
}

fn merge(picks: &mut HashMap<String, super::PickTarget>, key: String, target: super::PickTarget) {
    match (picks.get_mut(&key), target) {
        (
            Some(super::PickTarget::Outline { bbox, .. }),
            super::PickTarget::Outline { bbox: extra, .. },
        ) => {
            bbox.include(extra.min);
            bbox.include(extra.max);
        }
        (_, target) => {
            picks.insert(key, target);
        }
    }
}

/// One derived dimension row: what the status card and the MCP measure read.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct DimensionReport {
    pub id: String,
    pub view: String,
    pub kind: &'static str,
    /// The space the value is measured in, `3d` or `2d`: the dimension's own
    /// override, else the view's default.
    pub space: &'static str,
    /// The view's default space, what clearing the override returns to.
    pub space_default: &'static str,
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// True when the reference is gone, so no edit of the dimension measures
    /// it again; absent otherwise.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub lost: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// What the Text field evaluates to: the label without its tolerance or
    /// limits, which are fields of their own.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub main_text: Option<String>,
}

/// One authored centre mark's derived status row: what a status card and the
/// MCP measure read.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct CentreMarkReport {
    pub id: String,
    pub view: String,
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// A view's dimensions and authored centre marks, in one render group.
#[derive(Clone, Debug)]
pub struct DerivedDimensions {
    pub primitives: Vec<Primitive>,
    pub picks: Vec<(String, super::PickTarget)>,
    /// What a drag can take hold of on each dimension.
    pub grabs: Vec<(String, GrabShapes)>,
    /// The rays each measured angle runs between now.
    pub rays: Vec<(String, [Vec3; 2])>,
    pub reports: Vec<DimensionReport>,
    pub centre_mark_reports: Vec<CentreMarkReport>,
    /// The states measured now, for the last-good table.
    pub(super) measured: ViewStates,
    /// The last good states drawn in place of a measurement.
    pub(super) recalled: ViewStates,
    pub(super) export_notes: Vec<ExportNote>,
}

/// What an export says about an annotation it could not measure.
#[derive(Clone, Debug)]
pub(super) struct ExportNote {
    /// The layers the annotation prints on. A layer filter that drops all of
    /// them drops the note.
    pub layers: Vec<String>,
    pub text: String,
}

impl ExportNote {
    /// None when nothing prints that a reader could take for current.
    fn of(
        status: &str,
        recalled: bool,
        label: &str,
        view: &str,
        primitives: &[Primitive],
    ) -> Option<Self> {
        let text = match (status, recalled) {
            _ if primitives.is_empty() => return None,
            ("error", true) => format!(
                "{label} in {view} is no longer valid; it is printed in red as it last was."
            ),
            ("error", false) => {
                format!("{label} in {view} is no longer valid; it is printed as a red mark.")
            }
            ("pending", true) => {
                format!("{label} in {view} was not measured again; it is printed as it last was.")
            }
            _ => return None,
        };
        let mut layers: Vec<String> = primitives
            .iter()
            .map(|shape| shape.style().layer.clone())
            .collect();
        layers.sort_unstable();
        layers.dedup();
        Some(Self { layers, text })
    }
}

/// The dimensions and centre marks a view owns.
#[allow(clippy::too_many_arguments)]
pub(super) fn view_dimensions(
    doc: &DrawingDoc,
    placement: &Placement,
    projection: Option<&Projection>,
    generation: Option<&str>,
    cut_depth: Option<f64>,
    resolutions: &ResolutionStore,
    unit: LengthUnit,
    last_good: &LastGood,
) -> DerivedDimensions {
    let mut primitives = Vec::new();
    let mut picks = Vec::new();
    let mut grabs = Vec::new();
    let mut rays = Vec::new();
    let mut reports = Vec::new();
    let mut centre_mark_reports = Vec::new();
    let mut measured = ViewStates::default();
    let mut recalled = ViewStates::default();
    let mut export_notes = Vec::new();
    for feature in &doc.features {
        match feature {
            DrawingFeature::Dimension {
                id,
                visible,
                dimension,
                ..
            } => {
                if dimension.view.target() != placement.id || *visible == Some(false) {
                    continue;
                }
                let last = last_good.dimension(doc, id, dimension);
                let context = DimensionContext {
                    id,
                    def: dimension,
                    projection,
                    generation,
                    source_doc_id: placement.source.doc_id.as_str(),
                    resolutions,
                    placement,
                    cut_depth,
                    unit,
                    dimension_label: sentence(doc.label_for(id)),
                    view_label: sentence(doc.label_for(&placement.id)),
                    last,
                };
                let out = annotate::dimension(&context);
                export_notes.extend(ExportNote::of(
                    out.status.as_str(),
                    last.is_some(),
                    &context.dimension_label,
                    &context.view_label,
                    &out.primitives,
                ));
                match (out.measured, last) {
                    (Some(state), _) => measured.dimensions.push((id.clone(), state)),
                    (None, Some(last)) => recalled.dimensions.push((id.clone(), last.clone())),
                    (None, None) => {}
                }
                primitives.extend(out.primitives);
                grabs.extend(out.grab.map(|shapes| (id.clone(), shapes)));
                rays.extend(out.rays.map(|pair| (id.clone(), pair)));
                picks.push((
                    format!("d:{id}"),
                    super::PickTarget::Dimension {
                        feature: id.clone(),
                        view: placement.id.clone(),
                    },
                ));
                reports.push(DimensionReport {
                    id: id.clone(),
                    view: placement.id.clone(),
                    kind: dimension.kind.as_str(),
                    space: annotate::effective_space(dimension, placement.frame).as_str(),
                    space_default: annotate::view_space(placement.frame).as_str(),
                    status: out.status.as_str(),
                    message: out.message,
                    lost: out.lost,
                    value: out.value,
                    text: out.text,
                    main_text: out.label.map(|label| label.main),
                });
            }
            DrawingFeature::CentreMark {
                id,
                visible,
                centre_mark,
                ..
            } => {
                if centre_mark.view.target() != placement.id || *visible == Some(false) {
                    continue;
                }
                let pick = format!("m:{id}");
                let label = sentence(doc.label_for(id));
                let view_label = sentence(doc.label_for(&placement.id));
                let unit_to_mm = projection.map_or(1.0, |projection| projection.unit_to_mm);
                let state =
                    centre_mark_state(placement, projection, generation, resolutions, centre_mark);
                let last = last_good.centre_mark(doc, id, centre_mark);
                let (mark, status, message) = match state {
                    MarkState::Shown(mark) => {
                        let state = mark.scaled(unit_to_mm);
                        measured.centre_marks.push((id.clone(), state));
                        (Some(mark), "ok", None)
                    }
                    MarkState::Hidden => (None, "ok", None),
                    MarkState::Pending | MarkState::Lost => {
                        recalled
                            .centre_marks
                            .extend(last.map(|last| (id.clone(), last)));
                        let mark = last.map(|last| last.scaled(1.0 / unit_to_mm));
                        if matches!(state, MarkState::Pending) {
                            let message =
                                format!("{label} in {view_label} waits for the projection");
                            (mark, "pending", Some(message))
                        } else {
                            let remedy = annotate::INSERT_AGAIN;
                            let message = annotate::lost_message(&label, &view_label, None, remedy);
                            (mark, "error", Some(message))
                        }
                    }
                };
                let mut strokes = mark.map_or_else(Vec::new, |mark| {
                    annotate::centre_mark(placement, mark, &pick)
                });
                if status == "error" {
                    annotate::mark_lost(&mut strokes);
                }
                export_notes.extend(ExportNote::of(
                    status,
                    last.is_some(),
                    &label,
                    &view_label,
                    &strokes,
                ));
                primitives.extend(strokes);
                picks.push((
                    pick,
                    super::PickTarget::CentreMark {
                        feature: id.clone(),
                        view: placement.id.clone(),
                    },
                ));
                centre_mark_reports.push(CentreMarkReport {
                    id: id.clone(),
                    view: placement.id.clone(),
                    status,
                    message,
                });
            }
            _ => {}
        }
    }
    DerivedDimensions {
        primitives,
        picks,
        grabs,
        rays,
        reports,
        centre_mark_reports,
        measured,
        recalled,
        export_notes,
    }
}

/// What one authored centre mark's target answers now.
enum MarkState {
    Pending,
    Shown(LastCentreMark),
    /// Resolved, but on a body the view leaves out.
    Hidden,
    Lost,
}

fn centre_mark_state(
    placement: &Placement,
    projection: Option<&Projection>,
    generation: Option<&str>,
    resolutions: &ResolutionStore,
    def: &CentreMarkDef,
) -> MarkState {
    let answer = annotate::anchor::resolve_with_placement(
        &def.anchor,
        projection,
        placement.frame,
        generation,
        placement.source.doc_id.as_str(),
        resolutions,
        placement.scale,
        Some(placement),
    );
    if answer.state == AnchorState::Pending {
        return MarkState::Pending;
    }
    let Some(geometry) = answer.geometry else {
        return MarkState::Lost;
    };
    let Some(projection) = projection else {
        return MarkState::Pending;
    };
    if !annotate::body_shown(projection, geometry.body, placement.bodies.as_deref()) {
        return MarkState::Hidden;
    }
    let mark = match def.anchor.role {
        AnchorRole::Center => geometry
            .circle
            .zip(geometry.axis)
            .filter(|(_, axis)| annotate::anchor::face_on(*axis, placement.frame.n))
            .map(|(circle, _)| LastCentreMark::Cross {
                centre: circle.centre,
                radius: circle.radius,
            }),
        AnchorRole::Axis => geometry
            .face
            .and_then(|index| annotate::face_axis(placement.frame, projection, index)),
        _ => None,
    };
    mark.map_or(MarkState::Lost, MarkState::Shown)
}

/// A message's first word: the label rule's lowercase kind is the start of a
/// sentence in the status card, and of a default view name on the sheet.
pub(crate) fn sentence(text: String) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => text,
    }
}

/// One section or detail mark, or a local cut border, on a parent's annotation
/// group, serialised into the group's rev input so a moved line, circle or
/// border replaces the group.
#[derive(Clone, Debug, serde::Serialize)]
pub(super) struct MarkInput {
    pub id: String,
    pub kind: &'static str,
    pub letter: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub coordinate: Option<f64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub lost: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<crate::doc::features::Side>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ends: Option<crate::doc::features::SectionEnds>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub center: Option<[f64; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub radius: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub circle_label: Option<crate::doc::features::CircleLabelPlace>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line_labels: Option<crate::doc::features::SectionLineLabels>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub boundary: Option<Vec<[f64; 2]>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub traced: Option<bool>,
}

/// What the marks on one parent draw and answer.
pub(super) struct ViewMarks {
    pub primitives: Vec<Primitive>,
    /// The local cut borders, drawn under the view's notes so a note wins where
    /// the two overlap.
    pub borders: Vec<Primitive>,
    pub picks: Vec<(String, super::PickTarget)>,
    /// The words of a mark that are dragged on their own, by their pick: the
    /// child's id already names its title.
    pub grabs: Vec<(String, crate::annotate::GrabShapes)>,
    pub marks: Vec<MarkInput>,
    /// Each visible section of this parent and where it cuts.
    pub cuts: Vec<(String, CutLine)>,
}

/// The section lines and detail circles a parent draws, plus the label the
/// view itself carries. The primitive list and the rev input come from the
/// same walk, so a moving anchor moves the group's revision too.
pub(super) fn view_marks(
    doc: &DrawingDoc,
    placement: &Placement,
    projection: Option<&Projection>,
    generation: Option<&str>,
    resolutions: &ResolutionStore,
    last_good: &LastGood,
) -> ViewMarks {
    let mut primitives = Vec::new();
    let mut borders = Vec::new();
    let mut picks = Vec::new();
    let mut grabs = Vec::new();
    let mut marks = Vec::new();
    let mut cuts = Vec::new();
    let cut_boundaries: Vec<&[[f64; 2]]> = doc
        .features
        .iter()
        .filter_map(|feature| match feature {
            DrawingFeature::LocalCut { local_cut, .. }
                if feature.visible() != Some(false)
                    && local_cut.view.target() == placement.id.as_str() =>
            {
                Some(local_cut.boundary.as_slice())
            }
            _ => None,
        })
        .collect();
    let trace_tolerance = projection.map(|projection| {
        crate::local_cut::border_tolerance(&cut_boundaries, projection.unit_to_mm)
    });
    for feature in &doc.features {
        if feature.visible() == Some(false) {
            continue;
        }
        match feature {
            DrawingFeature::SectionView {
                id, section_view, ..
            } if section_view.parent.target() == placement.id.as_str() => {
                let letter = doc.view_letter(id).unwrap_or_else(|| "?".to_string());
                let parent = CutParent {
                    placement,
                    projection,
                    generation,
                };
                let cut =
                    section_cut::cut_line(doc, id, section_view, &parent, resolutions, last_good);
                if let Some(coordinate) = cut.place() {
                    let drawn = crate::section::DrawnLine {
                        orientation: section_view.line.orientation(),
                        coordinate,
                        ends: section_view.ends,
                    };
                    let drawing = crate::section::section_line_primitives(
                        &letter,
                        drawn,
                        section_view.from,
                        placement,
                        section_view.line_labels,
                    );
                    let mut line = drawing.primitives;
                    if cut.lost_message().is_some() {
                        crate::annotate::mark_lost(&mut line);
                    }
                    let pick = format!("cl:{id}");
                    let mut labels = drawing.labels.into_iter();
                    for primitive in &mut line {
                        if matches!(primitive, Primitive::Text { .. }) {
                            let label = labels.next().expect("a text is a label");
                            let label_pick = format!("sl:{id}:{}", label.end.as_str());
                            primitive.style_mut().pick = Some(label_pick.clone());
                            grabs.push((label_pick.clone(), label.grab_shapes()));
                            picks.push((
                                label_pick,
                                super::PickTarget::SectionLabel {
                                    view: id.clone(),
                                    end: label.end,
                                    at: label.centre,
                                },
                            ));
                        } else {
                            primitive.style_mut().pick = Some(pick.clone());
                        }
                    }
                    let [a, b] = drawn.segment(placement);
                    picks.push((
                        pick,
                        super::PickTarget::SectionLine {
                            view: id.clone(),
                            at: [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5],
                        },
                    ));
                    primitives.extend(line);
                }
                cuts.push((id.clone(), cut));
                marks.push(MarkInput {
                    id: id.clone(),
                    kind: "section",
                    letter,
                    coordinate: cut.place(),
                    lost: cut.lost_message().is_some(),
                    from: Some(section_view.from),
                    ends: section_view.ends,
                    center: None,
                    radius: None,
                    circle_label: None,
                    line_labels: section_view.line_labels,
                    boundary: None,
                    traced: None,
                });
            }
            DrawingFeature::DetailView {
                id, detail_view, ..
            } if detail_view.parent.target() == placement.id.as_str() => {
                let letter = doc.view_letter(id).unwrap_or_else(|| "?".to_string());
                let mut circle = crate::section::detail_circle_primitive(detail_view, placement);
                let pick = format!("dc:{id}");
                circle.style_mut().pick = Some(pick.clone());
                primitives.push(circle);
                picks.push((
                    pick,
                    super::PickTarget::DetailCircle {
                        view: id.clone(),
                        at: placement.model_to_sheet(detail_view.center),
                        radius: detail_view.radius * placement.scale,
                    },
                ));
                let label = crate::section::detail_circle_label(&letter, detail_view, placement);
                let pick = format!("dl:{id}");
                primitives.push(label.primitive(Some(pick.clone())));
                grabs.push((pick.clone(), label.grab_shapes()));
                picks.push((
                    pick,
                    super::PickTarget::DetailLabel {
                        view: id.clone(),
                        at: label.centre,
                    },
                ));
                marks.push(MarkInput {
                    id: id.clone(),
                    kind: "detail",
                    letter,
                    coordinate: None,
                    lost: false,
                    from: None,
                    ends: None,
                    center: Some(detail_view.center),
                    radius: Some(detail_view.radius),
                    circle_label: detail_view.circle_label,
                    line_labels: None,
                    boundary: None,
                    traced: None,
                });
            }
            DrawingFeature::LocalCut { id, local_cut, .. }
                if local_cut.view.target() == placement.id.as_str() =>
            {
                let sheet: Vec<[f64; 2]> = local_cut
                    .boundary
                    .iter()
                    .map(|point| placement.model_to_sheet(*point))
                    .collect();
                if sheet.len() < 3 {
                    continue;
                }
                let pick = format!("lc:{id}");
                let traced = match (projection, trace_tolerance) {
                    (Some(projection), Some(tolerance)) => {
                        crate::local_cut::border_traced(&local_cut.boundary, projection, tolerance)
                    }
                    _ => false,
                };
                let style = Style::new(style::CUT_HIT, style::layer(style::CUT_HIT))
                    .with_pick(Some(pick.clone()));
                borders.push(Primitive::LwPolyline {
                    points: sheet,
                    closed: true,
                    style,
                });
                picks.push((
                    pick,
                    super::PickTarget::LocalCut {
                        feature: id.clone(),
                        view: placement.id.clone(),
                        traced,
                    },
                ));
                marks.push(MarkInput {
                    id: id.clone(),
                    kind: "local_cut",
                    letter: String::new(),
                    coordinate: None,
                    lost: false,
                    from: None,
                    ends: None,
                    center: None,
                    radius: None,
                    circle_label: None,
                    line_labels: None,
                    boundary: Some(local_cut.boundary.clone()),
                    traced: Some(traced),
                });
            }
            _ => {}
        }
    }
    ViewMarks {
        primitives,
        borders,
        picks,
        grabs,
        marks,
        cuts,
    }
}

pub(super) struct SheetContext<'a> {
    pub id: &'a str,
    pub sheet: &'a SheetDef,
    pub angle: ProjectionAngle,
    pub paper: [f64; 2],
    pub number: usize,
    pub count: usize,
    pub rev: u64,
    pub items: &'a [TextItem<'a>],
}

pub(super) fn sheet_model(context: &SheetContext<'_>) -> super::SheetModel {
    let id = context.id;
    let sheet_def = context.sheet;
    let angle = context.angle;
    let paper = context.paper;
    let number = context.number;
    let count = context.count;
    let layout = sheet::layout(paper, angle);
    let mut primitives = sheet::primitives(&layout, id, sheet_def, number, count);
    let mut picks = Vec::new();
    for field in title_block::pick_fields(&layout.title_block) {
        picks.push((
            format!("t:{id}:{field}"),
            super::PickTarget::Title {
                sheet: id.to_string(),
                field: field.to_string(),
            },
        ));
    }
    let mut grabs = Vec::new();
    super::note::sheet_items(&mut primitives, &mut picks, &mut grabs, context.items);
    super::SheetModel {
        id: id.to_string(),
        layout,
        paper,
        primitives,
        picks,
        grabs,
        rev: context.rev,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::frames::ViewFrame;
    use crate::projection::{
        Body, Curve2d, EdgeGeom, EdgeRow, FaceRow, Frame, Projection, Segment, SurfaceFacts,
    };

    fn placement(options: style::LineOptions) -> Placement {
        Placement {
            id: "v1".to_string(),
            projection_view: "v1".to_string(),
            sheet: "s1".to_string(),
            source: crate::doc::features::SourceRef {
                doc_id: "part-demo".to_string(),
                kind: crate::doc::features::SourceKind::Part,
            },
            frame: ViewFrame::named(crate::doc::features::NamedView::Front),
            at: [100.0, 100.0],
            scale: 1.0,
            box_centre: [5.0, 0.0],
            box_size: [10.0, 10.0],
            origin_on_sheet: [95.0, 100.0],
            options,
            algo: crate::doc::features::HlrAlgo::Exact,
            bodies: None,
            instances: None,
        }
    }

    fn projection(segments: Vec<Segment>, edges: Vec<EdgeRow>, faces: Vec<FaceRow>) -> Projection {
        Projection {
            version: 2,
            unit_to_mm: 1.0,
            frame: Frame {
                origin: [0.0, 0.0, 0.0],
                dir: [0.0, 0.0, -1.0],
                x_dir: [1.0, 0.0, 0.0],
            },
            strings: vec!["body".to_string(), "?edge".to_string(), "?face".to_string()],
            bodies: vec![Body {
                id: 0,
                instance_path: None,
            }],
            edges,
            vertices: Vec::new(),
            faces,
            segments,
            regions: Vec::new(),
            threads: Vec::new(),
            depth_extent: None,
            hlr_ms: 0.0,
        }
    }

    fn line_segment(class: u8, source_kind: u8, source: u32) -> Segment {
        Segment {
            class,
            source_kind,
            source,
            curve: Curve2d::Line {
                p0: [0.0, 0.0],
                p1: [10.0, 0.0],
            },
        }
    }

    fn edge() -> EdgeRow {
        EdgeRow {
            body: 0,
            query: 1,
            geom: EdgeGeom::Line {
                start: [0.0, 0.0, 0.0],
                end: [10.0, 0.0, 0.0],
            },
        }
    }

    fn face() -> FaceRow {
        FaceRow {
            body: 0,
            query: 2,
            facts: SurfaceFacts::Flat {
                centroid: [5.0, 0.0, 0.0],
                normal: [0.0, 0.0, 1.0],
            },
        }
    }

    fn geometry(
        placement: &Placement,
        projection: Option<&Projection>,
        used_fallback: bool,
    ) -> crate::render::DerivedGeometry {
        super::geometry(placement, projection, None, used_fallback)
    }

    fn shown() -> style::LineOptions {
        style::LineOptions {
            hidden_lines: true,
            tangent_edges: crate::doc::features::TangentEdges::Hidden,
        }
    }

    #[test]
    fn a_visible_tangent_piece_is_a_deliberate_drop_not_a_lost_line() {
        let out = geometry(
            &placement(shown()),
            Some(&projection(
                vec![line_segment(0x05, 0, 0)],
                vec![edge()],
                Vec::new(),
            )),
            false,
        );
        assert!(out.primitives.is_empty());
        assert_eq!(out.drops.style, 0);
        assert_eq!(out.drops.lost(), 0);
    }

    #[test]
    fn an_outline_piece_with_the_smooth_bit_draws() {
        for class in [0x15, 0x0d] {
            let out = geometry(
                &placement(shown()),
                Some(&projection(
                    vec![line_segment(class, 1, 0)],
                    Vec::new(),
                    vec![face()],
                )),
                false,
            );
            assert_eq!(out.primitives.len(), 1, "class {class:#x}");
            assert_eq!(
                out.primitives[0].style().id,
                style::VISIBLE,
                "class {class:#x}"
            );
            assert!(out.drops.is_empty());
        }
    }

    #[test]
    fn a_hidden_outline_piece_with_the_smooth_bit_is_a_hidden_line() {
        let out = geometry(
            &placement(shown()),
            Some(&projection(
                vec![line_segment(0x14, 1, 0)],
                Vec::new(),
                vec![face()],
            )),
            false,
        );
        assert_eq!(out.primitives.len(), 1);
        assert_eq!(out.primitives[0].style().id, style::HIDDEN);
        assert!(out.drops.is_empty());

        let off = geometry(
            &placement(style::LineOptions {
                hidden_lines: false,
                tangent_edges: crate::doc::features::TangentEdges::Hidden,
            }),
            Some(&projection(
                vec![line_segment(0x14, 1, 0)],
                Vec::new(),
                vec![face()],
            )),
            false,
        );
        assert!(off.primitives.is_empty());
        assert_eq!(off.drops.style, 0);
    }

    #[test]
    fn a_hidden_piece_off_is_not_counted_as_a_loss() {
        let out = geometry(
            &placement(style::LineOptions {
                hidden_lines: false,
                tangent_edges: crate::doc::features::TangentEdges::Hidden,
            }),
            Some(&projection(
                vec![line_segment(0x02, 0, 0)],
                vec![edge()],
                Vec::new(),
            )),
            false,
        );
        assert!(out.primitives.is_empty());
        assert_eq!(out.drops.style, 0);
    }

    #[test]
    fn a_segment_whose_face_row_does_not_exist_is_skipped_and_counted() {
        // A face-source segment whose row index does not exist has no pick, so
        // the encoder must never draw it anonymously; the count says it went.
        let out = geometry(
            &placement(shown()),
            Some(&projection(
                vec![line_segment(0x11, 1, 9)],
                Vec::new(),
                vec![face()],
            )),
            false,
        );
        assert!(out.primitives.is_empty());
        assert_eq!(out.drops.pick, 1);
        assert_eq!(out.drops.lost(), 1);
    }

    #[test]
    fn a_good_edge_piece_draws_and_counts_no_drop() {
        let out = geometry(
            &placement(shown()),
            Some(&projection(
                vec![line_segment(0x01, 0, 0)],
                vec![edge()],
                Vec::new(),
            )),
            false,
        );
        assert_eq!(out.primitives.len(), 1);
        assert!(out.drops.is_empty());
        assert_eq!(out.drops.lost(), 0);
    }

    #[test]
    fn a_canonical_arc_piece_draws_its_authored_sweep() {
        // The DVP arc contract (`Curve2d`): a piece runs counter-clockwise from
        // its first angle to its second. A 270 degree piece must draw as 270
        // degrees, never as the 90 degree complement a clockwise reading gives.
        let start = 30f64.to_radians();
        let end = 300f64.to_radians();
        let segment = Segment {
            class: 0x01,
            source_kind: 0,
            source: 0,
            curve: Curve2d::Arc {
                center: [0.0, 0.0],
                radius: 5.0,
                angle_start: start,
                angle_end: end,
            },
        };
        let out = geometry(
            &placement(shown()),
            Some(&projection(vec![segment], vec![edge()], Vec::new())),
            false,
        );
        assert_eq!(out.primitives.len(), 1);
        match &out.primitives[0] {
            Primitive::Arc {
                start_angle,
                end_angle,
                ccw,
                ..
            } => {
                assert!(*ccw);
                assert!((start_angle - start).abs() < 1e-12);
                assert!((end_angle - start_angle - (end - start)).abs() < 1e-12);
            }
            other => panic!("expected an arc, got {other:?}"),
        }
    }
}
