//! The drawing mutation vocabulary, one module per family.
//!
//! Every change to a drawing is one of these values through the session. A
//! reducer is pure over `(doc, payload, context)` plus the id source and either
//! produces the whole change or refuses before touching the document, so a
//! refused step leaves the document and its hash exactly as they were.

mod centre_marks;
mod dimensions;
mod duplicate;
mod family;
mod local_cuts;
mod notes;
mod sheet;
mod views;

use serde::{Deserialize, Serialize};

use doc_core::document::{Applied, Mutation};
use doc_core::ids::IdSource;
use doc_core::refusal::Refusal;

use crate::doc::features::{LeaderStyle, NoteAttach, NoteDef};
use crate::doc::DrawingDoc;

pub(crate) use dimensions::{unit_along, unit_rays};
pub use dimensions::{AlongInput, AlongName, AnchorSlot, DimensionField, DimensionFieldValue};
pub use family::{
    Clear, DetailField, DetailFieldValue, DrawingField, NamedSource, NoteField, NoteFieldValue,
    NotePlacement, SectionField, SectionFieldValue, SheetField, SheetFieldValue, TextField,
    TextFieldValue, TitleBlockField, ViewField, ViewFieldValue,
};
pub use local_cuts::{LocalCutField, LocalCutFieldValue};
pub(crate) use views::MIN_PROJECTED_OFFSET;

use crate::doc::features::{Anchor, DimKind, Orientation, Ratio, SheetSize};

/// One replayable drawing change, tagged by `type`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum DrawingMutation {
    /// Set the projection angle or length unit.
    SetDrawingField { field: DrawingField, value: String },
    /// Add a sheet with its size, orientation and scale.
    AddSheet {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        id: Option<String>,
        size: SheetSize,
        orientation: Orientation,
        scale: Ratio,
    },
    /// Set one field of a sheet: its size, orientation or scale.
    SetSheetField {
        target: String,
        field: SheetField,
        value: SheetFieldValue,
    },
    /// Set one title block field, or clear it with null.
    SetTitleBlockField {
        target: String,
        field: TitleBlockField,
        value: Option<String>,
    },
    /// Add a base view of a part or assembly to a sheet.
    AddBaseView {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        id: Option<String>,
        sheet: String,
        source: crate::doc::features::SourceRef,
        /// What to name the view after, usually its source document: the
        /// lowest free number is added, so `Gearbox` becomes `Gearbox 1`.
        /// Absent leaves the view its default name.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        label: Option<String>,
        orientation: crate::doc::features::ViewOrientation,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        scale: Option<Ratio>,
        at: [f64; 2],
        /// Assembly instance handle paths to narrow this view to.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        instances: Option<Vec<String>>,
    },
    /// Add a projected view beside, above or below its parent, which must be a
    /// base view: a projected view is never projected from another view. An axis
    /// side (left, right, above, below) takes `offset`, its distance from the
    /// parent; a diagonal side (an isometric view) takes `shift` instead, its
    /// free centre position [x, y] from the parent's centre in sheet millimetres.
    AddProjectedView {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        id: Option<String>,
        parent: String,
        from: crate::doc::features::ProjectedSide,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        offset: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        shift: Option<[f64; 2]>,
    },
    /// Add a section view cut through its parent and placed on a sheet side.
    AddSectionView {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        id: Option<String>,
        parent: String,
        line: crate::doc::features::SectionLine,
        from: crate::doc::features::Side,
        offset: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        letter: Option<String>,
    },
    /// Set one section field: its line, viewer side, letter, hidden lines, the
    /// parts it leaves whole, the `ends` it stops at along its line, a free
    /// place `at` on its sheet or the `line_labels` at its cut line's ends.
    /// `null` clears the last six. `letter` is what the edit card calls Label.
    SetSectionField {
        target: String,
        field: SectionField,
        value: SectionFieldValue,
    },
    /// Add a detail view: a circle on its parent, enlarged and placed freely.
    /// `center` and `radius` are in the source's model units, `center` from the
    /// parent view's projected model origin.
    AddDetailView {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        id: Option<String>,
        parent: String,
        center: [f64; 2],
        radius: f64,
        scale: Ratio,
        sheet: String,
        at: [f64; 2],
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        letter: Option<String>,
    },
    /// Set one detail field: its parent, circle (model units, see
    /// `add_detail_view`), scale, sheet, position, `letter` or `circle_label`.
    /// `letter` is what the edit card calls Label. `circle_label` is where that
    /// label stands beside the circle on the parent: `angle` in degrees
    /// counter-clockwise from the sheet's right, `gap` in sheet millimetres from
    /// the circle's line to the text's centre, negative inside. `null` clears the
    /// last two.
    SetDetailField {
        target: String,
        field: DetailField,
        value: DetailFieldValue,
    },
    /// Cut an area of a base or projected view open down to a depth, while the
    /// rest of the view stays the normal projection. Its border is picked in the
    /// app by clicking it; a cut with no visible break line shows its border
    /// dashed and dim on screen only.
    AddLocalCut {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        id: Option<String>,
        view: String,
        boundary: Vec<[f64; 2]>,
        depth: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        uncut: Option<Vec<String>>,
    },
    /// Set one field of a local cut: its border, depth or the parts it leaves
    /// whole.
    SetLocalCutField {
        target: String,
        field: LocalCutField,
        value: LocalCutFieldValue,
    },
    /// Move a view. A section view and an axis projected view keep to their
    /// derived sheet side; every other view, a diagonal one included, moves
    /// freely. A section at a free place comes back in line with its parent; to
    /// place one freely set its `at` with `set_section_field`.
    MoveView { target: String, to: [f64; 2] },
    /// Set one view field: scale, orientation, hidden lines, tangent edges,
    /// hidden-line algorithm or the body list.
    SetViewField {
        target: String,
        field: ViewField,
        value: ViewFieldValue,
    },
    /// Add a note attached to a sheet or a view. Its leader points at an
    /// element of the view (`anchor`) or, without one, at the free point `at`;
    /// a sheet note's leader is always free. Without a `leader_style` the tip
    /// is an arrow on an element and a dot at a free point. For a text without
    /// a leader use `add_text`.
    AddNote {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        id: Option<String>,
        #[serde(deserialize_with = "normalized_attach")]
        attach: crate::doc::features::NoteAttach,
        at: [f64; 2],
        /// Typed words, or absent to follow the mark the leader anchors to.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        text: Option<String>,
        leader: crate::doc::features::NoteLeader,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        leader_style: Option<LeaderStyle>,
    },
    /// Set one note field: its text, position, leader or leader style (`null`
    /// returns to the default), or `attach` to move it to another sheet or view
    /// with its position and leader in that frame.
    SetNoteField {
        target: String,
        field: NoteField,
        value: NoteFieldValue,
    },
    /// Add a plain text without a leader, attached to a sheet or a view.
    AddText {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        id: Option<String>,
        #[serde(deserialize_with = "normalized_attach")]
        attach: crate::doc::features::NoteAttach,
        at: [f64; 2],
        text: String,
    },
    /// Set one field of a plain text: its text or position.
    SetTextField {
        target: String,
        field: TextField,
        value: TextFieldValue,
    },
    /// Rename a feature with a non-empty label.
    RenameFeature { target: String, label: String },
    /// Show or hide a view, a note or a text.
    SetFeatureVisible { target: String, visible: bool },
    /// Move a feature within the ordered list of its own kind.
    MoveFeature { target: String, index: u32 },
    /// Add a dimension to a view from one or two anchors.
    AddDimension {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        id: Option<String>,
        view: String,
        kind: DimKind,
        /// A linear dimension's model direction; required for `linear`,
        /// optional on a one-anchor `diameter` (a linear diameter across the
        /// circle), refused for every other kind.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        along: Option<AlongInput>,
        a: Anchor,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        b: Option<Anchor>,
        text_at: [f64; 2],
    },
    /// Add an authored centre mark to a view on one circle or axial face.
    AddCentreMark {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        id: Option<String>,
        view: String,
        anchor: Anchor,
    },
    /// Move a dimension's text to a view-local sheet point.
    MoveDimensionText { target: String, to: [f64; 2] },
    /// Move the title of a base, section or detail view, its name or label with
    /// the scale, so that the text is centred on a sheet point. The title then
    /// keeps its place relative to the view.
    MoveViewLabel { target: String, to: [f64; 2] },
    /// Set one dimension field: its text, precision, tolerance, kind, space,
    /// linear direction or an angle's rays. A new angle has no rays, so its
    /// value follows its text from wedge to wedge until they are set.
    SetDimensionField {
        target: String,
        field: DimensionField,
        value: DimensionFieldValue,
    },
    /// Replace one anchor of a dimension, the leader anchor of a note or the
    /// anchor of a centre mark, the repair path for a lost reference.
    ReattachAnchor {
        target: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        which: Option<AnchorSlot>,
        anchor: Anchor,
    },
    /// Copy a base view, a note or a text, shifted by `offset` sheet millimetres and
    /// kept inside the sheet frame; a view's children and annotations are not
    /// copied.
    DuplicateFeature {
        target: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(test, ts(optional))]
        id: Option<String>,
        offset: [f64; 2],
    },
    /// Delete a feature, optionally with the views, notes and texts that depend on it.
    DeleteFeature { target: String, cascade: bool },
}

impl Mutation<DrawingDoc> for DrawingMutation {
    fn label(&self) -> String {
        match self {
            Self::SetDrawingField { field, .. } => match field {
                DrawingField::Projection => "set projection angle".to_string(),
                DrawingField::LengthUnit => "set length unit".to_string(),
            },
            Self::AddSheet { .. } => "add sheet".to_string(),
            Self::SetSheetField { field, .. } => match field {
                SheetField::Size => "set sheet size".to_string(),
                SheetField::Orientation => "set sheet orientation".to_string(),
                SheetField::Scale => "set sheet scale".to_string(),
            },
            Self::SetTitleBlockField { field, .. } => {
                format!("set title block {}", family::title_block_field_name(*field))
            }
            Self::AddBaseView { .. } => "add base view".to_string(),
            Self::AddProjectedView { .. } => "add projected view".to_string(),
            Self::AddSectionView { .. } => "add section view".to_string(),
            Self::SetSectionField { field, .. } => match field {
                SectionField::Line => "set section line".to_string(),
                SectionField::From => "set section side".to_string(),
                SectionField::Letter => "set section label".to_string(),
                SectionField::HiddenLines => "set hidden lines".to_string(),
                SectionField::Uncut => "set uncut parts".to_string(),
                SectionField::Ends => "set section ends".to_string(),
                SectionField::At => "move view".to_string(),
                SectionField::LineLabels => "move section label".to_string(),
            },
            Self::AddDetailView { .. } => "add detail view".to_string(),
            Self::SetDetailField { field, .. } => match field {
                DetailField::Parent => "set detail parent".to_string(),
                DetailField::Center => "move detail circle".to_string(),
                DetailField::Radius => "set detail radius".to_string(),
                DetailField::Scale => "set detail scale".to_string(),
                DetailField::Sheet => "set detail sheet".to_string(),
                DetailField::At => "move detail".to_string(),
                DetailField::Letter => "set detail label".to_string(),
                DetailField::CircleLabel => "move detail label".to_string(),
            },
            Self::AddLocalCut { .. } => "add local cut".to_string(),
            Self::SetLocalCutField { field, .. } => match field {
                LocalCutField::Boundary => "change local cut border".to_string(),
                LocalCutField::Depth => "set local cut depth".to_string(),
                LocalCutField::Uncut => "set uncut parts".to_string(),
            },
            Self::MoveView { .. } => "move view".to_string(),
            Self::SetViewField { field, .. } => match field {
                ViewField::Scale => "set view scale".to_string(),
                ViewField::Orientation => "set view orientation".to_string(),
                ViewField::Source => "set view source".to_string(),
                ViewField::HiddenLines => "set hidden lines".to_string(),
                ViewField::TangentEdges => "set tangent edges".to_string(),
                ViewField::Algo => "set hidden-line algorithm".to_string(),
                ViewField::Bodies => "set shown bodies".to_string(),
                ViewField::Instances => "set shown instances".to_string(),
            },
            Self::AddNote { .. } => "add note".to_string(),
            Self::SetNoteField { field, .. } => match field {
                NoteField::Text => "set note text".to_string(),
                NoteField::At => "move note".to_string(),
                NoteField::Leader => "set note leader".to_string(),
                NoteField::LeaderStyle => "set note leader style".to_string(),
                NoteField::Attach => "attach note".to_string(),
            },
            Self::AddText { .. } => "add text".to_string(),
            Self::SetTextField { field, .. } => match field {
                TextField::Text => "set text".to_string(),
                TextField::At => "move text".to_string(),
            },
            Self::AddDimension { .. } => "add dimension".to_string(),
            Self::AddCentreMark { .. } => "add centre mark".to_string(),
            Self::MoveDimensionText { .. } => "move dimension text".to_string(),
            Self::MoveViewLabel { .. } => "move view label".to_string(),
            Self::SetDimensionField { field, .. } => match field {
                DimensionField::Text => "set dimension text".to_string(),
                DimensionField::Precision => "set dimension precision".to_string(),
                DimensionField::Tolerance => "set dimension tolerance".to_string(),
                DimensionField::Kind => "set dimension kind".to_string(),
                DimensionField::Space => "set dimension space".to_string(),
                DimensionField::Along => "set dimension direction".to_string(),
                DimensionField::Rays => "set dimension wedge".to_string(),
            },
            Self::ReattachAnchor { .. } => "re-pick anchor".to_string(),
            Self::RenameFeature { .. } => "rename feature".to_string(),
            Self::SetFeatureVisible { visible, .. } => {
                if *visible {
                    "show feature".to_string()
                } else {
                    "hide feature".to_string()
                }
            }
            Self::MoveFeature { .. } => "move feature".to_string(),
            Self::DuplicateFeature { .. } => "duplicate feature".to_string(),
            Self::DeleteFeature { .. } => "delete feature".to_string(),
        }
    }

    fn idempotent(&self) -> bool {
        // Exhaustive on purpose: a new mutation kind must state its
        // classification rather than inherit one. An equal result of an
        // idempotent step records no history entry.
        match self {
            Self::SetDrawingField { .. }
            | Self::SetSheetField { .. }
            | Self::SetTitleBlockField { .. }
            | Self::MoveView { .. }
            | Self::SetViewField { .. }
            | Self::SetSectionField { .. }
            | Self::SetDetailField { .. }
            | Self::SetLocalCutField { .. }
            | Self::SetNoteField { .. }
            | Self::SetTextField { .. }
            | Self::MoveDimensionText { .. }
            | Self::MoveViewLabel { .. }
            | Self::SetDimensionField { .. }
            | Self::ReattachAnchor { .. }
            | Self::RenameFeature { .. }
            | Self::SetFeatureVisible { .. }
            | Self::MoveFeature { .. } => true,
            Self::AddSheet { .. }
            | Self::AddBaseView { .. }
            | Self::AddProjectedView { .. }
            | Self::AddSectionView { .. }
            | Self::AddDetailView { .. }
            | Self::AddLocalCut { .. }
            | Self::AddNote { .. }
            | Self::AddText { .. }
            | Self::AddDimension { .. }
            | Self::AddCentreMark { .. }
            | Self::DuplicateFeature { .. }
            | Self::DeleteFeature { .. } => false,
        }
    }

    fn apply(
        &self,
        doc: &mut DrawingDoc,
        ctx: &crate::context::DrawingContext,
        ids: &mut IdSource,
    ) -> Result<Applied, Refusal> {
        match self {
            Self::SetDrawingField { field, value } => family::set_drawing_field(doc, *field, value),
            Self::AddSheet {
                id,
                size,
                orientation,
                scale,
            } => sheet::add_sheet(doc, ids, id.as_deref(), size.clone(), *orientation, *scale),
            Self::SetSheetField {
                target,
                field,
                value,
            } => sheet::set_sheet_field(doc, target, *field, value),
            Self::SetTitleBlockField {
                target,
                field,
                value,
            } => sheet::set_title_block_field(doc, target, *field, value.as_deref()),
            Self::AddBaseView {
                id,
                sheet,
                source,
                label,
                orientation,
                scale,
                at,
                instances,
            } => views::add_base_view(
                doc,
                ids,
                id.as_deref(),
                sheet,
                source.clone(),
                label.as_deref(),
                orientation.clone(),
                *scale,
                *at,
                instances.clone(),
            ),
            Self::AddProjectedView {
                id,
                parent,
                from,
                offset,
                shift,
            } => views::add_projected_view(doc, ids, id.as_deref(), parent, *from, *offset, *shift),
            Self::AddSectionView {
                id,
                parent,
                line,
                from,
                offset,
                letter,
            } => views::add_section_view(
                doc,
                ids,
                id.as_deref(),
                parent,
                line.clone(),
                *from,
                *offset,
                letter.as_deref(),
            ),
            Self::SetSectionField {
                target,
                field,
                value,
            } => views::set_section_field(doc, target, *field, value),
            Self::AddDetailView {
                id,
                parent,
                center,
                radius,
                scale,
                sheet,
                at,
                letter,
            } => views::add_detail_view(
                doc,
                ids,
                id.as_deref(),
                parent,
                *center,
                *radius,
                *scale,
                sheet,
                *at,
                letter.as_deref(),
            ),
            Self::SetDetailField {
                target,
                field,
                value,
            } => views::set_detail_field(doc, target, *field, value),
            Self::AddLocalCut {
                id,
                view,
                boundary,
                depth,
                uncut,
            } => local_cuts::add_local_cut(
                doc,
                ids,
                id.as_deref(),
                view,
                boundary,
                *depth,
                uncut.as_deref(),
            ),
            Self::SetLocalCutField {
                target,
                field,
                value,
            } => local_cuts::set_local_cut_field(doc, target, *field, value),
            Self::MoveView { target, to } => views::move_view(doc, target, *to),
            Self::SetViewField {
                target,
                field,
                value,
            } => views::set_view_field(doc, target, *field, value),
            Self::AddNote {
                id,
                attach,
                at,
                text,
                leader,
                leader_style,
            } => notes::add_note(
                doc,
                ids,
                id.as_deref(),
                NoteDef {
                    attach: attach.clone(),
                    at: *at,
                    text: text.clone(),
                    leader: leader.clone(),
                    leader_style: *leader_style,
                },
            ),
            Self::SetNoteField {
                target,
                field,
                value,
            } => notes::set_note_field(doc, target, *field, value),
            Self::AddText {
                id,
                attach,
                at,
                text,
            } => notes::add_text(doc, ids, id.as_deref(), attach.clone(), *at, text),
            Self::SetTextField {
                target,
                field,
                value,
            } => notes::set_text_field(doc, target, *field, value),
            Self::AddDimension {
                id,
                view,
                kind,
                along,
                a,
                b,
                text_at,
            } => dimensions::add_dimension(
                doc,
                ids,
                id.as_deref(),
                view,
                *kind,
                *along,
                a.clone(),
                b.clone(),
                *text_at,
            ),
            Self::AddCentreMark { id, view, anchor } => {
                centre_marks::add_centre_mark(doc, ids, id.as_deref(), view, anchor.clone())
            }
            Self::MoveDimensionText { target, to } => {
                dimensions::move_dimension_text(doc, target, *to)
            }
            Self::MoveViewLabel { target, to } => views::move_view_label(doc, target, *to),
            Self::SetDimensionField {
                target,
                field,
                value,
            } => dimensions::set_dimension_field(doc, target, *field, value),
            Self::ReattachAnchor {
                target,
                which,
                anchor,
            } => dimensions::reattach_anchor(doc, target, *which, anchor.clone()),
            Self::RenameFeature { target, label } => family::rename_feature(doc, target, label),
            Self::SetFeatureVisible { target, visible } => {
                family::set_feature_visible(doc, target, *visible)
            }
            Self::MoveFeature { target, index } => family::move_feature(doc, target, *index),
            Self::DuplicateFeature { target, id, offset } => {
                duplicate::duplicate_feature(doc, ctx, ids, target, id.as_deref(), *offset)
            }
            Self::DeleteFeature { target, cascade } => {
                family::delete_feature(doc, target, *cascade)
            }
        }
    }
}

/// Use an explicit id verbatim or mint a fresh one. An explicit id is how a
/// script or a replay names what it creates, so it is refused when taken.
pub(crate) fn pick_id(
    doc: &DrawingDoc,
    ids: &mut IdSource,
    given: Option<&str>,
) -> Result<String, Refusal> {
    if let Some(id) = given {
        if id.is_empty() {
            return Err(Refusal::refused("a feature needs an id"));
        }
        if id.starts_with('@') {
            // `@` is the reference spelling. An id carrying it cannot be
            // addressed by the document's own lookup (`@s1` and `s1` would be
            // two stored ids for one target) and would duplicate a feature.
            return Err(Refusal::refused("a feature id cannot start with @"));
        }
        if doc.has_id(id) {
            return Err(Refusal::refused("a feature with that id already exists"));
        }
        return Ok(id.to_string());
    }
    loop {
        let id = ids.mint(12);
        if !doc.has_id(&id) {
            return Ok(id);
        }
    }
}

/// Payload boundary for a note attachment: accept a bare `s1` and hand the
/// reducer the canonical `@s1`. The document type itself keeps what it was
/// given, so the validator can name a stored bare reference.
fn normalized_attach<'de, D>(deserializer: D) -> Result<NoteAttach, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let attach = NoteAttach::deserialize(deserializer)?;
    Ok(attach.normalized())
}

pub(crate) fn ratio_must_be_valid(scale: Ratio) -> Result<(), Refusal> {
    if scale.is_valid() {
        Ok(())
    } else {
        Err(Refusal::refused(
            "the scale must be a ratio of whole numbers at least one",
        ))
    }
}

pub(crate) fn finite_point(point: [f64; 2], what: &str) -> Result<(), Refusal> {
    if point[0].is_finite() && point[1].is_finite() {
        Ok(())
    } else {
        Err(Refusal::refused(format!(
            "the {what} must be a finite point"
        )))
    }
}
