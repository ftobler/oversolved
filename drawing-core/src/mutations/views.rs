//! View mutations: base and projected views, placement and per-view options.
//!
//! A projected view stores no sheet coordinate, only its place from the parent.
//! An axis view's direction is derived from the side its viewer stands on and
//! the projection angle, so a drag moves only its offset along that side. A
//! diagonal (isometric) view has no alignment to keep: a drag writes its shift
//! freely, and the corner it looks from never changes.

use doc_core::document::Applied;
use doc_core::ids::IdSource;
use doc_core::refusal::Refusal;

use crate::doc::features::{
    letter_is_blank, BaseViewDef, DetailViewDef, DrawingFeature, HlrAlgo, ProjectedSide,
    ProjectedViewDef, Ratio, SectionLine, SectionViewDef, Side, SourceRef, TangentEdges,
    ViewOrientation,
};
use crate::doc::refs::Ref;
use crate::doc::{split_numbered_name, DrawingDoc};
use crate::mutations::family::{
    DetailField, DetailFieldValue, NamedSource, SectionField, SectionFieldValue, ViewField,
    ViewFieldValue,
};
use crate::mutations::{finite_point, pick_id, ratio_must_be_valid};

/// An axis view dragged across its parent stops just short of it rather
/// than collapsing onto the parent's centre.
pub const MIN_PROJECTED_OFFSET: f64 = 0.001;

#[allow(clippy::too_many_arguments)]
pub(crate) fn add_base_view(
    doc: &mut DrawingDoc,
    ids: &mut IdSource,
    given_id: Option<&str>,
    sheet: &str,
    source: SourceRef,
    name: Option<&str>,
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
    let label = name.map(|name| numbered_after(doc, name)).transpose()?;
    let id = pick_id(doc, ids, given_id)?;
    doc.features.push(DrawingFeature::BaseView {
        id: id.clone(),
        label,
        visible: None,
        base_view: BaseViewDef {
            sheet: crate::doc::refs::Ref::new(sheet),
            source,
            orientation,
            scale,
            at,
            label_offset: None,
            hidden_lines: None,
            tangent_edges: None,
            algo: None,
            bodies: None,
            instances,
            _legacy_centre_marks: None,
        },
    });
    Ok(Applied {
        created: vec![id.clone()],
        scaled: None,
        touched: vec![id],
    })
}

/// The name of a view of the document called `name`.
fn numbered_after(doc: &DrawingDoc, name: &str) -> Result<String, Refusal> {
    let name = name.trim();
    if name.is_empty() {
        return Err(Refusal::refused("a label cannot be empty"));
    }
    Ok(doc.numbered_view_name(name, 1))
}

pub(crate) fn add_projected_view(
    doc: &mut DrawingDoc,
    ids: &mut IdSource,
    given_id: Option<&str>,
    parent: &str,
    from: ProjectedSide,
    offset: Option<f64>,
    shift: Option<[f64; 2]>,
) -> Result<Applied, Refusal> {
    // A projected view only ever projects from a base view, so a view's
    // placement chain is one step and the user never gets a view of a view.
    match doc.feature(parent) {
        None => return Err(Refusal::refused("the parent view is not in the drawing")),
        Some(feature) if !feature.is_view() => {
            return Err(Refusal::refused("the parent is not a view"));
        }
        Some(feature) if !feature.is_base_view() => {
            return Err(Refusal::refused(format!(
                "a projected view projects from a base view; {} is a {}",
                doc.label_for(parent),
                feature.kind_label()
            )));
        }
        Some(_) => {}
    }
    if let Some(problem) = from.placement_problem(offset, shift) {
        return Err(Refusal::refused(problem));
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
            shift,
            hidden_lines: None,
            tangent_edges: None,
            _legacy_centre_marks: None,
        },
    });
    Ok(Applied {
        created: vec![id.clone()],
        scaled: None,
        touched: vec![id],
    })
}

/// A section's line must name a real cut across its parent, and its viewer
/// side must be perpendicular to the line: a vertical line is looked at from
/// the left or right, a horizontal one from above or below.
fn section_line_usable(line: &SectionLine, from: Side) -> Result<(), Refusal> {
    if !line.orientation().matches_side(from) {
        return Err(Refusal::refused(
            "a vertical section line is viewed from the left or right, a horizontal one from above or below",
        ));
    }
    match line {
        SectionLine::Through { anchor, .. } => {
            if anchor.r#ref.is_empty() {
                return Err(Refusal::refused("the section line needs an anchor"));
            }
            if anchor.rank_without_extreme() {
                return Err(Refusal::refused(
                    "a section edge's rank needs the extreme it is counted from",
                ));
            }
        }
        SectionLine::At { position, .. } => {
            if !position.is_finite() {
                return Err(Refusal::refused(
                    "the section line position must be a finite number",
                ));
            }
        }
    }
    Ok(())
}

/// A drafting letter is one or more characters; two live sections or details
/// cannot share one, because the label would name two places.
fn letter_usable(doc: &DrawingDoc, id: &str, letter: &str) -> Result<(), Refusal> {
    if letter_is_blank(letter) {
        return Err(Refusal::refused("a label cannot be empty"));
    }
    let taken = doc.features.iter().any(|feature| {
        if feature.id() == id {
            return false;
        }
        let other = match feature {
            DrawingFeature::SectionView { section_view, .. } => section_view.letter.as_deref(),
            DrawingFeature::DetailView { detail_view, .. } => detail_view.letter.as_deref(),
            _ => None,
        };
        other == Some(letter)
    });
    if taken {
        return Err(Refusal::refused(
            "that label is already used by another view",
        ));
    }
    Ok(())
}

fn stored_letter(doc: &DrawingDoc, given: Option<&str>) -> Result<String, Refusal> {
    match given {
        Some(letter) => {
            letter_usable(doc, "", letter)?;
            Ok(letter.to_string())
        }
        None => Ok(doc.next_free_letter()),
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn add_section_view(
    doc: &mut DrawingDoc,
    ids: &mut IdSource,
    given_id: Option<&str>,
    parent: &str,
    line: SectionLine,
    from: Side,
    offset: f64,
    letter: Option<&str>,
) -> Result<Applied, Refusal> {
    match doc.feature(parent) {
        None => return Err(Refusal::refused("the parent view is not in the drawing")),
        Some(feature) if !(feature.is_base_view() || feature.is_projected_view()) => {
            return Err(Refusal::refused(
                "a section view is cut through a base or projected view",
            ));
        }
        Some(_) => {}
    }
    if !offset.is_finite() || offset <= 0.0 {
        return Err(Refusal::refused("the offset must be greater than zero"));
    }
    section_line_usable(&line, from)?;
    let letter = stored_letter(doc, letter)?;
    let id = pick_id(doc, ids, given_id)?;
    doc.features.push(DrawingFeature::SectionView {
        id: id.clone(),
        label: None,
        visible: None,
        section_view: SectionViewDef {
            parent: Ref::new(parent),
            line,
            from,
            offset,
            letter: Some(letter),
            hidden_lines: None,
            uncut: None,
            ends: None,
            at: None,
            label_offset: None,
            line_labels: None,
            last: None,
        },
    });
    Ok(Applied {
        created: vec![id.clone()],
        scaled: None,
        touched: vec![id],
    })
}

pub(crate) fn set_section_field(
    doc: &mut DrawingDoc,
    target: &str,
    field: SectionField,
    value: &SectionFieldValue,
) -> Result<Applied, Refusal> {
    let Some(feature) = doc.feature(target) else {
        return Err(Refusal::refused("that view is not in the drawing"));
    };
    let id = feature.id().to_string();
    let DrawingFeature::SectionView { section_view, .. } = feature else {
        return Err(Refusal::refused("that target is not a section view"));
    };
    let mut next = section_view.clone();
    match (field, value) {
        (SectionField::Line, SectionFieldValue::Line(line)) => next.line = line.clone(),
        (SectionField::From, SectionFieldValue::From { from }) => next.from = *from,
        (SectionField::Letter, SectionFieldValue::Letter { letter }) => {
            letter_usable(doc, &id, letter)?;
            next.letter = Some(letter.clone());
        }
        (SectionField::Letter, SectionFieldValue::Clear(_)) => next.letter = None,
        (SectionField::HiddenLines, SectionFieldValue::Toggle(hidden)) => {
            next.hidden_lines = Some(*hidden)
        }
        (SectionField::HiddenLines, SectionFieldValue::Clear(_)) => next.hidden_lines = None,
        // None is how an empty list is stored, so removing the last body leaves
        // the section as if none had ever been named.
        (SectionField::Uncut, SectionFieldValue::Uncut { uncut }) => {
            next.uncut = (!uncut.is_empty()).then(|| uncut.clone())
        }
        (SectionField::Uncut, SectionFieldValue::Clear(_)) => next.uncut = None,
        (SectionField::Ends, SectionFieldValue::Ends { ends }) => {
            if let Some(problem) = ends.problem() {
                return Err(Refusal::refused(problem));
            }
            next.ends = ends.stored();
        }
        (SectionField::Ends, SectionFieldValue::Clear(_)) => next.ends = None,
        (SectionField::At, SectionFieldValue::At { at }) => {
            finite_point(*at, "view position")?;
            next.at = Some(*at);
        }
        (SectionField::At, SectionFieldValue::Clear(_)) => next.at = None,
        (SectionField::LineLabels, SectionFieldValue::LineLabels { line_labels }) => {
            for place in [line_labels.start, line_labels.end].into_iter().flatten() {
                finite_point([place.out, place.ahead], "label position")?;
            }
            next.line_labels = line_labels.stored();
        }
        (SectionField::LineLabels, SectionFieldValue::Clear(_)) => next.line_labels = None,
        _ => return Err(value_does_not_fit()),
    }
    section_line_usable(&next.line, next.from)?;
    if let Some(letter) = &next.letter {
        letter_usable(doc, &id, letter)?;
    }
    if let Some(DrawingFeature::SectionView { section_view, .. }) = doc.feature_mut(&id) {
        *section_view = next;
    }
    let mut touched = vec![id];
    let descendants = doc.projected_descendants(&touched[0]);
    touched.extend(descendants);
    let notes = doc.notes_attached_to(&touched);
    touched.extend(notes);
    let dimensions = doc.dimensions_of(&touched);
    touched.extend(dimensions);
    let centre_marks = doc.centre_marks_of(&touched);
    touched.extend(centre_marks);
    Ok(Applied {
        created: Vec::new(),
        scaled: None,
        touched,
    })
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn add_detail_view(
    doc: &mut DrawingDoc,
    ids: &mut IdSource,
    given_id: Option<&str>,
    parent: &str,
    center: [f64; 2],
    radius: f64,
    scale: Ratio,
    sheet: &str,
    at: [f64; 2],
    letter: Option<&str>,
) -> Result<Applied, Refusal> {
    match doc.feature(parent) {
        None => return Err(Refusal::refused("the parent view is not in the drawing")),
        Some(feature) if feature.is_detail_view() => {
            return Err(Refusal::refused(
                "a detail view cannot enlarge another detail view",
            ));
        }
        Some(feature) if !feature.is_view() => {
            return Err(Refusal::refused("the parent is not a view"));
        }
        Some(_) => {}
    }
    match doc.feature(sheet) {
        None => return Err(Refusal::refused("the sheet is not in the drawing")),
        Some(feature) if !feature.is_sheet() => {
            return Err(Refusal::refused("the target is not a sheet"));
        }
        Some(_) => {}
    }
    if !radius.is_finite() || radius <= 0.0 {
        return Err(Refusal::refused(
            "the detail radius must be greater than zero",
        ));
    }
    ratio_must_be_valid(scale)?;
    finite_point(center, "detail centre")?;
    finite_point(at, "view position")?;
    let letter = stored_letter(doc, letter)?;
    let id = pick_id(doc, ids, given_id)?;
    doc.features.push(DrawingFeature::DetailView {
        id: id.clone(),
        label: None,
        visible: None,
        detail_view: DetailViewDef {
            parent: Ref::new(parent),
            center,
            radius,
            scale,
            sheet: Ref::new(sheet),
            at,
            label_offset: None,
            circle_label: None,
            letter: Some(letter),
        },
    });
    Ok(Applied {
        created: vec![id.clone()],
        scaled: None,
        touched: vec![id],
    })
}

pub(crate) fn set_detail_field(
    doc: &mut DrawingDoc,
    target: &str,
    field: DetailField,
    value: &DetailFieldValue,
) -> Result<Applied, Refusal> {
    let Some(feature) = doc.feature(target) else {
        return Err(Refusal::refused("that view is not in the drawing"));
    };
    let id = feature.id().to_string();
    let DrawingFeature::DetailView { detail_view, .. } = feature else {
        return Err(Refusal::refused("that target is not a detail view"));
    };
    let mut next = detail_view.clone();
    match (field, value) {
        (DetailField::Parent, DetailFieldValue::Parent { parent }) => {
            match doc.feature(parent) {
                None => return Err(Refusal::refused("the parent view is not in the drawing")),
                Some(target) if target.is_detail_view() || !target.is_view() => {
                    return Err(Refusal::refused(
                        "a detail view enlarges a base, projected or section view",
                    ));
                }
                Some(_) => {}
            }
            next.parent = Ref::new(parent);
        }
        (DetailField::Center, DetailFieldValue::Center { center }) => {
            finite_point(*center, "detail centre")?;
            next.center = *center;
        }
        (DetailField::Radius, DetailFieldValue::Radius { radius }) => {
            if !radius.is_finite() || *radius <= 0.0 {
                return Err(Refusal::refused(
                    "the detail radius must be greater than zero",
                ));
            }
            next.radius = *radius;
        }
        (DetailField::Scale, DetailFieldValue::Scale { scale }) => {
            ratio_must_be_valid(*scale)?;
            next.scale = *scale;
        }
        (DetailField::Sheet, DetailFieldValue::Sheet { sheet }) => {
            match doc.feature(sheet) {
                None => return Err(Refusal::refused("the sheet is not in the drawing")),
                Some(target) if !target.is_sheet() => {
                    return Err(Refusal::refused("the target is not a sheet"));
                }
                Some(_) => {}
            }
            next.sheet = Ref::new(sheet);
        }
        (DetailField::At, DetailFieldValue::At { at }) => {
            finite_point(*at, "view position")?;
            next.at = *at;
        }
        (DetailField::CircleLabel, DetailFieldValue::CircleLabel { circle_label }) => {
            finite_point([circle_label.angle, circle_label.gap], "label position")?;
            next.circle_label = Some(*circle_label);
        }
        (DetailField::CircleLabel, DetailFieldValue::Clear(_)) => next.circle_label = None,
        (DetailField::Letter, DetailFieldValue::Letter { letter }) => {
            letter_usable(doc, &id, letter)?;
            next.letter = Some(letter.clone());
        }
        (DetailField::Letter, DetailFieldValue::Clear(_)) => next.letter = None,
        _ => return Err(value_does_not_fit()),
    }
    if let Some(letter) = &next.letter {
        letter_usable(doc, &id, letter)?;
    }
    if let Some(DrawingFeature::DetailView { detail_view, .. }) = doc.feature_mut(&id) {
        *detail_view = next;
    }
    let mut touched = vec![id];
    let notes = doc.notes_attached_to(&touched);
    touched.extend(notes);
    let dimensions = doc.dimensions_of(&touched);
    touched.extend(dimensions);
    let centre_marks = doc.centre_marks_of(&touched);
    touched.extend(centre_marks);
    Ok(Applied {
        created: Vec::new(),
        scaled: None,
        touched,
    })
}

enum MovePlan {
    Base,
    Offset(f64),
    Shift([f64; 2]),
    Free,
}

/// The offset of an aligned view asked to sit at `shift` from its parent: only
/// the component along its derived sheet side counts.
fn offset_along(doc: &DrawingDoc, side: Side, shift: [f64; 2]) -> f64 {
    let [dx, dy] = doc.side_sheet_direction(side);
    (shift[0] * dx + shift[1] * dy).max(MIN_PROJECTED_OFFSET)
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
            let shift = [to[0] - parent[0], to[1] - parent[1]];
            match projected_view.from.axis() {
                Some(side) => MovePlan::Offset(offset_along(doc, side, shift)),
                None => MovePlan::Shift(shift),
            }
        }
        DrawingFeature::SectionView { section_view, .. } => {
            let parent = doc
                .view_position(section_view.parent.target())
                .ok_or_else(|| Refusal::refused("the view has no usable parent chain"))?;
            let shift = [to[0] - parent[0], to[1] - parent[1]];
            MovePlan::Offset(offset_along(doc, section_view.from, shift))
        }
        DrawingFeature::DetailView { .. } => MovePlan::Free,
        _ => return Err(Refusal::refused("that target is not a view")),
    };
    match (doc.feature_mut(&id), plan) {
        (Some(DrawingFeature::BaseView { base_view, .. }), MovePlan::Base) => {
            base_view.at = to;
        }
        (Some(DrawingFeature::ProjectedView { projected_view, .. }), MovePlan::Offset(offset)) => {
            projected_view.offset = Some(offset);
        }
        (Some(DrawingFeature::ProjectedView { projected_view, .. }), MovePlan::Shift(shift)) => {
            projected_view.shift = Some(shift);
        }
        (Some(DrawingFeature::SectionView { section_view, .. }), MovePlan::Offset(offset)) => {
            section_view.offset = offset;
            section_view.at = None;
        }
        (Some(DrawingFeature::DetailView { detail_view, .. }), MovePlan::Free) => {
            detail_view.at = to;
        }
        _ => return Err(Refusal::refused("that target is not a view")),
    }
    let mut touched = vec![id];
    let moved = touched[0].clone();
    touched.extend(doc.projected_descendants(&moved));
    let notes = doc.notes_attached_to(&touched);
    touched.extend(notes);
    let dimensions = doc.dimensions_of(&touched);
    touched.extend(dimensions);
    let centre_marks = doc.centre_marks_of(&touched);
    touched.extend(centre_marks);
    Ok(Applied {
        created: Vec::new(),
        scaled: None,
        touched,
    })
}

/// Store where the title of a base, section or detail view was dropped, relative
/// to the view, so a later view move carries it along.
pub(crate) fn move_view_label(
    doc: &mut DrawingDoc,
    target: &str,
    to: [f64; 2],
) -> Result<Applied, Refusal> {
    finite_point(to, "label position")?;
    let Some(feature) = doc.feature(target) else {
        return Err(Refusal::refused("that view is not in the drawing"));
    };
    let section_at = match feature {
        DrawingFeature::BaseView { .. } | DrawingFeature::DetailView { .. } => None,
        DrawingFeature::SectionView { section_view, .. } => {
            doc.view_position(section_view.parent.target())
                .ok_or_else(|| Refusal::refused("the view has no usable parent chain"))?;
            Some(
                doc.view_position(target)
                    .ok_or_else(|| Refusal::refused("the view has no usable parent chain"))?,
            )
        }
        DrawingFeature::ProjectedView { .. } => {
            return Err(Refusal::refused("a projected view has no title"));
        }
        _ => return Err(Refusal::refused("that target is not a view")),
    };
    let id = feature.id().to_string();
    let Some(feature) = doc.feature_mut(&id) else {
        return Err(Refusal::refused("that view is not in the drawing"));
    };
    let (at, label_offset) = match feature {
        DrawingFeature::BaseView { base_view, .. } => (base_view.at, &mut base_view.label_offset),
        DrawingFeature::DetailView { detail_view, .. } => {
            (detail_view.at, &mut detail_view.label_offset)
        }
        DrawingFeature::SectionView { section_view, .. } => (
            section_at.expect("the section's place was read"),
            &mut section_view.label_offset,
        ),
        _ => return Err(Refusal::refused("that target is not a view")),
    };
    *label_offset = Some([to[0] - at[0], to[1] - at[1]]);
    Ok(Applied {
        created: Vec::new(),
        scaled: None,
        touched: vec![id],
    })
}

enum ViewUpdate {
    Scale(Option<Ratio>),
    Orientation(ViewOrientation),
    /// The new source, and the view's new name when it follows the source's.
    Source(SourceRef, Option<String>),
    HiddenLines(Option<bool>),
    TangentEdges(Option<TangentEdges>),
    Algo(Option<HlrAlgo>),
    Bodies(Option<Vec<String>>),
    Instances(Option<Vec<String>>),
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
    if !feature.is_base_view() && !feature.is_projected_view() {
        return Err(Refusal::refused(
            "a section or detail view is edited through its own field mutation",
        ));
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
        ViewField::Source => {
            let (source, renamed) = match value {
                ViewFieldValue::Source(source) => (source, None),
                ViewFieldValue::NamedSource(named) => {
                    (&named.source, name_after_rebind(doc, feature, named)?)
                }
                _ => return Err(value_does_not_fit()),
            };
            if source.doc_id.is_empty() {
                return Err(Refusal::refused("the view needs a source document"));
            }
            propagated = true;
            ViewUpdate::Source(source.clone(), renamed)
        }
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
        (
            DrawingFeature::BaseView {
                label, base_view, ..
            },
            ViewUpdate::Source(source, renamed),
        ) => {
            base_view.source = source;
            if renamed.is_some() {
                *label = renamed;
            }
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
        (DrawingFeature::ProjectedView { projected_view, .. }, ViewUpdate::HiddenLines(hidden)) => {
            projected_view.hidden_lines = hidden;
        }
        (
            DrawingFeature::ProjectedView { projected_view, .. },
            ViewUpdate::TangentEdges(tangent),
        ) => {
            projected_view.tangent_edges = tangent;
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
    let centre_marks = doc.centre_marks_of(&touched);
    touched.extend(centre_marks);
    Ok(Applied {
        created: Vec::new(),
        scaled: None,
        touched,
    })
}

/// The name a view takes with its new source, or None when it keeps its own:
/// only the generated name of the old document follows.
fn name_after_rebind(
    doc: &DrawingDoc,
    view: &DrawingFeature,
    named: &NamedSource,
) -> Result<Option<String>, Refusal> {
    let old_name = named.old_name.trim();
    let generated = view
        .label()
        .and_then(split_numbered_name)
        .is_some_and(|(stem, _)| stem == old_name);
    if !generated || old_name == named.new_name.trim() {
        return Ok(None);
    }
    numbered_after(doc, &named.new_name).map(Some)
}

pub(crate) fn value_does_not_fit() -> Refusal {
    Refusal::refused("that value is not valid for that field")
}
