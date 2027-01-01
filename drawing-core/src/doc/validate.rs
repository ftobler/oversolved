//! Structural validation of a drawing document.
//!
//! Load refuses a document with any finding here, naming each problem. A
//! reducer is held to the same rules: a document the engine accepts must
//! validate, so an add or set that would leave a dangling reference or an
//! unusable ratio is refused before it is applied.
//!
//! Every message names a feature by label or by kind and ordinal, never by id.

use doc_core::document::{Diagnostic, Document, SkippedFeature};
use serde::Deserialize;
use serde_json::Value;

use crate::context::DrawingContext;
use crate::doc::features::{
    letter_is_blank, Anchor, AnchorRole, DimKind, DrawingFeature, NoteAttach, SheetSize,
    SourceKind, ViewOrientation,
};
use crate::doc::local_cut::{border_edges, LocalCutDef};
use crate::doc::refs::Ref;
use crate::doc::DrawingDoc;

pub fn validate(doc: &DrawingDoc, ctx: &DrawingContext) -> Vec<Diagnostic> {
    let mut diagnostics = Vec::new();
    if doc.oversolved != DrawingDoc::FORMAT {
        diagnostics.push(Diagnostic::new(
            "format",
            "document format number does not match the build",
        ));
    }

    let mut seen_ids: Vec<&str> = Vec::new();
    for feature in &doc.features {
        let label = doc.label_for(feature.id());
        if feature.id().is_empty() {
            diagnostics.push(Diagnostic::new("empty-id", "a feature has no id"));
        }
        if feature.id().starts_with('@') {
            diagnostics.push(Diagnostic::new(
                "invalid-id",
                format!("{} has an id that starts with @", feature.kind_label()),
            ));
        }
        if seen_ids.contains(&feature.id()) {
            diagnostics.push(Diagnostic::new("duplicate-id", "two features share an id"));
        } else {
            seen_ids.push(feature.id());
        }

        match feature {
            DrawingFeature::Sheet { sheet, .. } => {
                if !sheet.scale.is_valid() {
                    diagnostics.push(Diagnostic::new(
                        "bad-ratio",
                        format!("{label} has a scale with a zero part"),
                    ));
                }
                match &sheet.size {
                    SheetSize::Custom { width, height } => {
                        if !DrawingDoc::custom_size_is_usable(*width, *height) {
                            diagnostics.push(Diagnostic::new(
                                "bad-sheet-size",
                                format!("{label} has a paper size that is not a positive millimetre pair"),
                            ));
                        }
                    }
                    named => {
                        if !DrawingDoc::size_is_known(ctx, named) {
                            diagnostics.push(Diagnostic::new(
                                "unknown-sheet-size",
                                format!("{label} has a paper size this build does not know"),
                            ));
                        }
                    }
                }
            }
            DrawingFeature::BaseView { base_view, .. } => {
                if let Some(finding) = bare_ref(&label, &base_view.sheet) {
                    diagnostics.push(finding);
                }
                match doc.feature(base_view.sheet.target()) {
                    None => diagnostics.push(Diagnostic::new(
                        "missing-ref",
                        format!("{label} references a sheet that is not in the drawing"),
                    )),
                    Some(target) if !target.is_sheet() => diagnostics.push(Diagnostic::new(
                        "wrong-kind-ref",
                        format!("{label} references a feature that is not a sheet"),
                    )),
                    Some(_) => {}
                }
                if base_view.source.doc_id.is_empty() {
                    diagnostics.push(Diagnostic::new(
                        "empty-source",
                        format!("{label} has no source document"),
                    ));
                }
                match &base_view.orientation {
                    ViewOrientation::Dir { .. } if !base_view.orientation.frame_is_usable() => {
                        diagnostics.push(Diagnostic::new(
                            "parallel-frame",
                            format!("{label} has a view direction parallel to its up vector"),
                        ));
                    }
                    _ => {}
                }
                if base_view.scale.is_some_and(|scale| !scale.is_valid()) {
                    diagnostics.push(Diagnostic::new(
                        "bad-ratio",
                        format!("{label} has a scale with a zero part"),
                    ));
                }
                if base_view
                    .label_offset
                    .is_some_and(|offset| !point_is_finite(offset))
                {
                    diagnostics.push(Diagnostic::new(
                        "not-finite",
                        format!("{label} has a label position that is not finite"),
                    ));
                }
                if !point_is_finite(base_view.at) {
                    diagnostics.push(Diagnostic::new(
                        "not-finite",
                        format!("{label} has a position that is not finite"),
                    ));
                }
            }
            DrawingFeature::ProjectedView { projected_view, .. } => {
                if let Some(finding) = bare_ref(&label, &projected_view.parent) {
                    diagnostics.push(finding);
                }
                match doc.feature(projected_view.parent.target()) {
                    None => diagnostics.push(Diagnostic::new(
                        "missing-ref",
                        format!("{label} references a parent view that is not in the drawing"),
                    )),
                    // The parent is a base view directly, so a projected view
                    // can neither loop nor end anywhere else: section parents
                    // are base or projected views and detail parents are not
                    // details, which keeps every view chain finite.
                    Some(target) if !target.is_base_view() => diagnostics.push(Diagnostic::new(
                        "wrong-kind-ref",
                        format!("{label} is projected from a feature that is not a base view"),
                    )),
                    Some(_) => {}
                }
                if let Some(problem) = projected_view
                    .from
                    .placement_problem(projected_view.offset, projected_view.shift)
                {
                    diagnostics.push(Diagnostic::new(
                        "bad-offset",
                        format!("{label} is placed wrongly: {problem}"),
                    ));
                }
            }
            DrawingFeature::SectionView { section_view, .. } => {
                if let Some(finding) = bare_ref(&label, &section_view.parent) {
                    diagnostics.push(finding);
                }
                match doc.feature(section_view.parent.target()) {
                    None => diagnostics.push(Diagnostic::new(
                        "missing-ref",
                        format!("{label} references a parent view that is not in the drawing"),
                    )),
                    Some(target) if !(target.is_base_view() || target.is_projected_view()) => {
                        diagnostics.push(Diagnostic::new(
                            "wrong-kind-ref",
                            format!("{label} is cut through a feature that is not a base or projected view"),
                        ))
                    }
                    Some(_) => {}
                }
                if !section_view.offset.is_finite() || section_view.offset <= 0.0 {
                    diagnostics.push(Diagnostic::new(
                        "bad-offset",
                        format!("{label} has an offset that is not greater than zero"),
                    ));
                }
                if !section_view
                    .line
                    .orientation()
                    .matches_side(section_view.from)
                {
                    diagnostics.push(Diagnostic::new(
                        "section-line-side",
                        format!("{label} has a viewer side that does not face its section line"),
                    ));
                }
                match &section_view.line {
                    crate::doc::features::SectionLine::Through { anchor, .. } => {
                        if anchor.r#ref.is_empty() {
                            diagnostics.push(Diagnostic::new(
                                "empty-anchor",
                                format!("{label} has a section line with no anchor"),
                            ));
                        }
                        check_rank_without_extreme(&label, anchor, &mut diagnostics);
                    }
                    crate::doc::features::SectionLine::At { position, .. } => {
                        if !position.is_finite() {
                            diagnostics.push(Diagnostic::new(
                                "not-finite",
                                format!("{label} has a section line position that is not finite"),
                            ));
                        }
                    }
                }
                if let Some(problem) = section_view.ends.and_then(|ends| ends.problem()) {
                    diagnostics.push(Diagnostic::new(
                        "section-ends",
                        format!("{label}: {problem}"),
                    ));
                }
                if section_view
                    .at
                    .is_some_and(|at| !at.iter().all(|value| value.is_finite()))
                {
                    diagnostics.push(Diagnostic::new(
                        "not-finite",
                        format!("{label} has a position that is not finite"),
                    ));
                }
                if section_view
                    .label_offset
                    .is_some_and(|offset| !point_is_finite(offset))
                    || section_view
                        .line_labels
                        .is_some_and(|labels| !labels.is_finite())
                {
                    diagnostics.push(Diagnostic::new(
                        "not-finite",
                        format!("{label} has a label position that is not finite"),
                    ));
                }
                if section_view.letter.as_deref().is_some_and(letter_is_blank) {
                    diagnostics.push(Diagnostic::new(
                        "empty-letter",
                        format!("{label} has an empty label"),
                    ));
                }
            }
            DrawingFeature::DetailView { detail_view, .. } => {
                if let Some(finding) = bare_ref(&label, &detail_view.parent) {
                    diagnostics.push(finding);
                }
                match doc.feature(detail_view.parent.target()) {
                    None => diagnostics.push(Diagnostic::new(
                        "missing-ref",
                        format!("{label} references a parent view that is not in the drawing"),
                    )),
                    Some(target) if target.is_detail_view() || !target.is_view() => {
                        diagnostics.push(Diagnostic::new(
                            "wrong-kind-ref",
                            format!("{label} enlarges a feature that is not a base, projected or section view"),
                        ))
                    }
                    Some(_) => {}
                }
                if let Some(finding) = bare_ref(&label, &detail_view.sheet) {
                    diagnostics.push(finding);
                }
                match doc.feature(detail_view.sheet.target()) {
                    None => diagnostics.push(Diagnostic::new(
                        "missing-ref",
                        format!("{label} references a sheet that is not in the drawing"),
                    )),
                    Some(target) if !target.is_sheet() => diagnostics.push(Diagnostic::new(
                        "wrong-kind-ref",
                        format!("{label} references a feature that is not a sheet"),
                    )),
                    Some(_) => {}
                }
                if !detail_view.radius.is_finite() || detail_view.radius <= 0.0 {
                    diagnostics.push(Diagnostic::new(
                        "bad-radius",
                        format!("{label} has a radius that is not greater than zero"),
                    ));
                }
                if !detail_view.scale.is_valid() {
                    diagnostics.push(Diagnostic::new(
                        "bad-ratio",
                        format!("{label} has a scale with a zero part"),
                    ));
                }
                if !point_is_finite(detail_view.center) || !point_is_finite(detail_view.at) {
                    diagnostics.push(Diagnostic::new(
                        "not-finite",
                        format!("{label} has a position that is not finite"),
                    ));
                }
                if detail_view
                    .label_offset
                    .is_some_and(|offset| !point_is_finite(offset))
                    || detail_view
                        .circle_label
                        .is_some_and(|place| !point_is_finite([place.angle, place.gap]))
                {
                    diagnostics.push(Diagnostic::new(
                        "not-finite",
                        format!("{label} has a label position that is not finite"),
                    ));
                }
                if detail_view.letter.as_deref().is_some_and(letter_is_blank) {
                    diagnostics.push(Diagnostic::new(
                        "empty-letter",
                        format!("{label} has an empty label"),
                    ));
                }
            }
            DrawingFeature::LocalCut { local_cut, .. } => {
                validate_local_cut(doc, &label, local_cut, &mut diagnostics);
            }
            DrawingFeature::Dimension { dimension, .. } => {
                if let Some(finding) = bare_ref(&label, &dimension.view) {
                    diagnostics.push(finding);
                }
                match doc.feature(dimension.view.target()) {
                    None => diagnostics.push(Diagnostic::new(
                        "missing-ref",
                        format!("{label} annotates a view that is not in the drawing"),
                    )),
                    Some(target) if !target.is_view() => diagnostics.push(Diagnostic::new(
                        "wrong-kind-ref",
                        format!("{label} annotates a feature that is not a view"),
                    )),
                    Some(_) => {}
                }
                if dimension.a.r#ref.is_empty() {
                    diagnostics.push(Diagnostic::new(
                        "empty-anchor",
                        format!("{label} has an anchor with no reference"),
                    ));
                }
                if dimension
                    .b
                    .as_ref()
                    .is_some_and(|anchor| anchor.r#ref.is_empty())
                {
                    diagnostics.push(Diagnostic::new(
                        "empty-anchor",
                        format!("{label} has an anchor with no reference"),
                    ));
                }
                let assembly_view = matches!(
                    doc.root_base_view(dimension.view.target()),
                    Some(DrawingFeature::BaseView { base_view, .. })
                        if base_view.source.kind == SourceKind::Assembly
                );
                for anchor in std::iter::once(&dimension.a).chain(dimension.b.iter()) {
                    check_rank_without_extreme(&label, anchor, &mut diagnostics);
                    match &anchor.instance {
                        None if assembly_view => diagnostics.push(Diagnostic::new(
                            "missing-instance",
                            format!(
                                "{label} has an anchor without an instance in an assembly view"
                            ),
                        )),
                        Some(instance) if instance.is_empty() => diagnostics.push(Diagnostic::new(
                            "empty-instance",
                            format!("{label} has an anchor with an empty instance"),
                        )),
                        _ => {}
                    }
                }
                match (dimension.kind, dimension.b.is_some()) {
                    (DimKind::Angle, false) => diagnostics.push(Diagnostic::new(
                        "missing-anchor",
                        format!("{label} needs a second anchor for its angle"),
                    )),
                    (DimKind::Radius, true) => diagnostics.push(Diagnostic::new(
                        "extra-anchor",
                        format!("{label} is a radius and takes one anchor"),
                    )),
                    _ => {}
                }
                // A one-anchor diameter may take a direction too: it then reads
                // as a linear diameter across the circle.
                let takes_along = dimension.kind == DimKind::Linear
                    || (dimension.kind == DimKind::Diameter && dimension.b.is_none());
                match (dimension.kind, dimension.along) {
                    (DimKind::Linear, None) => diagnostics.push(Diagnostic::new(
                        "missing-along",
                        format!("{label} is linear and needs its model direction"),
                    )),
                    (_, Some(along))
                        if takes_along && crate::mutations::unit_along(along).is_none() =>
                    {
                        diagnostics.push(Diagnostic::new(
                            "bad-along",
                            format!("{label} has a direction that is not a finite nonzero vector"),
                        ))
                    }
                    (_, None) => {}
                    (_, Some(_)) if takes_along => {}
                    (_, Some(_)) => diagnostics.push(Diagnostic::new(
                        "extra-along",
                        format!(
                            "{label} is neither linear nor a one-anchor diameter and takes no direction"
                        ),
                    )),
                }
                match (dimension.kind, dimension.rays) {
                    (_, None) => {}
                    (DimKind::Angle, Some(rays)) => {
                        if crate::mutations::unit_rays(rays).is_none() {
                            diagnostics.push(Diagnostic::new(
                                "bad-rays",
                                format!("{label} has a ray that is not a finite nonzero vector"),
                            ));
                        }
                    }
                    (_, Some(_)) => diagnostics.push(Diagnostic::new(
                        "extra-rays",
                        format!("{label} is not an angle and takes no rays"),
                    )),
                }
                if !point_is_finite(dimension.text_at) {
                    diagnostics.push(Diagnostic::new(
                        "not-finite",
                        format!("{label} has a text position that is not finite"),
                    ));
                }
                if dimension.text.as_deref() == Some("") {
                    diagnostics.push(Diagnostic::new(
                        "empty-dimension-text",
                        format!("{label} has an empty text override"),
                    ));
                }
                if let Some(problem) = dimension
                    .tolerance
                    .as_ref()
                    .and_then(|tolerance| tolerance.problem())
                {
                    diagnostics.push(Diagnostic::new(
                        "bad-tolerance",
                        format!("{label}: {problem}"),
                    ));
                }
            }
            DrawingFeature::CentreMark { centre_mark, .. } => {
                if let Some(finding) = bare_ref(&label, &centre_mark.view) {
                    diagnostics.push(finding);
                }
                match doc.feature(centre_mark.view.target()) {
                    None => diagnostics.push(Diagnostic::new(
                        "missing-ref",
                        format!("{label} annotates a view that is not in the drawing"),
                    )),
                    Some(target) if !target.is_view() => diagnostics.push(Diagnostic::new(
                        "wrong-kind-ref",
                        format!("{label} annotates a feature that is not a view"),
                    )),
                    Some(_) => {}
                }
                if centre_mark.anchor.r#ref.is_empty() {
                    diagnostics.push(Diagnostic::new(
                        "empty-anchor",
                        format!("{label} has an anchor with no reference"),
                    ));
                }
                if !matches!(
                    centre_mark.anchor.role,
                    AnchorRole::Center | AnchorRole::Axis
                ) {
                    diagnostics.push(Diagnostic::new(
                        "bad-centre-mark-role",
                        format!(
                            "{label} has a centre mark anchor that is neither a centre nor an axis"
                        ),
                    ));
                }
                let assembly_view = matches!(
                    doc.root_base_view(centre_mark.view.target()),
                    Some(DrawingFeature::BaseView { base_view, .. })
                        if base_view.source.kind == SourceKind::Assembly
                );
                match &centre_mark.anchor.instance {
                    None if assembly_view => diagnostics.push(Diagnostic::new(
                        "missing-instance",
                        format!("{label} has an anchor without an instance in an assembly view"),
                    )),
                    Some(instance) if instance.is_empty() => diagnostics.push(Diagnostic::new(
                        "empty-instance",
                        format!("{label} has an anchor with an empty instance"),
                    )),
                    _ => {}
                }
            }
            DrawingFeature::Note { .. } | DrawingFeature::Text { .. } => {
                let Some(note) = feature.text_item() else {
                    continue;
                };
                if let Some(finding) = bare_ref(&label, note.attach.target()) {
                    diagnostics.push(finding);
                }
                let target = doc.feature(note.attach.target().target());
                let wrong_kind = match (note.attach, target) {
                    (_, None) => Some("missing-ref"),
                    (attachment, Some(feature)) => {
                        let wanted = attachment.is_sheet();
                        let is_ok = if wanted {
                            feature.is_sheet()
                        } else {
                            feature.is_view()
                        };
                        (!is_ok).then_some("wrong-kind-ref")
                    }
                };
                match wrong_kind {
                    Some("missing-ref") => diagnostics.push(Diagnostic::new(
                        "missing-ref",
                        format!("{label} is attached to something that is not in the drawing"),
                    )),
                    Some(_) => diagnostics.push(Diagnostic::new(
                        "wrong-kind-ref",
                        format!("{label} is attached to a feature of the wrong kind"),
                    )),
                    None => {}
                }
                let follows_mark = note
                    .leader
                    .as_ref()
                    .and_then(|leader| leader.anchor)
                    .is_some_and(|anchor| anchor.role.is_mark());
                if note.text == Some("") || (note.text.is_none() && !follows_mark) {
                    diagnostics.push(Diagnostic::new(
                        "empty-note-text",
                        format!("{label} has no text"),
                    ));
                }
                if !point_is_finite(note.at) {
                    diagnostics.push(Diagnostic::new(
                        "not-finite",
                        format!("{label} has a position that is not finite"),
                    ));
                }
                if let Some(leader) = &note.leader {
                    if !point_is_finite(leader.at) {
                        diagnostics.push(Diagnostic::new(
                            "not-finite",
                            format!("{label} has a leader position that is not finite"),
                        ));
                    }
                    if let Some(anchor) = leader.anchor {
                        leader_anchor(doc, &label, note.attach, anchor, &mut diagnostics);
                    }
                }
            }
        }
    }

    duplicate_sides(doc, &mut diagnostics);
    duplicate_letters(doc, &mut diagnostics);
    diagnostics
}

/// A section edge counted by rank needs the extreme it is counted from, the
/// same rule the mutation layer refuses with its own sentence. Centre marks
/// are exempt: they are restricted to centre and axis roles.
fn check_rank_without_extreme(label: &str, anchor: &Anchor, diagnostics: &mut Vec<Diagnostic>) {
    if anchor.rank_without_extreme() {
        diagnostics.push(Diagnostic::new(
            "rank-without-extreme",
            format!("{label} has a section edge anchor with a rank but no extreme"),
        ));
    }
}

/// An anchored tip names an element of the note's view, so a sheet note can
/// only have a free one.
fn leader_anchor(
    doc: &DrawingDoc,
    label: &str,
    attach: &NoteAttach,
    anchor: &Anchor,
    diagnostics: &mut Vec<Diagnostic>,
) {
    if attach.is_sheet() {
        diagnostics.push(Diagnostic::new(
            "leader-anchor-on-sheet",
            format!("{label} points at an element but is attached to a sheet"),
        ));
        return;
    }
    if anchor.r#ref.is_empty() {
        diagnostics.push(Diagnostic::new(
            "empty-anchor",
            format!("{label} has a leader anchor with no reference"),
        ));
    }
    check_rank_without_extreme(label, anchor, diagnostics);
    let assembly_view = matches!(
        doc.root_base_view(attach.target().target()),
        Some(DrawingFeature::BaseView { base_view, .. })
            if base_view.source.kind == SourceKind::Assembly
    );
    match &anchor.instance {
        None if assembly_view => diagnostics.push(Diagnostic::new(
            "missing-instance",
            format!("{label} has a leader anchor without an instance in an assembly view"),
        )),
        Some(instance) if instance.is_empty() => diagnostics.push(Diagnostic::new(
            "empty-instance",
            format!("{label} has a leader anchor with an empty instance"),
        )),
        _ => {}
    }
}

fn validate_local_cut(
    doc: &DrawingDoc,
    label: &str,
    cut: &LocalCutDef,
    diagnostics: &mut Vec<Diagnostic>,
) {
    if let Some(finding) = bare_ref(label, &cut.view) {
        diagnostics.push(finding);
    }
    match doc.feature(cut.view.target()) {
        None => diagnostics.push(Diagnostic::new(
            "missing-ref",
            format!("{label} cuts a view that is not in the drawing"),
        )),
        Some(target) if !(target.is_base_view() || target.is_projected_view()) => {
            diagnostics.push(Diagnostic::new(
                "wrong-kind-ref",
                format!("{label} cuts a feature that is not a base or projected view"),
            ))
        }
        Some(_) => {}
    }
    if let Err(problem) = border_edges(&cut.boundary) {
        diagnostics.push(Diagnostic::new(
            "bad-border",
            format!("{label} has a border that cannot be used: {problem}"),
        ));
    }
    if !cut.depth.is_finite() {
        diagnostics.push(Diagnostic::new(
            "not-finite",
            format!("{label} has a depth that is not finite"),
        ));
    } else if cut.depth <= 0.0 {
        diagnostics.push(Diagnostic::new(
            "bad-depth",
            format!("{label} has a depth that is not greater than zero"),
        ));
    }
}

/// Name the first feature that cannot be read. The typed reader only says what
/// is wrong (`missing field `leader``), not where in the log it is.
pub(super) fn unreadable_feature(value: &Value) -> Option<String> {
    let features = value.get("features")?.as_array()?;
    features.iter().enumerate().find_map(|(index, feature)| {
        let error = DrawingFeature::deserialize(feature).err()?;
        Some(format!("{}: {error}", feature_name(features, index)))
    })
}

/// Drop every log entry the typed feature reader refuses, in log order, for a
/// lenient open. The returned names follow `unreadable_feature`'s rule.
pub(super) fn skip_unreadable_features(value: &mut Value) -> Vec<SkippedFeature> {
    let Some(features) = value.get_mut("features").and_then(Value::as_array_mut) else {
        return Vec::new();
    };
    let mut skipped = Vec::new();
    let mut kept = Vec::with_capacity(features.len());
    for (index, feature) in features.iter().enumerate() {
        match DrawingFeature::deserialize(feature) {
            Ok(_) => kept.push(feature.clone()),
            Err(error) => skipped.push(SkippedFeature {
                name: feature_name(features, index),
                kind: stored_kind(feature),
                reason: error.to_string(),
            }),
        }
    }
    *features = kept;
    skipped
}

fn stored_kind(feature: &Value) -> Option<String> {
    feature
        .get("kind")
        .and_then(Value::as_str)
        .map(str::to_owned)
}

/// The validator's name for one log entry: its label, else its kind and
/// ordinal among the entries sharing the kind, else its position.
fn feature_name(features: &[Value], index: usize) -> String {
    let feature = &features[index];
    match (
        feature.get("label").and_then(Value::as_str),
        stored_kind(feature),
    ) {
        (Some(label), _) => label.to_string(),
        (None, Some(name)) => {
            let ordinal = features[..index]
                .iter()
                .filter(|other| stored_kind(other).as_deref() == Some(name.as_str()))
                .count()
                + 1;
            format!("{} {ordinal}", name.replace('_', " "))
        }
        (None, None) => format!("feature {}", index + 1),
    }
}

fn duplicate_letters(doc: &DrawingDoc, diagnostics: &mut Vec<Diagnostic>) {
    let mut seen: Vec<&str> = Vec::new();
    for feature in &doc.features {
        let letter = match feature {
            DrawingFeature::SectionView { section_view, .. } => section_view.letter.as_deref(),
            DrawingFeature::DetailView { detail_view, .. } => detail_view.letter.as_deref(),
            _ => None,
        };
        let Some(letter) = letter else {
            continue;
        };
        if seen.contains(&letter) {
            diagnostics.push(Diagnostic::new(
                "duplicate-letter",
                format!("two views share the label {letter}"),
            ));
        } else {
            seen.push(letter);
        }
    }
}

fn point_is_finite(point: [f64; 2]) -> bool {
    point[0].is_finite() && point[1].is_finite()
}

fn bare_ref(label: &str, reference: &Ref) -> Option<Diagnostic> {
    (!reference.is_canonical()).then(|| {
        Diagnostic::new(
            "bare-ref",
            format!("{label} has a reference that does not start with @"),
        )
    })
}

fn duplicate_sides(doc: &DrawingDoc, diagnostics: &mut Vec<Diagnostic>) {
    let mut seen: Vec<(String, crate::doc::features::ProjectedSide)> = Vec::new();
    for feature in &doc.features {
        let DrawingFeature::ProjectedView { projected_view, .. } = feature else {
            continue;
        };
        let key = (
            projected_view.parent.target().to_string(),
            projected_view.from,
        );
        if seen.contains(&key) {
            diagnostics.push(Diagnostic::new(
                "duplicate-side",
                format!(
                    "{} has two projected views from the same side",
                    doc.label_for(&key.0)
                ),
            ));
        } else {
            seen.push(key);
        }
    }
}
