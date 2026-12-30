//! Drawing-wide fields and the generic feature operations.

use serde::{Deserialize, Serialize};

use doc_core::document::Applied;
use doc_core::refusal::Refusal;

use crate::doc::features::{
    DrawingFeature, HlrAlgo, LengthUnit, NoteAttach, NoteLeader, Orientation, ProjectionAngle,
    Ratio, SheetSize, SourceRef, TangentEdges, ViewOrientation,
};
use crate::doc::DrawingDoc;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum DrawingField {
    Projection,
    LengthUnit,
}

/// The fields a sheet owns. Size, orientation and scale each take a different
/// value shape, which the untagged value below carries.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum SheetField {
    Size,
    Orientation,
    Scale,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(untagged)]
#[cfg_attr(test, ts(untagged))]
pub enum SheetFieldValue {
    Size(SheetSize),
    Orientation(Orientation),
    Scale(Ratio),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum TitleBlockField {
    Title,
    Subtitle,
    Number,
    Revision,
    Material,
    Tolerances,
    SurfaceFinish,
    DrawnBy,
    CheckedBy,
    ApprovedBy,
}

pub fn title_block_field_name(field: TitleBlockField) -> &'static str {
    match field {
        TitleBlockField::Title => "title",
        TitleBlockField::Subtitle => "subtitle",
        TitleBlockField::Number => "number",
        TitleBlockField::Revision => "revision",
        TitleBlockField::Material => "material",
        TitleBlockField::Tolerances => "tolerances",
        TitleBlockField::SurfaceFinish => "surface finish",
        TitleBlockField::DrawnBy => "drawn by",
        TitleBlockField::CheckedBy => "checked by",
        TitleBlockField::ApprovedBy => "approved by",
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ViewField {
    Scale,
    Orientation,
    Source,
    HiddenLines,
    TangentEdges,
    Algo,
    Bodies,
    Instances,
}

/// A view's new source with the names of the old and the new document, which
/// the drawing does not store. A view still named after the old document takes
/// the new one's name; a name the user typed stays.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct NamedSource {
    pub source: SourceRef,
    pub old_name: String,
    pub new_name: String,
}

/// A view field's value. A `null` payload clears an optional field; the
/// reducer refuses a value that does not fit the named field.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(untagged)]
#[cfg_attr(test, ts(untagged))]
pub enum ViewFieldValue {
    Scale(Ratio),
    Toggle(bool),
    Orientation(ViewOrientation),
    Source(SourceRef),
    NamedSource(NamedSource),
    Tangent(TangentEdges),
    Algo(HlrAlgo),
    Bodies(Vec<String>),
    Instances(Vec<String>),
    Clear(Clear),
}

/// The fields a section view owns. Its scale, source, tangent and algorithm
/// are inherited from the parent, so they are not fields here.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum SectionField {
    Line,
    From,
    Letter,
    HiddenLines,
    Uncut,
    Ends,
    At,
    LineLabels,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(untagged)]
#[cfg_attr(test, ts(untagged))]
pub enum SectionFieldValue {
    Line(crate::doc::features::SectionLine),
    From {
        from: crate::doc::features::Side,
    },
    Letter {
        letter: String,
    },
    Uncut {
        uncut: Vec<String>,
    },
    Ends {
        ends: crate::doc::features::SectionEnds,
    },
    At {
        at: [f64; 2],
    },
    LineLabels {
        line_labels: crate::doc::features::SectionLineLabels,
    },
    Toggle(bool),
    Clear(Clear),
}

/// The fields a detail view owns. Its source is its parent's.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum DetailField {
    Parent,
    Center,
    Radius,
    Scale,
    Sheet,
    At,
    Letter,
    CircleLabel,
}

/// The detail field values. The string-valued fields carry their own key so an
/// untagged payload cannot confuse a parent id with a letter.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(untagged)]
#[cfg_attr(test, ts(untagged))]
pub enum DetailFieldValue {
    Parent {
        parent: String,
    },
    Sheet {
        sheet: String,
    },
    Letter {
        letter: String,
    },
    Center {
        center: [f64; 2],
    },
    Radius {
        radius: f64,
    },
    Scale {
        scale: Ratio,
    },
    At {
        at: [f64; 2],
    },
    CircleLabel {
        circle_label: crate::doc::features::CircleLabelPlace,
    },
    Clear(Clear),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum NoteField {
    Text,
    At,
    Leader,
    /// `none`, `arrow` or `dot`; `null` follows the tip again.
    LeaderStyle,
    /// The note's sheet or view, with the text and tip points in its frame.
    Attach,
}

/// A note field's value. The strings are a note's text and a leader style's
/// name; only `leader_style` takes `null`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(untagged)]
#[cfg_attr(test, ts(untagged))]
pub enum NoteFieldValue {
    Text(String),
    At([f64; 2]),
    Leader(NoteLeader),
    Attach(NotePlacement),
    Clear(Clear),
}

/// A note moved into another frame. Its points are local to the sheet or view
/// it is attached to, so the attachment never changes without them.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct NotePlacement {
    pub attach: NoteAttach,
    pub at: [f64; 2],
    pub leader: NoteLeader,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum TextField {
    Text,
    At,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
#[serde(untagged)]
#[cfg_attr(test, ts(untagged))]
pub enum TextFieldValue {
    Text(String),
    At([f64; 2]),
}

/// The unit struct an untagged payload uses to mean `null`: clear the optional
/// field back to its derived default. It carries no data, so a written `null`
/// in a mutation is the only spelling. It never appears in a document, which
/// writes no null at all.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS, schemars::JsonSchema))]
pub struct Clear;

pub fn set_drawing_field(
    doc: &mut DrawingDoc,
    field: DrawingField,
    value: &str,
) -> Result<Applied, Refusal> {
    match field {
        DrawingField::Projection => {
            doc.projection = Some(match value {
                "first_angle" => ProjectionAngle::FirstAngle,
                "third_angle" => ProjectionAngle::ThirdAngle,
                other => return Err(unknown_value("projection angle", other)),
            });
        }
        DrawingField::LengthUnit => {
            doc.length_unit = Some(match value {
                "mm" => LengthUnit::Mm,
                "inch" => LengthUnit::Inch,
                other => return Err(unknown_value("length unit", other)),
            });
        }
    }
    // The angle moves every view's derived sheet side and the unit rewrites
    // every dimension, so the whole document is the dirty set.
    Ok(Applied {
        created: Vec::new(),
        scaled: None,
        touched: doc
            .features
            .iter()
            .map(|feature| feature.id().to_string())
            .collect(),
    })
}

fn unknown_value(what: &str, value: &str) -> Refusal {
    Refusal::refused(format!("unknown {what} \"{value}\""))
}

pub fn rename_feature(doc: &mut DrawingDoc, target: &str, label: &str) -> Result<Applied, Refusal> {
    if label.trim().is_empty() {
        return Err(Refusal::refused("a label cannot be empty"));
    }
    let id = existing_id(doc, target)?;
    if let Some(feature) = doc.feature_mut(&id) {
        set_label(feature, label);
    }
    Ok(Applied {
        created: Vec::new(),
        scaled: None,
        touched: vec![id],
    })
}

fn set_label(feature: &mut DrawingFeature, label: &str) {
    match feature {
        DrawingFeature::Sheet { label: slot, .. }
        | DrawingFeature::BaseView { label: slot, .. }
        | DrawingFeature::ProjectedView { label: slot, .. }
        | DrawingFeature::SectionView { label: slot, .. }
        | DrawingFeature::DetailView { label: slot, .. }
        | DrawingFeature::LocalCut { label: slot, .. }
        | DrawingFeature::Note { label: slot, .. }
        | DrawingFeature::Text { label: slot, .. }
        | DrawingFeature::Dimension { label: slot, .. }
        | DrawingFeature::CentreMark { label: slot, .. } => *slot = Some(label.to_string()),
    }
}

pub fn set_feature_visible(
    doc: &mut DrawingDoc,
    target: &str,
    visible: bool,
) -> Result<Applied, Refusal> {
    let id = existing_id(doc, target)?;
    let feature = doc
        .feature_mut(&id)
        .ok_or_else(|| Refusal::refused("that feature is not in the drawing"))?;
    let mut touched = vec![id.clone()];
    match feature {
        DrawingFeature::Sheet { .. } => {
            return Err(Refusal::refused("a sheet cannot be hidden"));
        }
        DrawingFeature::BaseView { visible: slot, .. }
        | DrawingFeature::ProjectedView { visible: slot, .. }
        | DrawingFeature::SectionView { visible: slot, .. }
        | DrawingFeature::DetailView { visible: slot, .. }
        | DrawingFeature::LocalCut { visible: slot, .. }
        | DrawingFeature::Note { visible: slot, .. }
        | DrawingFeature::Text { visible: slot, .. }
        | DrawingFeature::Dimension { visible: slot, .. }
        | DrawingFeature::CentreMark { visible: slot, .. } => {
            // A shown feature stores no flag, so the document stays canonical
            // and showing an already shown feature is a dead step.
            *slot = if visible { None } else { Some(false) };
        }
    }
    touched.extend(doc.projected_descendants(&id));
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

pub fn move_feature(doc: &mut DrawingDoc, target: &str, index: u32) -> Result<Applied, Refusal> {
    let id = existing_id(doc, target)?;
    let slot = doc
        .feature_index(&id)
        .ok_or_else(|| Refusal::refused("that feature is not in the drawing"))?;
    let kind = doc.features[slot].kind_name();
    let slots: Vec<usize> = doc
        .features
        .iter()
        .enumerate()
        .filter(|(_, feature)| feature.kind_name() == kind)
        .map(|(position, _)| position)
        .collect();
    let index = index as usize;
    if index >= slots.len() {
        return Err(Refusal::refused(format!(
            "there is no {} at that position",
            doc.features[slot].kind_label()
        )));
    }
    let mut order: Vec<DrawingFeature> = slots
        .iter()
        .map(|position| doc.features[*position].clone())
        .collect();
    let from = slots
        .iter()
        .position(|position| *position == slot)
        .expect("the target is one of its own kind's slots");
    let moved = order.remove(from);
    order.insert(index, moved);
    let mut touched = Vec::with_capacity(order.len());
    for (position, feature) in slots.iter().zip(order) {
        doc.features[*position] = feature;
        touched.push(doc.features[*position].id().to_string());
    }
    Ok(Applied {
        created: Vec::new(),
        scaled: None,
        touched,
    })
}

pub fn delete_feature(
    doc: &mut DrawingDoc,
    target: &str,
    cascade: bool,
) -> Result<Applied, Refusal> {
    let id = existing_id(doc, target)?;
    let label = doc.label_for(&id);
    // The full removal set, notes included, is built first: a cascade check
    // that only looked at view dependents used to delete a note attached to a
    // childless sheet without a word.
    let mut removal = vec![id.clone()];
    removal.extend(dependents_of(doc, &id));
    let local_cuts = doc.local_cuts_of(&removal);
    removal.extend(local_cuts);
    let notes = doc.notes_attached_to(&removal);
    removal.extend(notes);
    let dimensions = doc.dimensions_of(&removal);
    removal.extend(dimensions);
    let centre_marks = doc.centre_marks_of(&removal);
    removal.extend(centre_marks);
    if !cascade && removal.len() > 1 {
        return Err(Refusal::refused(format!(
            "{label} has {}",
            count_phrase(doc, &id, &removal)
        )));
    }
    doc.features
        .retain(|feature| !removal.iter().any(|gone| gone == feature.id()));
    Ok(Applied {
        created: Vec::new(),
        scaled: None,
        touched: removal,
    })
}

/// The views and notes that cannot survive the target: a sheet's base views
/// and every projected descendant, a view's projected descendants. Notes are
/// counted separately by `count_phrase` and removed with the target.
fn dependents_of(doc: &DrawingDoc, id: &str) -> Vec<String> {
    let Some(feature) = doc.feature(id) else {
        return Vec::new();
    };
    let mut dependents = Vec::new();
    if feature.is_sheet() {
        let bases: Vec<String> = doc
            .features
            .iter()
            .filter_map(|other| match other {
                DrawingFeature::BaseView {
                    id: base_id,
                    base_view,
                    ..
                } if base_view.sheet.target() == id => Some(base_id.clone()),
                _ => None,
            })
            .collect();
        for base in &bases {
            dependents.push(base.clone());
            dependents.extend(doc.projected_descendants(base));
        }
    } else if feature.is_view() {
        dependents.extend(doc.projected_descendants(id));
    }
    dependents
}

/// Count the removal set by kind, excluding the target itself. The set already
/// holds the notes attached to it.
fn count_phrase(doc: &DrawingDoc, target: &str, removal: &[String]) -> String {
    let mut base_views = 0;
    let mut projected_views = 0;
    let mut section_views = 0;
    let mut detail_views = 0;
    let mut local_cuts = 0;
    let mut notes = 0;
    let mut texts = 0;
    let mut dimensions = 0;
    let mut centre_marks = 0;
    for id in removal {
        if id == target {
            continue;
        }
        match doc.feature(id) {
            Some(DrawingFeature::BaseView { .. }) => base_views += 1,
            Some(DrawingFeature::ProjectedView { .. }) => projected_views += 1,
            Some(DrawingFeature::SectionView { .. }) => section_views += 1,
            Some(DrawingFeature::DetailView { .. }) => detail_views += 1,
            Some(DrawingFeature::LocalCut { .. }) => local_cuts += 1,
            Some(DrawingFeature::Note { .. }) => notes += 1,
            Some(DrawingFeature::Text { .. }) => texts += 1,
            Some(DrawingFeature::Dimension { .. }) => dimensions += 1,
            Some(DrawingFeature::CentreMark { .. }) => centre_marks += 1,
            _ => {}
        }
    }

    let mut parts = Vec::new();
    if base_views > 0 {
        parts.push(plural("base view", "base views", base_views));
    }
    if projected_views > 0 {
        parts.push(plural("projected view", "projected views", projected_views));
    }
    if section_views > 0 {
        parts.push(plural("section view", "section views", section_views));
    }
    if detail_views > 0 {
        parts.push(plural("detail view", "detail views", detail_views));
    }
    if local_cuts > 0 {
        parts.push(plural("local cut", "local cuts", local_cuts));
    }
    if notes > 0 {
        parts.push(plural("note", "notes", notes));
    }
    if texts > 0 {
        parts.push(plural("text", "texts", texts));
    }
    if dimensions > 0 {
        parts.push(plural("dimension", "dimensions", dimensions));
    }
    if centre_marks > 0 {
        parts.push(plural("centre mark", "centre marks", centre_marks));
    }
    join_phrase(parts)
}

fn plural(singular: &str, plural: &str, count: usize) -> String {
    if count == 1 {
        format!("1 {singular}")
    } else {
        format!("{count} {plural}")
    }
}

fn join_phrase(parts: Vec<String>) -> String {
    match parts.as_slice() {
        [] => String::new(),
        [only] => only.clone(),
        [first, second] => format!("{first} and {second}"),
        _ => {
            let (last, rest) = parts.split_last().expect("a non-empty list");
            format!("{} and {last}", rest.join(", "))
        }
    }
}

fn existing_id(doc: &DrawingDoc, target: &str) -> Result<String, Refusal> {
    doc.feature(target)
        .map(|feature| feature.id().to_string())
        .ok_or_else(|| Refusal::refused("that feature is not in the drawing"))
}
