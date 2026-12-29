//! Where a section stops along its cut line.
//!
//! An end is a wall along the section's viewing direction, gently wavy, so the
//! section shows a freehand line there. The Worker cuts the solid along it, and
//! the wave comes from here: a thread is drawn from its table and not from the
//! solid, so it has to be cut along the very same line in Rust.

use serde::Serialize;

use crate::doc::features::{LineOrientation, SectionEnds, SectionViewDef};
use crate::layout::{sweep_of, view_ratio, Placement};
use crate::projection::{Curve2d, Projection};
use crate::section::DrawnLine;
use crate::section_tool::{preview_svg, section_line_at};

/// The sentence of a section whose ends take everything away.
pub(crate) const NOTHING_LEFT: &str = "Nothing is left between the ends of the section line.";

/// One period of the wave on the sheet, millimetres: how far along the end each
/// crest is, and how far it swings out. The crests are uneven, as a hand draws
/// them, and a millimetre apart from the highest to the lowest.
const CRESTS: [[f64; 2]; 7] = [
    [0.0, 0.5],
    [3.5, -0.35],
    [6.0, 0.4],
    [10.5, -0.5],
    [13.0, 0.3],
    [17.5, -0.45],
    [21.0, 0.5],
];

/// One end-to-end piece of the wave, a cubic Bezier over (along, out).
type WavePiece = [[f64; 2]; 4];

/// A section's ends as the Worker gets them.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct EndsRequest {
    /// The axis of the section's picture the ends are places on: 0 is x, 1 is y.
    /// Model units, from the projected model origin.
    pub axis: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end: Option<f64>,
    /// One period of the wave in millimetres of the real part, over (along, out).
    /// It repeats from the model origin on, so it never moves on the part.
    pub wave: Vec<WavePiece>,
}

/// The axis the ends lie along: a section shares it with its parent, model
/// origin and all.
fn along_axis(orientation: LineOrientation) -> usize {
    1 - orientation.position_axis()
}

/// The ends of a section that take something of its parent's picture away, or
/// `None` when both sides are complete. `parent` is placed with its picture.
pub(crate) fn request(
    doc: &crate::doc::DrawingDoc,
    id: &str,
    def: &SectionViewDef,
    parent: &Placement,
) -> Option<EndsRequest> {
    let axis = along_axis(def.line.orientation());
    let SectionEnds { start, end } = inside_picture(def.ends?, parent, axis).stored()?;
    let ratio = view_ratio(doc, id);
    let sheet_to_part = ratio.1 as f64 / ratio.0 as f64;
    Some(EndsRequest {
        axis,
        start,
        end,
        wave: CRESTS
            .windows(2)
            .map(|pair| wave_piece(pair[0], pair[1], sheet_to_part))
            .collect(),
    })
}

/// Poles a third of the way apart run evenly along the end, so the piece is a
/// function of the place on it.
fn wave_piece(from: [f64; 2], to: [f64; 2], scale: f64) -> WavePiece {
    let third = (to[0] - from[0]) / 3.0;
    [from, [from[0] + third, from[1]], [to[0] - third, to[1]], to]
        .map(|pole| [pole[0] * scale, pole[1] * scale])
}

/// Without the ends at or past the edge of the parent's picture: those leave
/// their side complete. A parent without a picture yet has no edge.
pub(crate) fn inside_picture(ends: SectionEnds, parent: &Placement, axis: usize) -> SectionEnds {
    const TOUCH_MM: f64 = 1e-6;
    let half = parent.box_size[axis] * 0.5;
    if half <= 0.0 {
        return ends;
    }
    let [low, high] = [-half, half].map(|side| parent.box_centre[axis] + side);
    let touch = TOUCH_MM / parent.scale;
    let inside = |place: f64| place > low + touch && place < high - touch;
    SectionEnds {
        start: ends.start.filter(|start| inside(*start)),
        end: ends.end.filter(|end| inside(*end)),
    }
}

impl EndsRequest {
    /// How far the wave swings out at a place on the end, both in millimetres of
    /// the real part.
    fn swing(&self, along: f64) -> f64 {
        let (Some(first), Some(last)) = (self.wave.first(), self.wave.last()) else {
            return 0.0;
        };
        let period = last[3][0] - first[0][0];
        let at = first[0][0] + (along - first[0][0]).rem_euclid(period);
        let piece = self
            .wave
            .iter()
            .find(|piece| at <= piece[3][0])
            .unwrap_or(last);
        let t = (at - piece[0][0]) / (piece[3][0] - piece[0][0]);
        piece[0][1] + (piece[3][1] - piece[0][1]) * t * t * (3.0 - 2.0 * t)
    }

    /// Whether the section shows this point of its picture, in model units.
    fn shows(&self, point: [f64; 2], unit_to_mm: f64) -> bool {
        let swing = self.swing(point[1 - self.axis] * unit_to_mm) / unit_to_mm;
        let along = point[self.axis] - swing;
        self.start.is_none_or(|start| along >= start) && self.end.is_none_or(|end| along <= end)
    }

    /// The pieces of a line of the section's picture between the ends.
    pub(crate) fn clip(&self, curve: &Curve2d, unit_to_mm: f64) -> Vec<Curve2d> {
        // Finer than a crest on anything that fits a sheet; what is searched
        // for between two steps is one crossing.
        const STEPS: usize = 256;
        let shows = |t: f64| self.shows(point_at(curve, t), unit_to_mm);
        let mut out = Vec::new();
        let mut from = shows(0.0).then_some(0.0);
        for step in 1..=STEPS {
            let [a, b] = [step - 1, step].map(|step| step as f64 / STEPS as f64);
            if shows(b) == from.is_some() {
                continue;
            }
            let (mut before, mut after) = (a, b);
            for _ in 0..50 {
                let middle = (before + after) * 0.5;
                if shows(middle) == from.is_some() {
                    before = middle;
                } else {
                    after = middle;
                }
            }
            match from.take() {
                Some(start) => out.push(piece_of(curve, start, before)),
                None => from = Some(after),
            }
        }
        if let Some(start) = from {
            out.push(piece_of(curve, start, 1.0));
        }
        out
    }
}

/// The point of a curve at `t`, 0 at its start and 1 at its end.
fn point_at(curve: &Curve2d, t: f64) -> [f64; 2] {
    match curve {
        Curve2d::Line { p0, p1 } => [0, 1].map(|axis| p0[axis] + t * (p1[axis] - p0[axis])),
        Curve2d::Arc {
            center,
            radius,
            angle_start,
            angle_end,
        } => {
            let angle = angle_start + t * sweep_of(*angle_start, *angle_end);
            [
                center[0] + radius * angle.cos(),
                center[1] + radius * angle.sin(),
            ]
        }
        Curve2d::Ellipse {
            center,
            a,
            b,
            rotation,
            t0,
            t1,
        } => crate::layout::ellipse_point(*center, *a, *b, *rotation, t0 + t * sweep_of(*t0, *t1)),
        Curve2d::Polyline { points } => {
            let at = t * (points.len().saturating_sub(1)) as f64;
            let index = (at.floor() as usize).min(points.len().saturating_sub(2));
            match (points.get(index), points.get(index + 1)) {
                (Some(a), Some(b)) => {
                    let part = at - index as f64;
                    [0, 1].map(|axis| a[axis] + part * (b[axis] - a[axis]))
                }
                _ => points.first().copied().unwrap_or_default(),
            }
        }
    }
}

/// The part of a curve between two places on it.
fn piece_of(curve: &Curve2d, from: f64, to: f64) -> Curve2d {
    if from <= 0.0 && to >= 1.0 {
        return curve.clone();
    }
    let turned = |start: f64, end: f64| {
        let sweep = sweep_of(start, end);
        (start + from * sweep, start + to * sweep)
    };
    match curve {
        Curve2d::Line { .. } => Curve2d::Line {
            p0: point_at(curve, from),
            p1: point_at(curve, to),
        },
        Curve2d::Arc {
            center,
            radius,
            angle_start,
            angle_end,
        } => {
            let (angle_start, angle_end) = turned(*angle_start, *angle_end);
            Curve2d::Arc {
                center: *center,
                radius: *radius,
                angle_start,
                angle_end,
            }
        }
        Curve2d::Ellipse {
            center,
            a,
            b,
            rotation,
            t0,
            t1,
        } => {
            let (t0, t1) = turned(*t0, *t1);
            Curve2d::Ellipse {
                center: *center,
                a: *a,
                b: *b,
                rotation: *rotation,
                t0,
                t1,
            }
        }
        Curve2d::Polyline { points } => {
            let last = points.len().saturating_sub(1) as f64;
            let mut kept = vec![point_at(curve, from)];
            kept.extend(points.iter().enumerate().filter_map(|(index, point)| {
                let at = index as f64;
                (at > from * last && at < to * last).then_some(*point)
            }));
            kept.push(point_at(curve, to));
            Curve2d::Polyline { points: kept }
        }
    }
}

// ─── Dragging an end ───

/// Which end of a cut line: the lower or left one is `Start`, the upper or
/// right one is `End`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineEnd {
    Start,
    End,
}

impl LineEnd {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::End => "end",
        }
    }
}

/// A cut line while one of its ends is dragged.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct EndDrag {
    /// The ends as they would be stored; absent when both sides are complete.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ends: Option<SectionEnds>,
    /// The line as it would be drawn, one SVG group in the paper's coordinates.
    pub svg: String,
    /// The two ends of that line on the sheet.
    pub grips: [[f64; 2]; 2],
    /// The sheet point the dragged end holds on to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snapped: Option<[f64; 2]>,
    /// Why this cannot be stored.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<&'static str>,
}

/// A section's cut line in the parent it is drawn on.
pub struct ParentLine<'a> {
    pub def: &'a SectionViewDef,
    pub letter: &'a str,
    /// Sheet millimetres from the parent's annotation origin, across the line.
    pub coordinate: f64,
    pub parent: &'a Placement,
    pub projection: &'a Projection,
    pub paper_height: f64,
}

impl ParentLine<'_> {
    /// The line with `which` end at the sheet point `pointer`. An end is where
    /// another cut line would cross this one, so it holds on to what that line
    /// would; past the edge of the picture its side is complete.
    pub fn end_at(&self, which: LineEnd, pointer: [f64; 2], tolerance: f64) -> EndDrag {
        let crossing = section_line_at(self.parent, self.projection, pointer, tolerance);
        let crossing = match self.def.line.orientation() {
            LineOrientation::Horizontal => crossing.vertical,
            LineOrientation::Vertical => crossing.horizontal,
        };
        let place = Some(crossing.coordinate / self.parent.scale);
        let mut ends = self.def.ends.unwrap_or_default();
        match which {
            LineEnd::Start => ends.start = place,
            LineEnd::End => ends.end = place,
        }
        let axis = along_axis(self.def.line.orientation());
        let inside = inside_picture(ends, self.parent, axis);
        match which {
            LineEnd::Start => ends.start = inside.start,
            LineEnd::End => ends.end = inside.end,
        }
        let ends = ends.stored();
        let line = DrawnLine {
            orientation: self.def.line.orientation(),
            coordinate: self.coordinate,
            ends,
        };
        EndDrag {
            ends,
            svg: preview_svg(
                self.letter,
                line,
                self.def.from,
                self.parent,
                self.def.line_labels,
                self.paper_height,
            ),
            grips: line.segment(self.parent),
            snapped: crossing.snapped,
            problem: ends.and_then(|ends| ends.problem()),
        }
    }
}
