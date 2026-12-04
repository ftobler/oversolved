//! View mutations: base and projected views, placement and per-view options.
//!
//! A projected view stores no sheet coordinate. Its placement is derived from
//! the parent, the side its viewer stands on and the projection angle, so the
//! only authored value a drag can move is its offset along that derived side.

use doc_core::document::Applied;
use doc_core::ids::IdSource;
use doc_core::refusal::Refusal;

use crate::doc::features::{
    BaseViewDef, DrawingFeature, HlrAlgo, ProjectedViewDef, Ratio, Side, SourceRef, TangentEdges,
    ViewOrientation,
};
use crate::doc::DrawingDoc;
use crate::mutations::family::{ViewField, ViewFieldValue};
use crate::mutations::{finite_point, pick_id, ratio_must_be_valid};

/// A projected view dragged across its parent stops just short of it rather
/// than collapsing onto the parent's centre.
pub const MIN_PROJECTED_OFFSET: f64 = 0.001;

#[allow(clippy::too_many_arguments)]
pub(crate) fn add_base_view(
    doc: &mut DrawingDoc,
    ids: &mut IdSource,
    given_id: Option<&str>,
    sheet: &str,
    source: SourceRef,
    orientation: ViewOrientation,
    scale: Option<Ratio>,
    at: [f64; 2],
    instances: Option<Vec<String>>,
) -> Result<Applied, Refusal> {
    match doc.feature(sheet) {
        None => return Err(Refusal::refused("the sheet is not in the drawing")),
        Some(feature) if !feature.is_sheet() => {
            return Err(Refusal::refused("the target is not a sheet"));
        }
        Some(_) => {}
    }
    if source.doc_id.is_empty() {
        return Err(Refusal::refused("the source has no document id"));
    }
    if !orientation.frame_is_usable() {
        return Err(Refusal::refused(
            "the view direction and up vector must not be parallel or zero",
        ));
    }
    if let Some(scale) = scale {
        ratio_must_be_valid(scale)?;
    }
    finite_point(at, "view position")?;
    let id = pick_id(doc, ids, given_id)?;
    doc.features.push(DrawingFeature::BaseView {
        id: id.clone(),
        label: None,
        visible: None,
        base_view: BaseViewDef {
            sheet: crate::doc::refs::Ref::new(sheet),
            source,
            orientation,
            scale,
            at,
            hidden_lines: None,
            tangent_edges: None,
            algo: None,
            bodies: None,
            instances,
            centre_marks: None,
        },
    });
    Ok(Applied {
        created: vec![id.clone()],
        touched: vec![id],
    })
}

pub(crate) fn add_projected_view(
    doc: &mut DrawingDoc,
    ids: &mut IdSource,
    given_id: Option<&str>,
    parent: &str,
    from: Side,
    offset: f64,
) -> Result<Applied, Refusal> {
    match doc.feature(parent) {
        None => return Err(Refusal::refused("the parent view is not in the drawing")),
        Some(feature) if !feature.is_view() => {
            return Err(Refusal::refused("the parent is not a view"));
        }
        Some(_) => {}
    }
    if !offset.is_finite() || offset <= 0.0 {
        return Err(Refusal::refused("the offset must be greater than zero"));
    }
    let parent_target = crate::doc::refs::Ref::new(parent).target().to_string();
    let side_taken = doc.features.iter().any(|feature| match feature {
        DrawingFeature::ProjectedView { projected_view, .. } => {
            projected_view.parent.target() == parent_target && projected_view.from == from
        }
        _ => false,
    });
    if side_taken {
        return Err(Refusal::refused(
            "that side of the parent already has a view",
        ));
    }
    let id = pick_id(doc, ids, given_id)?;
    doc.features.push(DrawingFeature::ProjectedView {
        id: id.clone(),
        label: None,
        visible: None,
        projected_view: ProjectedViewDef {
            parent: crate::doc::refs::Ref::new(parent),
            from,
            offset,
            hidden_lines: None,
            tangent_edges: None,
            centre_marks: None,
        },
    });
    Ok(Applied {
        created: vec![id.clone()],
        touched: vec![id],
    })
}

enum MovePlan {
    Base,
    Offset(f64),
}

pub(crate) fn move_view(
    doc: &mut DrawingDoc,
    target: &str,
    to: [f64; 2],
) -> Result<Applied, Refusal> {
    let Some(feature) = doc.feature(target) else {
        return Err(Refusal::refused("that view is not in the drawing"));
    };
    let id = feature.id().to_string();
    finite_point(to, "view position")?;
    let plan = match feature {
        DrawingFeature::BaseView { .. } => MovePlan::Base,
        DrawingFeature::ProjectedView { projected_view, .. } => {
            let parent = doc
                .view_position(projected_view.parent.target())
                .ok_or_else(|| Refusal::refused("the view has no usable parent chain"))?;
            let [dx, dy] = doc.projected_sheet_direction(projected_view);
            let along = (to[0] - parent[0]) * dx + (to[1] - parent[1]) * dy;
            MovePlan::Offset(along.max(MIN_PROJECTED_OFFSET))
        }
        _ => return Err(Refusal::refused("that target is not a view")),
    };
    match (doc.feature_mut(&id), plan) {
        (Some(DrawingFeature::BaseView { base_view, .. }), MovePlan::Base) => {
            base_view.at = to;
        }
        (Some(DrawingFeature::ProjectedView { projected_view, .. }), MovePlan::Offset(offset)) => {
            projected_view.offset = offset;
        }
        _ => return Err(Refusal::refused("that target is not a view")),
    }
    let mut touched = vec![id];
    let moved = touched[0].clone();
    touched.extend(doc.projected_descendants(&moved));
    let notes = doc.notes_attached_to(&touched);
    touched.extend(notes);
    Ok(Applied {
        created: Vec::new(),
        touched,
    })
}

enum ViewUpdate {
    Scale(Option<Ratio>),
    Orientation(ViewOrientation),
    Source(SourceRef),
    HiddenLines(Option<bool>),
    TangentEdges(Option<TangentEdges>),
    Algo(Option<HlrAlgo>),
    Bodies(Option<Vec<String>>),
    Instances(Option<Vec<String>>),
    CentreMarks(Option<crate::doc::features::CentreMarks>),
}

pub(crate) fn set_view_field(
    doc: &mut DrawingDoc,
    target: &str,
    field: ViewField,
    value: &ViewFieldValue,
) -> Result<Applied, Refusal> {
    let Some(feature) = doc.feature(target) else {
        return Err(Refusal::refused("that view is not in the drawing"));
    };
    let id = feature.id().to_string();
    let base = feature.is_base_view();
    if !feature.is_view() {
        return Err(Refusal::refused("that target is not a view"));
    }
    // The kind check comes before the value: a projected view asked for a
    // base-only field is refused for the inheritance rule whatever value it
    // carried.
    let base_only = matches!(
        field,
        ViewField::Scale
            | ViewField::Orientation
            | ViewField::Source
            | ViewField::Algo
            | ViewField::Bodies
            | ViewField::Instances
    );
    if base_only && !base {
        return Err(Refusal::refused(
            "a projected view inherits that field from its parent",
        ));
    }
    let mut propagated = false;
    let update = match field {
        ViewField::Scale => match value {
            ViewFieldValue::Scale(scale) => {
                ratio_must_be_valid(*scale)?;
                propagated = true;
                ViewUpdate::Scale(Some(*scale))
            }
            ViewFieldValue::Clear(_) => {
                propagated = true;
                ViewUpdate::Scale(None)
            }
            _ => return Err(value_does_not_fit()),
        },
        ViewField::Orientation => match value {
            ViewFieldValue::Orientation(orientation) => {
                if !orientation.frame_is_usable() {
                    return Err(Refusal::refused(
                        "the view direction and up vector must not be parallel or zero",
                    ));
                }
                propagated = true;
                ViewUpdate::Orientation(orientation.clone())
            }
            _ => return Err(value_does_not_fit()),
        },
        ViewField::Source => match value {
            ViewFieldValue::Source(source) => {
                if source.doc_id.is_empty() {
                    return Err(Refusal::refused("the view needs a source document"));
                }
                propagated = true;
                ViewUpdate::Source(source.clone())
            }
            _ => return Err(value_does_not_fit()),
        },
        ViewField::HiddenLines => match value {
            ViewFieldValue::Toggle(hidden) => ViewUpdate::HiddenLines(Some(*hidden)),
            ViewFieldValue::Clear(_) => ViewUpdate::HiddenLines(None),
            _ => return Err(value_does_not_fit()),
        },
        ViewField::TangentEdges => match value {
            ViewFieldValue::Tangent(tangent) => ViewUpdate::TangentEdges(Some(*tangent)),
            ViewFieldValue::Clear(_) => ViewUpdate::TangentEdges(None),
            _ => return Err(value_does_not_fit()),
        },
        ViewField::Algo => match value {
            ViewFieldValue::Algo(algo) => ViewUpdate::Algo(Some(*algo)),
            ViewFieldValue::Clear(_) => ViewUpdate::Algo(None),
            _ => return Err(value_does_not_fit()),
        },
        ViewField::Bodies => match value {
            ViewFieldValue::Bodies(bodies) => ViewUpdate::Bodies(Some(bodies.clone())),
            ViewFieldValue::Clear(_) => ViewUpdate::Bodies(None),
            _ => return Err(value_does_not_fit()),
        },
        ViewField::Instances => match value {
            ViewFieldValue::Instances(instances) => ViewUpdate::Instances(Some(instances.clone())),
            ViewFieldValue::Clear(_) => ViewUpdate::Instances(None),
            _ => return Err(value_does_not_fit()),
        },
        ViewField::CentreMarks => match value {
            ViewFieldValue::CentreMarks(marks) => ViewUpdate::CentreMarks(Some(*marks)),
            ViewFieldValue::Clear(_) => ViewUpdate::CentreMarks(None),
            _ => return Err(value_does_not_fit()),
        },
    };
    let Some(feature) = doc.feature_mut(&id) else {
        return Err(Refusal::refused("that view is not in the drawing"));
    };
    match (feature, update) {
        (DrawingFeature::BaseView { base_view, .. }, ViewUpdate::Scale(scale)) => {
            base_view.scale = scale;
        }
        (DrawingFeature::BaseView { base_view, .. }, ViewUpdate::Orientation(orientation)) => {
            base_view.orientation = orientation;
        }
        (DrawingFeature::BaseView { base_view, .. }, ViewUpdate::Source(source)) => {
            base_view.source = source;
        }
        (DrawingFeature::BaseView { base_view, .. }, ViewUpdate::HiddenLines(hidden)) => {
            base_view.hidden_lines = hidden;
        }
        (DrawingFeature::BaseView { base_view, .. }, ViewUpdate::TangentEdges(tangent)) => {
            base_view.tangent_edges = tangent;
        }
        (DrawingFeature::BaseView { base_view, .. }, ViewUpdate::Algo(algo)) => {
            base_view.algo = algo;
        }
        (DrawingFeature::BaseView { base_view, .. }, ViewUpdate::Bodies(bodies)) => {
            base_view.bodies = bodies;
        }
        (DrawingFeature::BaseView { base_view, .. }, ViewUpdate::Instances(instances)) => {
            base_view.instances = instances;
        }
        (DrawingFeature::BaseView { base_view, .. }, ViewUpdate::CentreMarks(marks)) => {
            base_view.centre_marks = marks;
        }
        (DrawingFeature::ProjectedView { projected_view, .. }, ViewUpdate::HiddenLines(hidden)) => {
            projected_view.hidden_lines = hidden;
        }
        (
            DrawingFeature::ProjectedView { projected_view, .. },
            ViewUpdate::TangentEdges(tangent),
        ) => {
            projected_view.tangent_edges = tangent;
        }
        (DrawingFeature::ProjectedView { projected_view, .. }, ViewUpdate::CentreMarks(marks)) => {
            projected_view.centre_marks = marks;
        }
        _ => return Err(value_does_not_fit()),
    }
    let mut touched = vec![id];
    if propagated {
        let changed = touched[0].clone();
        touched.extend(doc.projected_descendants(&changed));
    }
    let notes = doc.notes_attached_to(&touched);
    touched.extend(notes);
    // The marks live in a view's dimensions group, so that group moves too.
    let dimensions = doc.dimensions_of(&touched);
    touched.extend(dimensions);
    Ok(Applied {
        created: Vec::new(),
        touched,
    })
}

fn value_does_not_fit() -> Refusal {
    Refusal::refused("that value is not valid for that field")
}
