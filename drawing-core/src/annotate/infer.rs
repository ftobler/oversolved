//! Which dimension a text point names for two picked anchors: the kind, and a
//! linear dimension's model-space direction.
//!
//! A principal view takes the part sketcher's box rule in sheet terms (a text
//! straight above or below the pair reads linear along sheet x, straight
//! beside it along sheet y, anywhere else aligned). An axonometric view has no sheet
//! axes worth measuring along, so the same rule becomes candidate scoring:
//! the model axes the anchors actually differ along and the direct aligned
//! direction are scored by how perpendicular their projections lie to the
//! text's offset from the anchors' midpoint, and the best wins. The direct
//! segment wins ties, so a single edge along one model axis reads aligned.

use serde::Serialize;

use crate::doc::features::{Anchor, DimKind};
use crate::layout::Placement;
use crate::projection::{Projection, Vec3};
use crate::resolutions::ResolutionStore;

use super::anchor::{self, normalised2};
use super::model::{dot, projected_direction, sub3};

/// Components smaller than this (model units) do not make an axis a
/// candidate: the anchors do not differ along it.
const SAME_COORDINATE: f64 = 1e-6;

/// The kind a placement names, with `along` exactly for `linear`.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct InferredKind {
    pub kind: DimKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub along: Option<[f64; 3]>,
}

impl InferredKind {
    fn aligned() -> Self {
        Self {
            kind: DimKind::Aligned,
            along: None,
        }
    }

    fn linear(along: Vec3) -> Self {
        Self {
            kind: DimKind::Linear,
            along: Some(along),
        }
    }
}

/// The two sheet points and model points a placement is judged against: two
/// anchors, or one line anchor's ends.
struct Pair {
    sheet: [[f64; 2]; 2],
    model: [Vec3; 2],
}

/// Infer the kind for anchors `a` (and `b`) in `placement` with the text at
/// sheet point `text`. A single anchor that is not a line reads aligned (the
/// value step then says what is wrong). An anchor that does not resolve yet
/// gives `None`: the host still holds the picked sheet points and judges the
/// placement by the sheet rule itself.
#[allow(clippy::too_many_arguments)]
pub fn infer_kind(
    projection: &Projection,
    placement: &Placement,
    generation: Option<&str>,
    source_doc_id: &str,
    resolutions: &ResolutionStore,
    a: &Anchor,
    b: Option<&Anchor>,
    text: [f64; 2],
) -> Option<InferredKind> {
    let resolve = |anchor: &Anchor| {
        anchor::resolve_with_placement(
            anchor,
            Some(projection),
            placement.frame,
            generation,
            source_doc_id,
            resolutions,
            placement.scale,
            Some(placement),
        )
        .geometry
    };
    let first = resolve(a)?;
    let pair = match b {
        Some(b) => {
            let second = resolve(b)?;
            Pair {
                sheet: [
                    placement.model_to_sheet(first.point),
                    placement.model_to_sheet(second.point),
                ],
                model: [first.model.point, second.model.point],
            }
        }
        None => match (first.span, first.model.span) {
            (Some([p0, p1]), Some(model)) => Pair {
                sheet: [placement.model_to_sheet(p0), placement.model_to_sheet(p1)],
                model,
            },
            _ => return Some(InferredKind::aligned()),
        },
    };
    Some(if placement.frame.is_principal() {
        principal(placement, &pair, text)
    } else {
        axonometric(placement, &pair, text)
    })
}

/// The part sketcher's box rule over the pair's sheet box (its
/// `pointDistanceKindAt`, which the dimension tool calls for principal views):
/// a text straight above or below the box reads linear along sheet x, one
/// straight beside it linear along sheet y, and anywhere else (inside the box
/// or a diagonal corner) aligned. Box edges count as the strip.
fn principal(placement: &Placement, pair: &Pair, text: [f64; 2]) -> InferredKind {
    let [a, b] = pair.sheet;
    let in_x = text[0] >= a[0].min(b[0]) && text[0] <= a[0].max(b[0]);
    let in_y = text[1] >= a[1].min(b[1]) && text[1] <= a[1].max(b[1]);
    match (in_x, in_y) {
        (true, false) => InferredKind::linear(placement.frame.x),
        (false, true) => InferredKind::linear(placement.frame.y),
        _ => InferredKind::aligned(),
    }
}

/// The model axis whose projected direction is most perpendicular to the
/// text's offset from the pair's midpoint, or aligned when the projected
/// direct segment is at least as perpendicular. A pair differing along one
/// model axis at most ties with aligned and so reads aligned, whose value is
/// that axis's own length.
fn axonometric(placement: &Placement, pair: &Pair, text: [f64; 2]) -> InferredKind {
    let [a, b] = pair.sheet;
    let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
    let Some(offset) = normalised2([text[0] - mid[0], text[1] - mid[1]]) else {
        return InferredKind::aligned();
    };
    let separation = sub3(pair.model[1], pair.model[0]);
    let axes: Vec<Vec3> = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
        .into_iter()
        .filter(|axis| dot(*axis, separation).abs() > SAME_COORDINATE)
        .collect();
    let across = |direction: [f64; 2]| {
        normalised2(direction).map_or(-1.0, |direction| {
            (direction[0] * offset[1] - direction[1] * offset[0]).abs()
        })
    };
    let mut best = (across([b[0] - a[0], b[1] - a[1]]), InferredKind::aligned());
    for axis in axes {
        let score = across(projected_direction(placement.frame, axis));
        if score > best.0 + 1e-12 {
            best = (score, InferredKind::linear(axis));
        }
    }
    best.1
}
