//! ISO 128-2 line precedence: visible over hidden over centre.
//!
//! A hidden piece that lies on a visible piece of the same view, within
//! 1e-6 sheet millimetres along its length, is trimmed to its uncovered part.
//! Lines and arcs are trimmed exactly; a polyline is trimmed segment by segment.
//! The box's four back edges therefore draw nothing in a front view, while a
//! hole's silhouettes survive where no visible edge covers them.

use std::collections::HashMap;

use export_2d::P2;

/// The overlap tolerance along a carrier, in sheet millimetres.
pub const TRIM_TOL_MM: f64 = 1e-6;

const PARALLEL_TOL: f64 = 1e-9;
const TAU: f64 = std::f64::consts::TAU;

/// A sheet-space curve before a style is attached.
#[derive(Clone, Debug, PartialEq)]
pub(crate) enum Shape {
    Line {
        a: P2,
        b: P2,
    },
    /// Counter-clockwise from `start` to `end`; a full circle has a 2*pi sweep.
    Arc {
        centre: P2,
        radius: f64,
        start: f64,
        end: f64,
    },
    Ellipse {
        centre: P2,
        a: f64,
        b: f64,
        rotation: f64,
        t0: f64,
        t1: f64,
    },
    Polyline {
        points: Vec<P2>,
    },
}

/// A shape plus the style the writers receive. `order` keeps the document's
/// segment order through the visible/hidden split and precedence trimming.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct StyledShape {
    pub shape: Shape,
    pub style: u32,
    pub layer: String,
    pub pick: Option<String>,
    pub order: usize,
    pub visible: bool,
}

/// Trim every hidden shape against the view's visible shapes. Visible shapes
/// pass through untouched; hidden ellipses are not trimmed (the exact rule is
/// stated for lines and arcs, and a polyline is trimmed as its segments).
pub(crate) fn trim_hidden(hidden: Vec<StyledShape>, visible: &[StyledShape]) -> Vec<StyledShape> {
    let visible_lines = line_carriers(visible);
    let visible_arcs = arc_carriers(visible);
    let index = LineIndex::new(&visible_lines, hidden.len().max(1));
    let mut out = Vec::new();
    for item in hidden {
        match &item.shape {
            Shape::Line { a, b } => {
                let (a, b) = (*a, *b);
                for (lo, hi) in uncovered_line(a, b, &visible_lines, &index) {
                    let point = |t: f64| [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
                    out.push(item.with_shape(Shape::Line {
                        a: point(lo),
                        b: point(hi),
                    }));
                }
            }
            Shape::Arc {
                centre,
                radius,
                start,
                end,
            } => {
                let (centre, radius, start, end) = (*centre, *radius, *start, *end);
                for (lo, hi) in uncovered_arc(centre, radius, start, end, &visible_arcs) {
                    out.push(item.with_shape(Shape::Arc {
                        centre,
                        radius,
                        start: start + lo,
                        end: start + hi,
                    }));
                }
            }
            Shape::Polyline { points } => {
                for pair in points.windows(2) {
                    let (a, b) = (pair[0], pair[1]);
                    for (lo, hi) in uncovered_line(a, b, &visible_lines, &index) {
                        let point = |t: f64| [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
                        out.push(item.with_shape(Shape::Line {
                            a: point(lo),
                            b: point(hi),
                        }));
                    }
                }
            }
            Shape::Ellipse { .. } => out.push(item.clone()),
        }
    }
    out
}

impl StyledShape {
    fn with_shape(&self, shape: Shape) -> StyledShape {
        StyledShape {
            shape,
            style: self.style,
            layer: self.layer.clone(),
            pick: self.pick.clone(),
            order: self.order,
            visible: self.visible,
        }
    }
}

/// The line pieces of every visible shape: a polyline contributes one per
/// segment, a line one, arcs and ellipses none.
fn line_carriers(visible: &[StyledShape]) -> Vec<(P2, P2)> {
    let mut out = Vec::new();
    for item in visible {
        match &item.shape {
            Shape::Line { a, b } => out.push((*a, *b)),
            Shape::Polyline { points } => {
                for pair in points.windows(2) {
                    out.push((pair[0], pair[1]));
                }
            }
            _ => {}
        }
    }
    out
}

/// The arc carriers of every visible shape, in a normalized counter-clockwise
/// form.
fn arc_carriers(visible: &[StyledShape]) -> Vec<(P2, f64, f64, f64)> {
    let mut out = Vec::new();
    for item in visible {
        if let Shape::Arc {
            centre,
            radius,
            start,
            end,
        } = &item.shape
        {
            out.push((*centre, *radius, *start, sweep_of(*start, *end)));
        }
    }
    out
}

/// A spatial hash of visible line pieces. Drawing views repeat a few large
/// carriers, so bucketing by a coarse cell keeps precedence linear in the
/// segment count instead of quadratic.
struct LineIndex {
    cell: f64,
    cells: HashMap<(i32, i32), Vec<usize>>,
    lines: Vec<(P2, P2)>,
}

impl LineIndex {
    fn new(lines: &[(P2, P2)], count: usize) -> LineIndex {
        // Aim at a couple of pieces per cell for a sheet-sized view.
        let cell = if count > 4000 { 10.0 } else { 20.0 };
        let mut index = LineIndex {
            cell,
            cells: HashMap::new(),
            lines: Vec::new(),
        };
        for (slot, line) in lines.iter().enumerate() {
            index.lines.push(*line);
            for key in index.keys(line.0, line.1) {
                index.cells.entry(key).or_default().push(slot);
            }
        }
        index
    }

    fn key(&self, point: P2) -> (i32, i32) {
        (
            (point[0] / self.cell).floor() as i32,
            (point[1] / self.cell).floor() as i32,
        )
    }

    fn keys(&self, a: P2, b: P2) -> Vec<(i32, i32)> {
        let (x0, y0) = self.key([a[0].min(b[0]), a[1].min(b[1])]);
        let (x1, y1) = self.key([a[0].max(b[0]), a[1].max(b[1])]);
        let mut keys = Vec::new();
        for x in x0..=x1 {
            for y in y0..=y1 {
                keys.push((x, y));
            }
        }
        keys
    }

    /// Candidate line slot numbers whose cells the segment touches. A line that
    /// spans several cells may repeat a slot; re-checking it is harmless and
    /// cheaper than a set per hidden segment.
    fn candidates(&self, a: P2, b: P2) -> Vec<usize> {
        let mut out = Vec::new();
        for key in self.keys(a, b) {
            if let Some(slots) = self.cells.get(&key) {
                out.extend_from_slice(slots);
            }
        }
        out
    }
}

/// The parts of a hidden line not covered by a collinear visible line.
fn uncovered_line(a: P2, b: P2, visible: &[(P2, P2)], index: &LineIndex) -> Vec<(f64, f64)> {
    let d = [b[0] - a[0], b[1] - a[1]];
    let len = (d[0] * d[0] + d[1] * d[1]).sqrt();
    if !len.is_finite() || len <= TRIM_TOL_MM {
        return Vec::new();
    }
    let unit = [d[0] / len, d[1] / len];
    let mut covered = Vec::new();
    for slot in index.candidates(a, b) {
        let (va, vb) = visible[slot];
        let vd = [vb[0] - va[0], vb[1] - va[1]];
        let vlen = (vd[0] * vd[0] + vd[1] * vd[1]).sqrt();
        if vlen <= TRIM_TOL_MM {
            continue;
        }
        if (unit[0] * vd[1] - unit[1] * vd[0]).abs() / vlen > PARALLEL_TOL {
            continue;
        }
        let wa = [va[0] - a[0], va[1] - a[1]];
        let wb = [vb[0] - a[0], vb[1] - a[1]];
        if (wa[0] * unit[1] - wa[1] * unit[0]).abs() > TRIM_TOL_MM
            || (wb[0] * unit[1] - wb[1] * unit[0]).abs() > TRIM_TOL_MM
        {
            continue;
        }
        let ta = (wa[0] * unit[0] + wa[1] * unit[1]) / len;
        let tb = (wb[0] * unit[0] + wb[1] * unit[1]) / len;
        let (lo, hi) = (ta.min(tb), ta.max(tb));
        let lo = lo.max(0.0);
        let hi = hi.min(1.0);
        if hi > lo {
            covered.push((lo, hi));
        }
    }
    subtract(0.0, 1.0, &mut covered)
}

/// The parts of a hidden arc not covered by a concentric visible arc.
fn uncovered_arc(
    centre: P2,
    radius: f64,
    start: f64,
    end: f64,
    visible: &[(P2, f64, f64, f64)],
) -> Vec<(f64, f64)> {
    if !radius.is_finite() || radius <= 0.0 {
        return Vec::new();
    }
    let sweep = sweep_of(start, end);
    let mut covered = Vec::new();
    for (other_centre, other_radius, other_start, other_sweep) in visible {
        if distance(*other_centre, centre) > TRIM_TOL_MM
            || (other_radius - radius).abs() > TRIM_TOL_MM
        {
            continue;
        }
        if *other_sweep >= TAU - TRIM_TOL_MM {
            covered.push((0.0, sweep));
            continue;
        }
        let offset = (other_start - start).rem_euclid(TAU);
        if offset < sweep {
            covered.push((offset, (offset + other_sweep).min(sweep)));
        }
        let wrapped = offset + other_sweep - TAU;
        if wrapped > 0.0 {
            covered.push((0.0, wrapped.min(sweep)));
        }
    }
    subtract(0.0, sweep, &mut covered)
}

/// Subtract merged intervals from `[lo, hi]`. Intervals arrive unsorted.
fn subtract(lo: f64, hi: f64, covered: &mut Vec<(f64, f64)>) -> Vec<(f64, f64)> {
    covered.retain(|(a, b)| b - a > 1e-12);
    covered.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut merged: Vec<(f64, f64)> = Vec::new();
    for (a, b) in covered.iter().copied() {
        match merged.last_mut() {
            Some(last) if a <= last.1 + 1e-12 => last.1 = last.1.max(b),
            _ => merged.push((a, b)),
        }
    }
    let mut out = Vec::new();
    let mut cursor = lo;
    for (a, b) in merged {
        if a > cursor + 1e-12 {
            out.push((cursor, a.min(hi)));
        }
        cursor = cursor.max(b);
        if cursor >= hi {
            break;
        }
    }
    if cursor < hi - 1e-12 {
        out.push((cursor, hi));
    }
    out
}

fn sweep_of(start: f64, end: f64) -> f64 {
    let sweep = (end - start).rem_euclid(TAU);
    if sweep <= 1e-12 {
        TAU
    } else {
        sweep
    }
}

fn distance(a: P2, b: P2) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2)).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn styled(shape: Shape) -> StyledShape {
        StyledShape {
            shape,
            style: 1,
            layer: "HIDDEN".to_string(),
            pick: Some("e:v1:q".to_string()),
            order: 0,
            visible: false,
        }
    }

    fn line(a: P2, b: P2) -> StyledShape {
        styled(Shape::Line { a, b })
    }

    fn arc(start: f64, end: f64) -> StyledShape {
        styled(Shape::Arc {
            centre: [0.0, 0.0],
            radius: 5.0,
            start,
            end,
        })
    }

    fn trim(hidden: Vec<StyledShape>, visible: Vec<StyledShape>) -> Vec<StyledShape> {
        trim_hidden(hidden, &visible)
    }

    #[test]
    fn a_hidden_line_exactly_under_a_visible_line_disappears() {
        let out = trim(
            vec![line([0.0, 0.0], [10.0, 0.0])],
            vec![line([10.0, 0.0], [0.0, 0.0])],
        );
        assert!(out.is_empty());
    }

    #[test]
    fn a_hidden_line_keeps_its_uncovered_part() {
        let out = trim(
            vec![line([0.0, 0.0], [10.0, 0.0])],
            vec![line([2.0, 0.0], [4.0, 0.0])],
        );
        assert_eq!(out.len(), 2);
        assert_eq!(
            out[0].shape,
            Shape::Line {
                a: [0.0, 0.0],
                b: [2.0, 0.0]
            }
        );
        assert_eq!(
            out[1].shape,
            Shape::Line {
                a: [4.0, 0.0],
                b: [10.0, 0.0]
            }
        );
        assert!(out.iter().all(|s| s.pick.as_deref() == Some("e:v1:q")));
    }

    #[test]
    fn a_line_that_crosses_at_an_angle_is_not_a_carrier() {
        let out = trim(
            vec![line([0.0, 0.0], [10.0, 0.0])],
            vec![line([5.0, -5.0], [5.0, 5.0])],
        );
        assert_eq!(out.len(), 1, "the crossing point does not trim a line");
    }

    #[test]
    fn the_overlap_tolerance_is_one_micrometre() {
        let covered = |offset: f64| {
            trim(
                vec![line([0.0, 0.0], [10.0, 0.0])],
                vec![line([2.0, offset], [4.0, offset])],
            )
            .len()
        };
        assert_eq!(covered(0.5e-6), 2, "inside the tolerance");
        assert_eq!(covered(2e-6), 1, "outside the tolerance");
    }

    #[test]
    fn a_hidden_arc_under_a_visible_arc_is_trimmed_exactly() {
        let out = trim(vec![arc(0.0, TAU)], vec![arc(0.0, TAU)]);
        assert!(out.is_empty());
        let out = trim(vec![arc(0.0, TAU)], vec![arc(0.0, TAU / 2.0)]);
        assert_eq!(out.len(), 1);
        if let Shape::Arc { start, end, .. } = out[0].shape {
            assert!((start - TAU / 2.0).abs() < 1e-12);
            assert!((end - TAU).abs() < 1e-12);
        } else {
            panic!("expected an arc");
        }
    }

    #[test]
    fn a_wrapping_visible_arc_covers_both_ends_of_a_hidden_arc() {
        // The hidden arc runs 0..90 degrees. The visible arc runs 300..120, so
        // it covers 0..90 through the wrap and leaves no part of the hidden arc.
        let out = trim(
            vec![arc(0.0, std::f64::consts::FRAC_PI_2)],
            vec![arc(
                5.0 * std::f64::consts::FRAC_PI_3,
                2.0 * std::f64::consts::FRAC_PI_3,
            )],
        );
        assert!(
            out.is_empty(),
            "the wrapped visible arc covers the whole hidden arc, got {out:?}"
        );
    }

    #[test]
    fn a_partial_arc_under_a_wrapped_visible_arc_keeps_its_middle() {
        // The hidden arc runs 90..270 degrees; the visible arc wraps 240..60 and
        // covers the hidden arc's start and end but not its middle.
        let out = trim(
            vec![arc(
                std::f64::consts::FRAC_PI_2,
                3.0 * std::f64::consts::FRAC_PI_2,
            )],
            vec![arc(
                4.0 * std::f64::consts::FRAC_PI_3,
                std::f64::consts::FRAC_PI_3,
            )],
        );
        assert_eq!(out.len(), 1);
        if let Shape::Arc { start, end, .. } = out[0].shape {
            assert!((start - std::f64::consts::FRAC_PI_2).abs() < 1e-9);
            assert!((end - 4.0 * std::f64::consts::FRAC_PI_3).abs() < 1e-9);
        } else {
            panic!("expected an arc");
        }
    }

    #[test]
    fn a_polyline_is_trimmed_by_segment() {
        let polyline = styled(Shape::Polyline {
            points: vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0]],
        });
        let out = trim(vec![polyline], vec![line([2.0, 0.0], [4.0, 0.0])]);
        assert_eq!(
            out.len(),
            3,
            "two pieces of the first segment, the whole second"
        );
    }

    #[test]
    fn an_ellipse_passes_through_untouched() {
        let ellipse = styled(Shape::Ellipse {
            centre: [0.0, 0.0],
            a: 5.0,
            b: 3.0,
            rotation: 0.0,
            t0: 0.0,
            t1: TAU,
        });
        let out = trim(vec![ellipse.clone()], vec![line([-10.0, 0.0], [10.0, 0.0])]);
        assert_eq!(out, vec![ellipse]);
    }
}
