//! Structural validation of a drawing document.
//!
//! Load refuses a document with any finding here, naming each problem. A
//! reducer is held to the same rules: a document the engine accepts must
//! validate, so an add or set that would leave a dangling reference or an
//! unusable ratio is refused before it is applied.
//!
//! Every message names a feature by label or by kind and ordinal, never by id.

use doc_core::document::{Diagnostic, Document};

use crate::context::DrawingContext;
use crate::doc::features::{
    AnchorRole, DimKind, DrawingFeature, SheetSize, SourceKind, ViewOrientation,
};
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
                    Some(target) if !target.is_view() => diagnostics.push(Diagnostic::new(
                        "wrong-kind-ref",
                        format!("{label} references a feature that is not a view"),
                    )),
                    Some(_) => {}
                }
                if !projected_view.offset.is_finite() || projected_view.offset <= 0.0 {
                    diagnostics.push(Diagnostic::new(
                        "bad-offset",
                        format!("{label} has an offset that is not greater than zero"),
                    ));
                }
                match chain_problem(doc, feature.id()) {
                    ChainProblem::Cycle => diagnostics.push(Diagnostic::new(
                        "projected-cycle",
                        format!("{label} sits in a projected-view chain that loops"),
                    )),
                    ChainProblem::Root => diagnostics.push(Diagnostic::new(
                        "projected-root",
                        format!("{label} is projected from something that is not a base view"),
                    )),
                    ChainProblem::Missing | ChainProblem::Base => {}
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
                if section_view.letter.as_deref() == Some("") {
                    diagnostics.push(Diagnostic::new(
                        "empty-letter",
                        format!("{label} has an empty letter"),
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
                if detail_view.letter.as_deref() == Some("") {
                    diagnostics.push(Diagnostic::new(
                        "empty-letter",
                        format!("{label} has an empty letter"),
                    ));
                }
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
            DrawingFeature::Note { note, .. } => {
                if let Some(finding) = bare_ref(&label, note.attach.target()) {
                    diagnostics.push(finding);
                }
                let target = doc.feature(note.attach.target().target());
                let wrong_kind = match (&note.attach, target) {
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
                if note.text.is_empty() {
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
                if note
                    .height
                    .is_some_and(|height| !height.is_finite() || height <= 0.0)
                {
                    diagnostics.push(Diagnostic::new(
                        "bad-note-height",
                        format!("{label} has a text height that is not greater than zero"),
                    ));
                }
                if let Some(leader) = &note.leader {
                    if note.attach.is_sheet() {
                        diagnostics.push(Diagnostic::new(
                            "leader-on-sheet",
                            format!("{label} has a leader but is attached to a sheet"),
                        ));
                    }
                    if !point_is_finite(leader.at) {
                        diagnostics.push(Diagnostic::new(
                            "not-finite",
                            format!("{label} has a leader position that is not finite"),
                        ));
                    }
                    if leader.anchor.r#ref.is_empty() {
                        diagnostics.push(Diagnostic::new(
                            "empty-anchor",
                            format!("{label} has a leader anchor with no reference"),
                        ));
                    }
                    let assembly_view = matches!(
                        doc.root_base_view(note.attach.target().target()),
                        Some(DrawingFeature::BaseView { base_view, .. })
                            if base_view.source.kind == SourceKind::Assembly
                    );
                    match &leader.anchor.instance {
                        None if assembly_view => diagnostics.push(Diagnostic::new(
                            "missing-instance",
                            format!(
                                "{label} has a leader anchor without an instance in an assembly view"
                            ),
                        )),
                        Some(instance) if instance.is_empty() => {
                            diagnostics.push(Diagnostic::new(
                                "empty-instance",
                                format!("{label} has a leader anchor with an empty instance"),
                            ))
                        }
                        _ => {}
                    }
                }
            }
        }
    }

    duplicate_sides(doc, &mut diagnostics);
    duplicate_letters(doc, &mut diagnostics);
    diagnostics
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
                format!("two views share the letter {letter}"),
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

enum ChainProblem {
    Base,
    Cycle,
    Root,
    Missing,
}

fn chain_problem(doc: &DrawingDoc, id: &str) -> ChainProblem {
    let mut current = id.to_string();
    let mut visited: Vec<String> = Vec::new();
    loop {
        if visited.iter().any(|seen| seen == &current) {
            return ChainProblem::Cycle;
        }
        visited.push(current.clone());
        let Some(feature) = doc.feature(&current) else {
            return ChainProblem::Missing;
        };
        match feature {
            DrawingFeature::BaseView { .. } => return ChainProblem::Base,
            _ => match feature.view_parent() {
                Some(parent) => current = parent.target().to_string(),
                None => return ChainProblem::Root,
            },
        }
    }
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
