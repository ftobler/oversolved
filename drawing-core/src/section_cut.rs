//! Where a section cuts its parent right now. The projection request, the drawn
//! line and the section's status all read this one answer.

use crate::annotate::anchor::{self, AnchorState};
use crate::doc::features::{SectionLine, SectionViewDef};
use crate::doc::DrawingDoc;
use crate::last_good::LastGood;
use crate::layout::Placement;
use crate::projection::Projection;
use crate::resolutions::ResolutionStore;
use crate::section::line_coordinate;

/// The sentence of a section whose line can still be dragged off its last place.
const LOST_IN_PLACE: &str = "Section line lost its target. Drag the line to a new place.";
/// The same for one that never had a place: there is no line to drag, so the way
/// out is a new section.
const LOST: &str = "Section line lost its target. Delete the section and cut again.";

/// The parent of a section: its place on the sheet and its latest projection.
pub(crate) struct CutParent<'a> {
    pub placement: &'a Placement,
    pub projection: Option<&'a Projection>,
    pub generation: Option<&'a str>,
}

/// A section's cut line. A place is in sheet millimetres from the parent's
/// annotation origin, along the axis the line is perpendicular to.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum CutLine {
    At(f64),
    /// The parent has no picture yet, or the anchor no answer.
    Waiting,
    /// The anchor names nothing any more. The cut stays where it last was, when
    /// that is known.
    Lost(Option<f64>),
}

impl CutLine {
    pub(crate) fn place(self) -> Option<f64> {
        match self {
            CutLine::At(place) => Some(place),
            CutLine::Waiting => None,
            CutLine::Lost(place) => place,
        }
    }

    pub(crate) fn lost_message(self) -> Option<&'static str> {
        match self {
            CutLine::Lost(Some(_)) => Some(LOST_IN_PLACE),
            CutLine::Lost(None) => Some(LOST),
            CutLine::At(_) | CutLine::Waiting => None,
        }
    }
}

pub(crate) fn cut_line(
    doc: &DrawingDoc,
    id: &str,
    def: &SectionViewDef,
    parent: &CutParent<'_>,
    resolutions: &ResolutionStore,
    last_good: &LastGood,
) -> CutLine {
    // Both line kinds need the parent's picture: `At` reads its box centre,
    // `Through` its resolved anchor. A guessed line would be worse than waiting.
    let Some(projection) = parent.projection else {
        return CutLine::Waiting;
    };
    let placement = parent.placement;
    let SectionLine::Through { anchor, .. } = &def.line else {
        return line_coordinate(&def.line, placement, None).map_or(CutLine::Waiting, CutLine::At);
    };
    let answer = anchor::resolve_with_placement(
        anchor,
        Some(projection),
        placement.frame,
        parent.generation,
        placement.source.doc_id.as_str(),
        resolutions,
        placement.scale,
        Some(placement),
    );
    let point = answer.geometry.map(|geometry| geometry.point);
    if let Some(place) = line_coordinate(&def.line, placement, point) {
        return CutLine::At(place);
    }
    match answer.state {
        AnchorState::Pending => CutLine::Waiting,
        AnchorState::Resolved | AnchorState::Ambiguous | AnchorState::Unresolved => {
            let last = last_good.section(doc, id, def);
            CutLine::Lost(last.map(|position| position * placement.scale))
        }
    }
}
