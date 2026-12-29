//! Section drawing: ISO 128-50 hatching, the parent's section line and the
//! label beside a base, section or detail view.
//!
//! The cut itself is OCC work in the Worker. What crosses into Rust is the
//! region table of the `DVP1` buffer: closed loops in the section view's 2D
//! frame, each edge naming the source face that made it. That is plain data,
//! so the hatcher and the `SectionEdge` anchor are pure 2D over it.

use export_2d::{Primitive, Style};
use serde::Serialize;

use crate::annotate::{GrabShapes, TextBox};
use crate::doc::features::{
    CircleLabelPlace, DetailViewDef, DrawingFeature, LineOrientation, SectionEnds,
    SectionLabelPlace, SectionLine, SectionLineLabels, Side,
};
use crate::doc::DrawingDoc;
use crate::layout::{view_ratio, Placement};
use crate::projection::{Curve2d, Projection, Region, RegionCurve};
use crate::render::derive::sentence;
use crate::section_ends::{inside_picture, LineEnd};
use crate::sheet::scale_text;
use crate::style;

/// The ISO 128-50 thin hatch patterns, as line angle in degrees and spacing in
/// sheet millimetres, so the spacing does not follow the view's scale. Bodies
/// take them in turn: neighbours differ in direction first, then in spacing, and
/// the cycle starts over before the lines get too far apart to read as a hatch.
pub const HATCH_PATTERNS: [(f64, f64); 6] = [
    (45.0, 2.5),
    (135.0, 2.5),
    (45.0, 4.0),
    (135.0, 4.0),
    (45.0, 1.5),
    (135.0, 1.5),
];

/// How far apart two curves of a loop may end and start in a 1:1 view, in sheet
/// millimetres, and still meet. Below what a print shows, above the sampling of a
/// spline.
const LOOP_GAP_MM: f64 = 0.05;

/// How far a hatch line may end off a curve, in sheet millimetres: less than the
/// thinnest line, so the outline covers it at every scale.
const CHORD_ERROR_MM: f64 = 0.15;

/// The interval a hatch line is drawn over: its two sheet endpoints.
type Span = [[f64; 2]; 2];

fn distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

/// A section loop flattened in sheet millimetres, or `None` when its curves do
/// not close: an open outline has no inside to fill.
///
/// The curves come in walking order. A line or polyline is written the way it is
/// walked; an arc or ellipse is always counter-clockwise, so one walked clockwise
/// is met at its end and turned here.
fn loop_polygon(curves: &[RegionCurve], placement: &Placement, gap: f64) -> Option<Vec<[f64; 2]>> {
    let pieces: Vec<(Vec<[f64; 2]>, bool)> = curves
        .iter()
        .map(|curve| {
            let turnable = matches!(curve.curve, Curve2d::Arc { .. } | Curve2d::Ellipse { .. });
            (curve_points(&curve.curve, placement), turnable)
        })
        .collect();
    let ((first, turnable), rest) = pieces.split_first()?;
    // Only the curves after it tell which way a leading arc is walked.
    chain(first.clone(), rest, gap).or_else(|| {
        turnable
            .then(|| chain(first.iter().rev().copied().collect(), rest, gap))
            .flatten()
    })
}

fn chain(
    mut points: Vec<[f64; 2]>,
    rest: &[(Vec<[f64; 2]>, bool)],
    gap: f64,
) -> Option<Vec<[f64; 2]>> {
    for (piece, turnable) in rest {
        let last = *points.last()?;
        let (start, end) = (*piece.first()?, *piece.last()?);
        let turned = *turnable && distance(last, end) < distance(last, start);
        if distance(last, if turned { end } else { start }) > gap {
            return None;
        }
        if turned {
            points.extend(piece.iter().rev().skip(1));
        } else {
            points.extend(piece.iter().skip(1));
        }
    }
    let first = *points.first()?;
    let last = points.last_mut()?;
    if distance(first, *last) > gap {
        return None;
    }
    *last = first;
    Some(points)
}

/// The chords that replace an arc of this sheet radius for the hatcher.
fn arc_samples(sweep: f64, radius: f64) -> usize {
    let fine = 2.0 * (1.0 - CHORD_ERROR_MM / radius.max(CHORD_ERROR_MM)).acos();
    let step = fine.min(std::f64::consts::PI / 16.0);
    ((sweep.abs() / step).ceil() as usize).max(2)
}

fn curve_points(curve: &Curve2d, placement: &Placement) -> Vec<[f64; 2]> {
    match curve {
        Curve2d::Line { p0, p1 } => {
            vec![placement.model_to_sheet(*p0), placement.model_to_sheet(*p1)]
        }
        Curve2d::Arc {
            center,
            radius,
            angle_start,
            angle_end,
        } => {
            let sweep = sweep_of(*angle_start, *angle_end);
            let centre = placement.model_to_sheet(*center);
            let r = radius * placement.scale;
            let samples = arc_samples(sweep, r);
            (0..=samples)
                .map(|step| {
                    let angle = angle_start + sweep * step as f64 / samples as f64;
                    [centre[0] + r * angle.cos(), centre[1] + r * angle.sin()]
                })
                .collect()
        }
        Curve2d::Ellipse {
            center,
            a,
            b,
            rotation,
            t0,
            t1,
        } => {
            let sweep = sweep_of(*t0, *t1);
            let samples = arc_samples(sweep, a.max(*b) * placement.scale);
            let centre = placement.model_to_sheet(*center);
            let (sin_r, cos_r) = rotation.sin_cos();
            (0..=samples)
                .map(|step| {
                    let t = t0 + sweep * step as f64 / samples as f64;
                    let (sin_t, cos_t) = t.sin_cos();
                    let ax = a * placement.scale * cos_t;
                    let by = b * placement.scale * sin_t;
                    [
                        centre[0] + ax * cos_r - by * sin_r,
                        centre[1] + ax * sin_r + by * cos_r,
                    ]
                })
                .collect()
        }
        Curve2d::Polyline { points } => points
            .iter()
            .map(|point| placement.model_to_sheet(*point))
            .collect(),
    }
}

fn sweep_of(start: f64, end: f64) -> f64 {
    let sweep = (end - start).rem_euclid(std::f64::consts::TAU);
    if sweep <= 1e-12 {
        std::f64::consts::TAU
    } else {
        sweep
    }
}

/// The hatch line spans of one region: even-odd crossings of every loop edge at
/// one offset, so a hole leaves its interior empty without a second rule. With a
/// `circle`, in sheet millimetres, only the lines that reach it are made, each at
/// its full length: a detail shows a few of a large section's many lines.
fn region_spans(
    loops: &[Vec<[f64; 2]>],
    angle_deg: f64,
    spacing: f64,
    circle: Option<([f64; 2], f64)>,
) -> Vec<Span> {
    if loops.is_empty() || !spacing.is_finite() || spacing <= 0.0 {
        return Vec::new();
    }
    let angle = angle_deg.to_radians();
    let (sin_a, cos_a) = angle.sin_cos();
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for loop_ in loops {
        for point in loop_ {
            let y = -point[0] * sin_a + point[1] * cos_a;
            min_y = min_y.min(y);
            max_y = max_y.max(y);
        }
    }
    if !min_y.is_finite() || !max_y.is_finite() || max_y <= min_y {
        return Vec::new();
    }
    // Start at the first line inside the box; the loop's edges decide the
    // pairing, so a hatch line exactly on a horizontal edge is harmless.
    let first = (min_y / spacing).ceil() * spacing;
    let count = ((max_y + 1e-9 - first) / spacing).floor() as i64 + 1;
    let line = |step: i64| line_spans(loops, sin_a, cos_a, first + step as f64 * spacing);
    let (from, to) = match circle {
        None => (0, count),
        Some((centre, radius)) => {
            let middle = -centre[0] * sin_a + centre[1] * cos_a;
            let step_at = |y: f64| (y - first) / spacing;
            (
                (step_at(middle - radius) - 1e-9).ceil().max(0.0) as i64,
                ((step_at(middle + radius) + 1e-9).floor() as i64 + 1).min(count),
            )
        }
    };
    let spans: Vec<Span> = (from..to).flat_map(line).collect();
    // A piece narrower than the spacing can fall between two lines. It is cut
    // material too, so it gets one line through its middle. A piece whose lines
    // only miss the circle has them elsewhere and gets no extra one.
    if spans.is_empty() && (0..count).all(|step| line(step).is_empty()) {
        return line_spans(loops, sin_a, cos_a, (min_y + max_y) * 0.5);
    }
    spans
}

/// The spans of one hatch line, at `y` in the frame the hatch runs along.
fn line_spans(loops: &[Vec<[f64; 2]>], sin_a: f64, cos_a: f64, y: f64) -> Vec<Span> {
    let mut crossings: Vec<f64> = Vec::new();
    for loop_ in loops {
        for edge in loop_.windows(2) {
            let a = edge[0];
            let b = edge[1];
            let ya = -a[0] * sin_a + a[1] * cos_a;
            let yb = -b[0] * sin_a + b[1] * cos_a;
            // A half-open edge test counts a vertex that sits exactly on
            // the line once, so a hatch line grazing a corner still pairs.
            if (ya <= y && yb > y) || (yb <= y && ya > y) {
                let t = (y - ya) / (yb - ya);
                let px = a[0] + t * (b[0] - a[0]);
                let py = a[1] + t * (b[1] - a[1]);
                // The crossing's coordinate along the hatch line, not its
                // sheet x: the line is horizontal in the rotated frame.
                crossings.push(px * cos_a + py * sin_a);
            }
        }
    }
    crossings.sort_by(|a, b| a.total_cmp(b));
    let point = |x: f64| [x * cos_a - y * sin_a, x * sin_a + y * cos_a];
    crossings
        .chunks_exact(2)
        .filter(|pair| pair[1] - pair[0] > 1e-9)
        .map(|pair| [point(pair[0]), point(pair[1])])
        .collect()
}

/// The hatch primitives of every region, styled `HATCH`, and how many regions
/// have an open outline and so stay without one. The pattern is keyed by the
/// source body's row, so a body keeps it in every section of its model.
pub fn hatch(
    regions: &[Region],
    placement: &Placement,
    unit_to_mm: f64,
) -> (Vec<Primitive>, usize) {
    // An enlarged view spreads the gaps of its outlines too, so an outline that
    // closes at 1:1 closes at every larger scale. Below 1:1 the limit stays a size
    // on the sheet: a gap that a 1:10 section closes can stay open in its detail.
    let gap = LOOP_GAP_MM * (placement.scale / unit_to_mm).max(1.0);
    let circle = placement
        .detail_circle()
        .map(|(_, radius)| (placement.at, radius * placement.scale));
    let mut out = Vec::new();
    let mut open = 0;
    for region in regions {
        let loops: Option<Vec<Vec<[f64; 2]>>> = region
            .loops
            .iter()
            .map(|loop_| loop_polygon(&loop_.curves, placement, gap))
            .collect();
        let Some(loops) = loops else {
            open += 1;
            continue;
        };
        let (angle, spacing) = HATCH_PATTERNS[region.body as usize % HATCH_PATTERNS.len()];
        let style = Style::new(style::HATCH, style::LAYERS[style::HATCH as usize]);
        for [a, b] in region_spans(&loops, angle, spacing, circle) {
            out.push(Primitive::Line {
                a,
                b,
                style: style.clone(),
            });
        }
    }
    (out, open)
}

/// The pick id of a face's cut edges in a view.
pub fn section_edge_pick(view: &str, instance: Option<&str>, query: &str) -> String {
    match instance {
        Some(path) => format!("s:{view}:{path}:{query}"),
        None => format!("s:{view}:{query}"),
    }
}

/// The region boundary pieces, drawn thin on the `THIN` layer and carry the
/// `s:` pick that makes a cut curve a `SectionEdge` anchor. They sit under the
/// hatcher and beside HLR's own visible edges, which draw the same boundary.
pub fn region_outlines(
    regions: &[Region],
    placement: &Placement,
    projection: &Projection,
) -> (Vec<Primitive>, Vec<(String, crate::render::PickTarget)>) {
    let mut primitives = Vec::new();
    let mut picks = Vec::new();
    for region in regions {
        for loop_ in &region.loops {
            for curve in &loop_.curves {
                // The border of a local cut only bounds the hatch: it is drawn
                // as a break line and nothing can be attached to it.
                let Some(face) = curve
                    .face
                    .and_then(|face| projection.faces.get(face as usize))
                else {
                    continue;
                };
                let Some(query) = projection.face_query(face) else {
                    continue;
                };
                let instance = projection
                    .bodies
                    .get(face.body as usize)
                    .and_then(|body| projection.body_instance_path(body))
                    .map(str::to_string);
                let pick = section_edge_pick(&placement.id, instance.as_deref(), query);
                let style = Style::new(style::VISIBLE, style::LAYERS[style::VISIBLE as usize])
                    .with_pick(Some(pick.clone()));
                if let Some(primitive) = curve_primitive(&curve.curve, placement, style) {
                    primitives.push(primitive);
                }
                if !picks.iter().any(|(seen, _): &(String, _)| seen == &pick) {
                    picks.push((
                        pick,
                        crate::render::PickTarget::SectionEdge {
                            view: placement.id.clone(),
                            face: query.to_string(),
                            instance,
                        },
                    ));
                }
            }
        }
    }
    (primitives, picks)
}

fn curve_primitive(curve: &Curve2d, placement: &Placement, style: Style) -> Option<Primitive> {
    match curve {
        Curve2d::Line { p0, p1 } => Some(Primitive::Line {
            a: placement.model_to_sheet(*p0),
            b: placement.model_to_sheet(*p1),
            style,
        }),
        Curve2d::Arc {
            center,
            radius,
            angle_start,
            angle_end,
        } => {
            let centre = placement.model_to_sheet(*center);
            let r = radius * placement.scale;
            let sweep = sweep_of(*angle_start, *angle_end);
            if sweep >= std::f64::consts::TAU - 1e-9 {
                Some(Primitive::Circle {
                    centre,
                    radius: r,
                    style,
                })
            } else {
                Some(Primitive::Arc {
                    centre,
                    radius: r,
                    start_angle: *angle_start,
                    end_angle: *angle_start + sweep,
                    ccw: true,
                    style,
                })
            }
        }
        Curve2d::Ellipse {
            center,
            a,
            b,
            rotation,
            t0,
            t1,
        } => Some(Primitive::EllipseArc {
            centre: placement.model_to_sheet(*center),
            a: a * placement.scale,
            b: b * placement.scale,
            rotation: *rotation,
            start_angle: *t0,
            end_angle: *t1,
            style,
        }),
        Curve2d::Polyline { points } => {
            if points.len() < 2 {
                return None;
            }
            Some(Primitive::LwPolyline {
                points: points
                    .iter()
                    .map(|point| placement.model_to_sheet(*point))
                    .collect(),
                closed: false,
                style,
            })
        }
    }
}

/// Where a section's cut line sits in the parent's view-local coordinates,
/// along the line's perpendicular axis, in sheet millimetres from the parent's
/// annotation origin. `None` when a `Through` anchor has no answer yet.
pub fn line_coordinate(
    section_line: &SectionLine,
    parent: &Placement,
    anchor_model: Option<[f64; 2]>,
) -> Option<f64> {
    let axis = section_line.orientation().position_axis();
    match section_line {
        SectionLine::At { position, .. } => {
            Some(parent.scale * (parent.box_centre[axis] + position))
        }
        SectionLine::Through { .. } => anchor_model.map(|point| parent.scale * point[axis]),
    }
}

/// How far a cut line reaches past its parent's picture, sheet millimetres.
const LINE_OVERSHOOT_MM: f64 = 5.0;

/// A cut line as its parent shows it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DrawnLine {
    pub orientation: LineOrientation,
    /// Sheet millimetres from the parent's annotation origin, across the line.
    pub coordinate: f64,
    pub ends: Option<SectionEnds>,
}

impl DrawnLine {
    /// The two sheet ends, the lower or left one first. A complete side runs
    /// past the parent's picture, so a short line always means a shortened
    /// section.
    pub fn segment(self, parent: &Placement) -> [[f64; 2]; 2] {
        let axis = self.orientation.position_axis();
        let across = 1 - axis;
        let half = parent.box_size[across] * parent.scale * 0.5 + LINE_OVERSHOOT_MM;
        let centre = parent.scale * parent.box_centre[across];
        let (low, high) = (centre - half, centre + half);
        let ends = inside_picture(self.ends.unwrap_or_default(), parent, across);
        let place = |end: Option<f64>, open: f64| {
            end.map_or(open, |end| (end * parent.scale).clamp(low, high))
        };
        [place(ends.start, low), place(ends.end, high)].map(|along| {
            let mut local = [0.0, 0.0];
            local[axis] = self.coordinate;
            local[across] = along;
            parent.to_sheet(local)
        })
    }
}

/// How far a section end's label stands ahead of its tip, from the tip to the
/// near edge of the capital's box, sheet millimetres.
const SECTION_LABEL_AHEAD_MM: f64 = 6.0;

/// How far out along the line a section end's label stands, from the tip to
/// the near edge of the capital's box, sheet millimetres.
const SECTION_LABEL_OUT_MM: f64 = 4.0;

/// One label at an end of a section's cut line.
#[derive(Clone, Debug, PartialEq)]
pub struct SectionLineLabel {
    pub end: LineEnd,
    pub text: String,
    /// The sheet point the text's box is centred on.
    pub centre: [f64; 2],
    /// The lower-left baseline point of the text.
    pub baseline: [f64; 2],
}

impl SectionLineLabel {
    pub fn grab_shapes(&self) -> GrabShapes {
        GrabShapes {
            text: TextBox::level(self.baseline, &self.text, style::TEXT_LARGE_MM),
            points: Vec::new(),
        }
    }

    fn primitive(&self) -> Primitive {
        Primitive::Text {
            at: self.baseline,
            height: style::TEXT_LARGE_MM,
            text: self.text.clone(),
            angle: 0.0,
            style: Style::new(style::TEXT, style::LAYERS[style::TEXT as usize]),
        }
    }
}

/// A section's cut line and the two labels at its ends. `labels` are in the
/// order their texts appear in `primitives`: start, then end.
pub struct SectionLineDrawing {
    pub primitives: Vec<Primitive>,
    pub labels: Vec<SectionLineLabel>,
}

/// The letter at one end of a section line with its mark: the second end, the
/// lower one of a vertical line or the right one of a horizontal line, takes a
/// plain apostrophe.
pub fn section_end_text(letter: &str, orientation: LineOrientation, end: LineEnd) -> String {
    let second = match orientation {
        LineOrientation::Vertical => end == LineEnd::Start,
        LineOrientation::Horizontal => end == LineEnd::End,
    };
    marked_letter(letter, second)
}

fn marked_letter(letter: &str, second: bool) -> String {
    if second {
        format!("{letter}'")
    } else {
        letter.to_string()
    }
}

fn section_title_text(letter: &str) -> String {
    format!("{letter}-{}", marked_letter(letter, true))
}

/// The arrow direction and the away-from-middle direction of one line end.
fn label_axes(from: Side, orientation: LineOrientation, end: LineEnd) -> ([f64; 2], [f64; 2]) {
    let [dir_x, dir_y] = from.sheet_vector();
    let ahead = [-dir_x, -dir_y];
    let axis = 1 - orientation.position_axis();
    let mut along = [0.0, 0.0];
    along[axis] = 1.0;
    let out = match end {
        LineEnd::Start => [-along[0], -along[1]],
        LineEnd::End => along,
    };
    (ahead, out)
}

/// Where a label's text box is centred from the tip at its end. Absent place
/// keeps the box 6 mm ahead of the tip and 4 mm out along the line.
fn section_label_centre(
    tip: [f64; 2],
    text: &str,
    orientation: LineOrientation,
    end: LineEnd,
    from: Side,
    place: Option<SectionLabelPlace>,
) -> [f64; 2] {
    let (ahead, out) = label_axes(from, orientation, end);
    let width = export_2d::text::width(text, style::TEXT_LARGE_MM);
    let height = style::TEXT_LARGE_MM;
    let (out_mm, ahead_mm) = match place {
        Some(place) => (place.out, place.ahead),
        None => {
            let ahead_extent = if ahead[0] != 0.0 { width } else { height };
            let out_extent = if out[0] != 0.0 { width } else { height };
            (
                SECTION_LABEL_OUT_MM + out_extent * 0.5,
                SECTION_LABEL_AHEAD_MM + ahead_extent * 0.5,
            )
        }
    };
    [
        tip[0] + out[0] * out_mm + ahead[0] * ahead_mm,
        tip[1] + out[1] * out_mm + ahead[1] * ahead_mm,
    ]
}

/// The parent's section line for one section: thick end strokes, a chain-thin
/// middle, arrows at both ends in the viewing direction, and the label at each
/// arrow.
pub fn section_line_primitives(
    letter: &str,
    line: DrawnLine,
    from: Side,
    parent: &Placement,
    places: Option<SectionLineLabels>,
) -> SectionLineDrawing {
    let [a, b] = line.segment(parent);
    let across = 1 - line.orientation.position_axis();
    let thick = Style::new(style::VISIBLE, style::LAYERS[style::VISIBLE as usize]);
    let thin = Style::new(style::CENTER, style::LAYERS[style::CENTER as usize]);
    let mut primitives = vec![Primitive::Line { a, b, style: thin }];
    // The two end strokes are the thick, "cut here" part of ISO 128-40 type J.
    let end_len = 6.0_f64.min((b[across] - a[across]) * 0.2);
    for (end, sign) in [(a, 1.0), (b, -1.0)] {
        let mut inner = end;
        inner[across] += sign * end_len;
        primitives.push(Primitive::Line {
            a: end,
            b: inner,
            style: thick.clone(),
        });
    }
    // The arrows point the way the viewer looks: away from the viewer's side.
    let [dir_x, dir_y] = from.sheet_vector();
    let direction = [-dir_x, -dir_y];
    let arrow = style::arrow_head();
    let mut labels = Vec::with_capacity(2);
    for (tip, end) in [(a, LineEnd::Start), (b, LineEnd::End)] {
        let base = [
            tip[0] - direction[0] * arrow.length_mm,
            tip[1] - direction[1] * arrow.length_mm,
        ];
        let normal = [-direction[1], direction[0]];
        let left = [
            base[0] + normal[0] * arrow.half_width_mm,
            base[1] + normal[1] * arrow.half_width_mm,
        ];
        let right = [
            base[0] - normal[0] * arrow.half_width_mm,
            base[1] - normal[1] * arrow.half_width_mm,
        ];
        primitives.push(Primitive::LwPolyline {
            points: vec![tip, left, right],
            closed: true,
            style: Style::new(style::DIM, style::LAYERS[style::DIM as usize]),
        });
        let text = section_end_text(letter, line.orientation, end);
        let place = places.and_then(|labels| match end {
            LineEnd::Start => labels.start,
            LineEnd::End => labels.end,
        });
        let centre = section_label_centre(tip, &text, line.orientation, end, from, place);
        let width = export_2d::text::width(&text, style::TEXT_LARGE_MM);
        let baseline = [
            centre[0] - width * 0.5,
            centre[1] - style::TEXT_LARGE_MM * 0.5,
        ];
        let label = SectionLineLabel {
            end,
            text,
            centre,
            baseline,
        };
        primitives.push(label.primitive());
        labels.push(label);
    }
    SectionLineDrawing { primitives, labels }
}

/// The parent's circle of a detail: thin, at the authored centre and radius,
/// both in model units.
pub fn detail_circle_primitive(detail: &DetailViewDef, parent: &Placement) -> Primitive {
    Primitive::Circle {
        centre: parent.model_to_sheet(detail.center),
        radius: detail.radius * parent.scale,
        style: Style::new(style::THIN, style::LAYERS[style::THIN as usize]),
    }
}

/// The detail's label beside that circle: where it was dragged, or just outside
/// the circle's upper right.
pub fn detail_circle_label(letter: &str, detail: &DetailViewDef, parent: &Placement) -> ViewLabel {
    let middle = parent.model_to_sheet(detail.center);
    let radius = detail.radius * parent.scale;
    let [dx, dy] = match detail.circle_label {
        Some(CircleLabelPlace { angle, gap }) => {
            // A label inside would come out on the other side of a circle that
            // shrinks below its gap.
            let reach = (radius + gap).max(0.0);
            let (sin, cos) = angle.to_radians().sin_cos();
            [reach * cos, reach * sin]
        }
        None => {
            let width = export_2d::text::width(letter, VIEW_LABEL_HEIGHT_MM);
            [
                radius + 2.0 + width * 0.5,
                radius * 0.5 + VIEW_LABEL_HEIGHT_MM * 0.5,
            ]
        }
    };
    ViewLabel {
        text: letter.to_string(),
        centre: [middle[0] + dx, middle[1] + dy],
    }
}

/// The text beside a view: `Gearbox 1 (1:2)` for a base view, `A-A'` for a
/// section, `B (5:1)` for a detail. A projected view has none, it shares its
/// base view's name and scale.
fn view_label_text(doc: &DrawingDoc, id: &str) -> Option<String> {
    match doc.feature(id)? {
        DrawingFeature::BaseView { label, .. } => {
            let name = match label {
                Some(name) => name.clone(),
                None => sentence(doc.label_for(id)),
            };
            Some(format!("{name} ({})", scale_text(view_ratio(doc, id))))
        }
        DrawingFeature::SectionView { .. } => {
            let letter = doc.view_letter(id)?;
            Some(section_title_text(&letter))
        }
        DrawingFeature::DetailView { detail_view, .. } => {
            let letter = doc.view_letter(id)?;
            Some(format!("{letter} ({})", scale_text(detail_view.scale)))
        }
        _ => None,
    }
}

/// A view's title, or the label beside a detail's circle: its text and the sheet
/// point the text is centred on.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ViewLabel {
    pub text: String,
    pub centre: [f64; 2],
}

const VIEW_LABEL_HEIGHT_MM: f64 = style::TEXT_LARGE_MM;
const VIEW_LABEL_GAP_MM: f64 = 6.0;

/// The label of a base, section or detail view: above the view's picture, or
/// where the title of a base, section or detail view was dragged.
pub fn view_label(doc: &DrawingDoc, placement: &Placement) -> Option<ViewLabel> {
    let text = view_label_text(doc, &placement.id)?;
    let feature = doc.feature(&placement.id)?;
    let dragged = match feature {
        DrawingFeature::BaseView { base_view, .. } => base_view.label_offset,
        DrawingFeature::SectionView { section_view, .. } => section_view.label_offset,
        DrawingFeature::DetailView { detail_view, .. } => detail_view.label_offset,
        _ => None,
    };
    // A moved section title stays measured from the section's place, which the
    // document derives without a projection, rather than from a picture whose
    // box may have been trimmed by its ends. The default keeps today's place
    // above the picture.
    let anchor = match feature {
        DrawingFeature::SectionView { .. } if dragged.is_some() => {
            doc.view_position(&placement.id).unwrap_or(placement.at)
        }
        _ => placement.at,
    };
    // `at` is the picture's centre, so the box half-height reaches its top
    // whatever the projection's box centre is.
    let [dx, dy] = dragged.unwrap_or_else(|| {
        let half_height = placement.box_size[1] * placement.scale * 0.5;
        [
            0.0,
            half_height + VIEW_LABEL_GAP_MM + VIEW_LABEL_HEIGHT_MM * 0.5,
        ]
    });
    Some(ViewLabel {
        text,
        centre: [anchor[0] + dx, anchor[1] + dy],
    })
}

impl ViewLabel {
    /// Centred with the base-14 metrics, so a short `A-A'` and a long name both
    /// sit over the view rather than over a fixed offset.
    pub fn primitive(&self, pick: Option<String>) -> Primitive {
        Primitive::Text {
            at: self.baseline(),
            height: VIEW_LABEL_HEIGHT_MM,
            text: self.text.clone(),
            angle: 0.0,
            style: Style::new(style::TEXT, style::LAYERS[style::TEXT as usize]).with_pick(pick),
        }
    }

    fn baseline(&self) -> [f64; 2] {
        let width = export_2d::text::width(&self.text, VIEW_LABEL_HEIGHT_MM);
        [
            self.centre[0] - width * 0.5,
            self.centre[1] - VIEW_LABEL_HEIGHT_MM * 0.5,
        ]
    }

    /// What a drag can take hold of: the words alone.
    pub(crate) fn grab_shapes(&self) -> GrabShapes {
        GrabShapes {
            text: TextBox::level(self.baseline(), &self.text, VIEW_LABEL_HEIGHT_MM),
            points: Vec::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::doc::features::{HlrAlgo, SourceKind, SourceRef};
    use crate::layout::Placement;
    use crate::projection::{RegionCurve, RegionLoop};
    use crate::style::LineOptions;

    fn placement() -> Placement {
        Placement {
            id: "v1".to_string(),
            projection_view: "v1".to_string(),
            sheet: "s1".to_string(),
            source: SourceRef {
                doc_id: "part-demo".to_string(),
                kind: SourceKind::Part,
            },
            frame: crate::frames::ViewFrame::named(crate::doc::features::NamedView::Front),
            at: [5.0, 10.0],
            scale: 1.0,
            box_centre: [5.0, 10.0],
            box_size: [10.0, 20.0],
            origin_on_sheet: [0.0, 0.0],
            options: LineOptions::default(),
            algo: HlrAlgo::Exact,
            bodies: None,
            instances: None,
        }
    }

    fn rectangle(x0: f64, y0: f64, x1: f64, y1: f64) -> RegionLoop {
        let corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
        let curves = (0..4)
            .map(|index| RegionCurve {
                curve: Curve2d::Line {
                    p0: corners[index],
                    p1: corners[(index + 1) % 4],
                },
                face: Some(0),
            })
            .collect();
        RegionLoop {
            outer: true,
            curves,
        }
    }

    fn hole(x0: f64, y0: f64, x1: f64, y1: f64) -> RegionLoop {
        let mut loop_ = rectangle(x0, y0, x1, y1);
        loop_.outer = false;
        loop_
    }

    fn region(body: u32, loops: Vec<RegionLoop>) -> Region {
        Region { body, loops }
    }

    fn line_of(primitive: &Primitive) -> ([f64; 2], [f64; 2]) {
        match primitive {
            Primitive::Line { a, b, .. } => (*a, *b),
            other => panic!("expected a hatch line, got {other:?}"),
        }
    }

    fn inside_hole(point: [f64; 2]) -> bool {
        point[0] > 2.0 && point[0] < 4.0 && point[1] > 5.0 && point[1] < 7.0
    }

    fn length(primitives: &[Primitive]) -> f64 {
        primitives
            .iter()
            .map(|primitive| {
                let (a, b) = line_of(primitive);
                distance(a, b)
            })
            .sum()
    }

    /// The hatch of regions whose outlines are all closed.
    fn hatched(regions: &[Region]) -> Vec<Primitive> {
        let (out, open) = hatch(regions, &placement(), 1.0);
        assert_eq!(open, 0, "every outline closes");
        out
    }

    /// The real cut of an L, a U and a ring, at one millimetre per unit.
    fn profiles() -> Projection {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/section-profiles-section.dvp"
        );
        crate::projection::decode(&std::fs::read(path).expect("the fixture")).expect("decodes")
    }

    /// Whether a model point is inside the material of profile `body`, grown by
    /// a hair so a hatch line's own ends count.
    fn in_material(body: u32, [x, y]: [f64; 2]) -> bool {
        // The sampled arcs are chords, so a span may end a little off the curve.
        const HAIR: f64 = 0.2;
        let within = |x0: f64, y0: f64, x1: f64, y1: f64| {
            x > x0 - HAIR && x < x1 + HAIR && y > y0 - HAIR && y < y1 + HAIR
        };
        match body {
            0 => {
                let rounded = x < 12.0 && y < 12.0;
                let fillet =
                    within(18.0, 18.0, 27.0, 27.0) && distance([x, y], [27.0, 27.0]) > 9.0 - HAIR;
                let bars = within(0.0, 0.0, 60.0, 18.0) || within(0.0, 0.0, 18.0, 60.0);
                (bars && (!rounded || distance([x, y], [12.0, 12.0]) < 12.0 + HAIR)) || fillet
            }
            1 => {
                within(90.0, 0.0, 150.0, 15.0)
                    || within(90.0, 0.0, 105.0, 60.0)
                    || within(135.0, 0.0, 150.0, 60.0)
            }
            _ => {
                let r = distance([x, y], [210.0, 30.0]);
                r > 15.0 - HAIR && r < 30.0 + HAIR
            }
        }
    }

    #[test]
    fn a_real_l_u_and_ring_are_filled_to_their_area_and_no_further() {
        use std::f64::consts::PI;
        let corner = 1.0 - PI / 4.0;
        let areas = [
            60.0 * 18.0 + 18.0 * 42.0 - corner * 144.0 + corner * 81.0,
            60.0 * 15.0 + 2.0 * 45.0 * 15.0,
            PI * (900.0 - 225.0),
        ];
        let projection = profiles();
        assert_eq!(projection.regions.len(), 3);
        for region in &projection.regions {
            let lines = hatched(std::slice::from_ref(region));
            let (_, spacing) = HATCH_PATTERNS[region.body as usize];
            let want = areas[region.body as usize] / spacing;
            let got = length(&lines);
            assert!(
                (got - want).abs() <= 0.02 * want,
                "body {}: {got} mm of hatch, {want} expected",
                region.body
            );
            for line in &lines {
                let (a, b) = line_of(line);
                for step in 0..=100 {
                    let t = step as f64 / 100.0;
                    // This placement puts the model origin on the sheet's.
                    let point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
                    assert!(
                        in_material(region.body, point),
                        "body {}: the hatch leaves the material at {point:?}",
                        region.body
                    );
                }
            }
        }
    }

    #[test]
    fn a_half_disc_is_filled_whichever_way_its_arc_is_walked() {
        let half = |p0: [f64; 2], p1: [f64; 2]| {
            let arc = RegionCurve {
                curve: Curve2d::Arc {
                    center: [0.0, 0.0],
                    radius: 60.0,
                    angle_start: 0.0,
                    angle_end: std::f64::consts::PI,
                },
                face: Some(0),
            };
            let line = RegionCurve {
                curve: Curve2d::Line { p0, p1 },
                face: Some(0),
            };
            [vec![arc.clone(), line.clone()], vec![line, arc]]
        };
        let want = std::f64::consts::PI * 1800.0 / 2.5;
        // The upper half disc, its arc met at its start and then at its end.
        let along = half([-60.0, 0.0], [60.0, 0.0]);
        let against = half([60.0, 0.0], [-60.0, 0.0]);
        for curves in along.into_iter().chain(against) {
            let lines = hatched(&[region(
                0,
                vec![RegionLoop {
                    outer: true,
                    curves,
                }],
            )]);
            let got = length(&lines);
            assert!((got - want).abs() <= 0.02 * want, "{got} against {want}");
        }
    }

    #[test]
    fn an_open_outline_gets_no_hatch_and_is_counted() {
        let mut open = rectangle(0.0, 0.0, 10.0, 20.0);
        open.curves.remove(2);
        let closed = region(1, vec![rectangle(20.0, 0.0, 30.0, 20.0)]);
        let (lines, count) = hatch(&[region(0, vec![open]), closed.clone()], &placement(), 1.0);
        assert_eq!(count, 1);
        assert_eq!(lines.len(), hatched(&[closed]).len(), "the other one fills");
        // An open hole leaves the whole region open: its outer loop alone would
        // fill the hole.
        let mut open_hole = hole(2.0, 5.0, 4.0, 7.0);
        open_hole.curves.pop();
        let (lines, count) = hatch(
            &[region(0, vec![rectangle(0.0, 0.0, 10.0, 20.0), open_hole])],
            &placement(),
            1.0,
        );
        assert!(lines.is_empty());
        assert_eq!(count, 1);
    }

    #[test]
    fn an_enlarged_outline_still_closes_and_the_hatch_still_reaches_it() {
        let mut gapped = rectangle(0.0, 0.0, 10.0, 20.0);
        if let Curve2d::Line { p1, .. } = &mut gapped.curves[0].curve {
            p1[0] -= 0.03;
        }
        let mut enlarged = placement();
        enlarged.scale = 20.0;
        let (_, open) = hatch(&[region(0, vec![gapped])], &enlarged, 1.0);
        assert_eq!(open, 0);

        let disc = RegionLoop {
            outer: true,
            curves: vec![RegionCurve {
                curve: Curve2d::Arc {
                    center: [0.0, 0.0],
                    radius: 25.0,
                    angle_start: 0.0,
                    angle_end: std::f64::consts::TAU,
                },
                face: Some(0),
            }],
        };
        let (lines, _) = hatch(&[region(0, vec![disc])], &enlarged, 1.0);
        let centre = enlarged.model_to_sheet([0.0, 0.0]);
        for line in &lines {
            let (a, b) = line_of(line);
            for end in [a, b] {
                let short = 500.0 - distance(end, centre);
                assert!(short <= CHORD_ERROR_MM, "{short} mm short of the edge");
            }
        }
    }

    #[test]
    fn a_detail_makes_only_the_hatch_lines_that_reach_its_circle() {
        let regions = [
            region(
                0,
                vec![
                    rectangle(-500.0, -300.0, 500.0, 300.0),
                    hole(2.0, 5.0, 4.0, 7.0),
                ],
            ),
            // Away from the circle: its lines are not missing, they are elsewhere.
            region(1, vec![rectangle(600.0, 0.0, 640.0, 40.0)]),
            // Between two lines, so it has only the one through its middle.
            region(3, vec![rectangle(4.0, 11.0, 4.02, 11.01)]),
        ];
        let mut whole = placement();
        whole.scale = 20.0;
        let mut detail = whole.clone();
        detail.id = "d1".to_string();
        detail.box_size = [8.0, 8.0];
        let (centre, radius) = (detail.at, 4.0 * detail.scale);

        // How far the line a hatch piece lies on passes from the circle's middle.
        let off = |line: &Primitive| {
            let (a, b) = line_of(line);
            let across = (b[0] - a[0]) * (centre[1] - a[1]) - (b[1] - a[1]) * (centre[0] - a[0]);
            across.abs() / distance(a, b)
        };
        let (all, _) = hatch(&regions, &whole, 1.0);
        let (made, open) = hatch(&regions, &detail, 1.0);
        let wanted: Vec<Primitive> = all.iter().filter(|l| off(l) <= radius).cloned().collect();
        assert_eq!(open, 0);
        assert_eq!(made, wanted);
        assert!(
            made.len() < all.len() / 10,
            "{} of {}",
            made.len(),
            all.len()
        );
        // Body 3's lines fall to the right, body 0's rise.
        let falls = |line: &&Primitive| {
            let (a, b) = line_of(line);
            (b[0] - a[0]) * (b[1] - a[1]) < 0.0
        };
        assert_eq!(
            made.iter().filter(falls).count(),
            1,
            "the thin piece's line"
        );
    }

    #[test]
    fn a_region_between_two_lines_gets_one_through_its_middle() {
        // At 45 degrees the lines cross the x axis at multiples of 2.5 * sqrt(2).
        let lines = hatched(&[region(0, vec![rectangle(1.0, 0.0, 2.0, 0.5)])]);
        assert_eq!(lines.len(), 1);
        let (a, b) = line_of(&lines[0]);
        assert!(((a[0] + b[0]) * 0.5 - 1.5).abs() < 1e-9);
        assert!(((a[1] + b[1]) * 0.5 - 0.25).abs() < 1e-9);
    }

    #[test]
    fn a_ten_by_twenty_region_has_the_expected_line_count_at_2_5_mm() {
        let out = hatched(&[region(0, vec![rectangle(0.0, 0.0, 10.0, 20.0)])]);
        assert_eq!(out.len(), 8, "10 x 20 at 45 degrees, 2.5 mm apart");
        for primitive in &out {
            let (a, b) = line_of(primitive);
            let dx = b[0] - a[0];
            let dy = b[1] - a[1];
            assert!(
                (dx.abs() - dy.abs()).abs() <= 1e-9,
                "a 45 degree hatch line"
            );
        }
    }

    #[test]
    fn a_hole_leaves_its_interior_empty() {
        let with_hole = hatched(&[region(
            0,
            vec![rectangle(0.0, 0.0, 10.0, 20.0), hole(2.0, 5.0, 4.0, 7.0)],
        )]);
        let solid = hatched(&[region(0, vec![rectangle(0.0, 0.0, 10.0, 20.0)])]);
        assert!(
            length(&with_hole) < length(&solid) - 1.0,
            "the hole removes hatch length"
        );
        for primitive in &with_hole {
            let (a, b) = line_of(primitive);
            for step in 0..=20 {
                let t = step as f64 / 20.0;
                let point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
                assert!(
                    !inside_hole(point),
                    "a hatch line crosses the hole at {point:?}"
                );
            }
        }
    }

    #[test]
    fn bodies_alternate_direction_then_spacing_and_start_over_after_six() {
        let of = |body: u32| hatched(&[region(body, vec![rectangle(0.0, 0.0, 40.0, 40.0)])]);
        // The direction of a body's lines and the distance between them.
        let pattern = |body: u32| {
            let lines = of(body);
            let (a, b) = line_of(&lines[0]);
            let rising = (b[1] - a[1]) * (b[0] - a[0]) > 0.0;
            let offset = |line: &Primitive| {
                let (a, _) = line_of(line);
                (if rising { a[1] - a[0] } else { a[1] + a[0] }) / std::f64::consts::SQRT_2
            };
            let spacing = (offset(&lines[1]) - offset(&lines[0])).abs();
            (rising, (spacing * 1e6).round() / 1e6)
        };
        let patterns: Vec<(bool, f64)> = (0..6).map(pattern).collect();
        assert_eq!(
            patterns,
            [
                (true, 2.5),
                (false, 2.5),
                (true, 4.0),
                (false, 4.0),
                (true, 1.5),
                (false, 1.5)
            ]
        );
        for body in 0..6 {
            assert_eq!(of(body), of(body + 6), "body {body} and {}", body + 6);
        }
        assert_eq!(pattern(20), patterns[2], "body 20 is hatched like body 2");
    }

    #[test]
    fn the_parent_line_spans_the_box_and_carries_arrows_and_letters() {
        let placement = placement();
        let line = DrawnLine {
            orientation: LineOrientation::Vertical,
            coordinate: 5.0,
            ends: None,
        };
        let out = section_line_primitives("A", line, Side::Right, &placement, None).primitives;
        let lines: Vec<([f64; 2], [f64; 2])> = out
            .iter()
            .filter_map(|primitive| match primitive {
                Primitive::Line { a, b, .. } => Some((*a, *b)),
                _ => None,
            })
            .collect();
        assert!(lines.len() >= 3, "a chain line with two thick ends");
        assert!(lines.iter().any(|(a, b)| a[0] == 5.0 && b[0] == 5.0));
        assert!(out
            .iter()
            .any(|primitive| matches!(primitive, Primitive::Text { text, .. } if text == "A")));
        assert!(out
            .iter()
            .any(|primitive| matches!(primitive, Primitive::LwPolyline { .. })));
    }
}
