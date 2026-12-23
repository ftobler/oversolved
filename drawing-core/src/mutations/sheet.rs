//! Sheet mutations: adding a page, its paper, its title block.

use doc_core::document::Applied;
use doc_core::ids::IdSource;
use doc_core::refusal::Refusal;

use crate::doc::features::{DrawingFeature, Orientation, Ratio, SheetDef, SheetSize};
use crate::doc::DrawingDoc;
use crate::mutations::family::{SheetField, SheetFieldValue, TitleBlockField};
use crate::mutations::{pick_id, ratio_must_be_valid};

pub(crate) fn add_sheet(
    doc: &mut DrawingDoc,
    ids: &mut IdSource,
    given_id: Option<&str>,
    size: SheetSize,
    orientation: Orientation,
    scale: Ratio,
) -> Result<Applied, Refusal> {
    ratio_must_be_valid(scale)?;
    if let SheetSize::Custom { width, height } = size {
        if !DrawingDoc::custom_size_is_usable(width, height) {
            return Err(Refusal::refused(
                "the paper size must be a positive millimetre pair",
            ));
        }
    }
    let id = pick_id(doc, ids, given_id)?;
    doc.features.push(DrawingFeature::Sheet {
        id: id.clone(),
        label: None,
        sheet: SheetDef {
            size,
            orientation,
            scale,
            title_block: Default::default(),
        },
    });
    Ok(Applied {
        created: vec![id.clone()],
        scaled: None,
        touched: vec![id],
    })
}

pub(crate) fn set_sheet_field(
    doc: &mut DrawingDoc,
    target: &str,
    field: SheetField,
    value: &SheetFieldValue,
) -> Result<Applied, Refusal> {
    let id = sheet_id(doc, target)?;
    let (sheet, id) = sheet_mut(doc, &id)?;
    match (field, value) {
        (SheetField::Size, SheetFieldValue::Size(size)) => {
            if let SheetSize::Custom { width, height } = size {
                if !DrawingDoc::custom_size_is_usable(*width, *height) {
                    return Err(Refusal::refused(
                        "the paper size must be a positive millimetre pair",
                    ));
                }
            }
            sheet.size = size.clone();
        }
        (SheetField::Orientation, SheetFieldValue::Orientation(orientation)) => {
            sheet.orientation = *orientation;
        }
        (SheetField::Scale, SheetFieldValue::Scale(scale)) => {
            ratio_must_be_valid(*scale)?;
            sheet.scale = *scale;
        }
        _ => return Err(value_does_not_fit()),
    }
    Ok(Applied {
        created: Vec::new(),
        scaled: None,
        touched: vec![id],
    })
}

pub(crate) fn set_title_block_field(
    doc: &mut DrawingDoc,
    target: &str,
    field: TitleBlockField,
    value: Option<&str>,
) -> Result<Applied, Refusal> {
    let id = sheet_id(doc, target)?;
    let (sheet, id) = sheet_mut(doc, &id)?;
    let block = &mut sheet.title_block;
    let slot = match field {
        TitleBlockField::Title => &mut block.title,
        TitleBlockField::Subtitle => &mut block.subtitle,
        TitleBlockField::Number => &mut block.number,
        TitleBlockField::Revision => &mut block.revision,
        TitleBlockField::Material => &mut block.material,
        TitleBlockField::Tolerances => &mut block.tolerances,
        TitleBlockField::SurfaceFinish => &mut block.surface_finish,
        TitleBlockField::DrawnBy => &mut block.drawn_by,
        TitleBlockField::CheckedBy => &mut block.checked_by,
        TitleBlockField::ApprovedBy => &mut block.approved_by,
    };
    *slot = value.unwrap_or_default().to_string();
    Ok(Applied {
        created: Vec::new(),
        scaled: None,
        touched: vec![id],
    })
}

fn sheet_id(doc: &DrawingDoc, target: &str) -> Result<String, Refusal> {
    match doc.feature(target) {
        Some(feature) if feature.is_sheet() => Ok(feature.id().to_string()),
        _ => Err(Refusal::refused("that target is not a sheet")),
    }
}

/// The mutable sheet and its id. The id is returned so the reply can name what
/// changed without borrowing the document again.
fn sheet_mut<'a>(doc: &'a mut DrawingDoc, id: &str) -> Result<(&'a mut SheetDef, String), Refusal> {
    let feature = doc
        .feature_mut(id)
        .ok_or_else(|| Refusal::refused("that target is not a sheet"))?;
    match feature {
        DrawingFeature::Sheet { sheet, .. } => Ok((sheet, id.to_string())),
        _ => Err(Refusal::refused("that target is not a sheet")),
    }
}

fn value_does_not_fit() -> Refusal {
    Refusal::refused("that value is not valid for that field")
}
