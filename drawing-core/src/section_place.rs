//! Where a section stands on its sheet: in line with its parent, or at a free
//! place it was pulled to.

use std::collections::HashMap;

use serde::Serialize;

use crate::doc::features::DrawingFeature;
use crate::doc::DrawingDoc;
use crate::last_good::LastGood;
use crate::layout::projection_bbox;
use crate::mutations::{DrawingMutation, SectionField, SectionFieldValue, MIN_PROJECTED_OFFSET};
use crate::projection::Projection;
use crate::render::{place_views, projection_requests_recalling, shown_keys, ProjectionStore};
use crate::resolutions::ResolutionStore;

/// How near the line of its parent a section snaps back into it, sheet
/// millimetres.
const IN_LINE_MM: f64 = 3.0;

/// Where a section is, in the terms the document places it by: the centre of
/// its picture as it is without ends. What it shows can lie elsewhere.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct SectionPlace {
    pub at: [f64; 2],
    /// The axis it shares with its parent, 0 for x and 1 for y.
    pub shared_axis: usize,
    /// Its place on that axis when it is in line.
    pub in_line: f64,
}

/// `None` for anything but a section that is on the sheet.
pub fn section_place(
    doc: &DrawingDoc,
    id: &str,
    store: &ProjectionStore,
    resolutions: &ResolutionStore,
    last_good: &LastGood,
) -> Option<SectionPlace> {
    let DrawingFeature::SectionView { section_view, .. } = doc.feature(id)? else {
        return None;
    };
    let keys = shown_keys(projection_requests_recalling(
        doc,
        store,
        resolutions,
        last_good,
    ));
    let shown: HashMap<String, &Projection> = keys
        .iter()
        .filter_map(|(view, key)| Some((view.clone(), &store.for_view(view, key)?.projection)))
        .collect();
    let middle = store
        .whole_section(id)
        .or(shown.get(id).copied())
        .map(|whole| projection_bbox(whole).centre());
    let centre = |doc: &DrawingDoc| {
        let placement = place_views(doc, &shown, store)
            .into_iter()
            .find(|placement| placement.id == id)?;
        Some(middle.map_or(placement.at, |middle| placement.model_to_sheet(middle)))
    };
    let mut aligned = doc.clone();
    if let Some(DrawingFeature::SectionView { section_view, .. }) = aligned.feature_mut(id) {
        section_view.at = None;
    }
    let shared_axis = 1 - section_view.line.orientation().position_axis();
    Some(SectionPlace {
        at: centre(doc)?,
        shared_axis,
        in_line: centre(&aligned)?[shared_axis],
    })
}

impl SectionPlace {
    /// Whether a section dropped at `to` goes back into line: near enough to
    /// it, and on the side of the parent its arrows look away from.
    fn takes_line(&self, doc: &DrawingDoc, id: &str, to: [f64; 2]) -> bool {
        let Some(DrawingFeature::SectionView { section_view, .. }) = doc.feature(id) else {
            return false;
        };
        let Some(parent) = doc.view_position(section_view.parent.target()) else {
            return false;
        };
        let direction = doc.side_sheet_direction(section_view.from);
        let offset: f64 = [0, 1]
            .iter()
            .map(|&axis| (to[axis] - parent[axis]) * direction[axis])
            .sum();
        (to[self.shared_axis] - self.in_line).abs() <= IN_LINE_MM && offset >= MIN_PROJECTED_OFFSET
    }

    /// The sheet point a section dragged to `to` stands at.
    pub fn snapped(&self, doc: &DrawingDoc, id: &str, to: [f64; 2]) -> [f64; 2] {
        let mut at = to;
        if self.takes_line(doc, id, to) {
            at[self.shared_axis] = self.in_line;
        }
        at
    }

    /// The edit that drops a section at `to`.
    pub fn moved(&self, doc: &DrawingDoc, id: &str, to: [f64; 2]) -> DrawingMutation {
        let target = id.to_string();
        if self.takes_line(doc, id, to) {
            return DrawingMutation::MoveView { target, to };
        }
        DrawingMutation::SetSectionField {
            target,
            field: SectionField::At,
            value: SectionFieldValue::At { at: to },
        }
    }
}
