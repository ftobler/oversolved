//! The neutral 2D primitive list every export writer consumes.
//!
//! The list knows nothing of drawings or sheet metal: a primitive carries its
//! geometry, a style id, the layer it belongs on and an optional opaque pick id
//! (the sheet series uses folded-edge UUIDs). The DXF, SVG and PDF writers live
//! here; each consumes the same list and style table.
//!
//! Layers are named by the caller. The sheet flat export uses `OUTLINE`,
//! `HOLES`, `BEND_UP`, `BEND_DOWN`, `BEND_CENTRE`, `FORMS`, `RIPS` and `NOTES`.

pub mod dxf;
pub mod pdf;
pub mod style;
pub mod svg;
pub mod text;

pub type P2 = [f64; 2];

/// The document unit the geometry is stated in. It reaches the DXF header as
/// `$INSUNITS`; nothing is scaled by the writer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unit {
    Millimetre,
    Inch,
}

impl Unit {
    /// The DXF `$INSUNITS` code: 4 is millimetres, 1 is inches.
    pub fn insunits(self) -> u16 {
        match self {
            Unit::Millimetre => 4,
            Unit::Inch => 1,
        }
    }
}

/// The presentation half of a primitive: the style it belongs to, the layer it
/// is written on, and the opaque pick id a pick path may store.
#[derive(Clone, Debug, PartialEq)]
pub struct Style {
    pub id: u32,
    pub layer: String,
    pub pick: Option<String>,
    /// Replaces the ink for the stroke, the fill and the text alike; absent
    /// prints in the ink. Only the export writers read it: the interactive SVG
    /// leaves every colour to the canvas theme.
    pub colour: Option<style::Colour>,
}

impl Style {
    pub fn new(id: u32, layer: impl Into<String>) -> Style {
        Style {
            id,
            layer: layer.into(),
            pick: None,
            colour: None,
        }
    }

    pub fn with_pick(mut self, pick: Option<String>) -> Style {
        self.pick = pick;
        self
    }

    pub fn with_colour(mut self, colour: Option<style::Colour>) -> Style {
        self.colour = colour;
        self
    }
}

/// One 2D primitive. A spline carries the fit spline's Bezier-chain poles and
/// its chord knots (one per fit point); `dxf` expands them into a clamped cubic
/// B-spline knot vector, so callers never spell DXF multiplicities.
#[derive(Clone, Debug, PartialEq)]
pub enum Primitive {
    Line {
        a: P2,
        b: P2,
        style: Style,
    },
    Arc {
        centre: P2,
        radius: f64,
        start_angle: f64,
        end_angle: f64,
        /// The sweep direction; `false` writes the same geometric arc in DXF's
        /// always-counter-clockwise form.
        ccw: bool,
        style: Style,
    },
    Circle {
        centre: P2,
        radius: f64,
        style: Style,
    },
    /// One elliptical arc: `a` along the axis turned `rotation` radians
    /// counter-clockwise from +x, `b` across it, drawn from `start_angle` to
    /// `end_angle` in the same counter-clockwise parametric direction.
    EllipseArc {
        centre: P2,
        a: f64,
        b: f64,
        rotation: f64,
        start_angle: f64,
        end_angle: f64,
        style: Style,
    },
    LwPolyline {
        points: Vec<P2>,
        closed: bool,
        style: Style,
    },
    Spline {
        poles: Vec<P2>,
        /// Chord parameters, one per fit point (the `geom-core` representation).
        knots: Vec<f64>,
        style: Style,
    },
    Text {
        at: P2,
        height: f64,
        text: String,
        /// Baseline rotation in sheet radians, counter-clockwise positive. A
        /// drawing's aligned dimension text uses it; notes leave it zero.
        angle: f64,
        style: Style,
    },
}

impl Primitive {
    /// Whether a style's fill applies: only a closed shape encloses an area.
    /// An arc never does, a full sweep included.
    pub fn takes_fill(&self) -> bool {
        matches!(
            self,
            Primitive::Circle { .. } | Primitive::LwPolyline { closed: true, .. }
        )
    }

    pub fn style(&self) -> &Style {
        match self {
            Primitive::Line { style, .. }
            | Primitive::Arc { style, .. }
            | Primitive::Circle { style, .. }
            | Primitive::EllipseArc { style, .. }
            | Primitive::LwPolyline { style, .. }
            | Primitive::Spline { style, .. }
            | Primitive::Text { style, .. } => style,
        }
    }

    pub fn style_mut(&mut self) -> &mut Style {
        match self {
            Primitive::Line { style, .. }
            | Primitive::Arc { style, .. }
            | Primitive::Circle { style, .. }
            | Primitive::EllipseArc { style, .. }
            | Primitive::LwPolyline { style, .. }
            | Primitive::Spline { style, .. }
            | Primitive::Text { style, .. } => style,
        }
    }
}

/// One drawing ready to write: its unit and primitives in order. Order is
/// preserved so the golden files are stable and the reader sees the outline
/// before the annotations.
#[derive(Clone, Debug, PartialEq)]
pub struct Drawing {
    pub unit: Unit,
    pub primitives: Vec<Primitive>,
    /// An explicit layer table, in order. Empty means "the layers the
    /// primitives use, in first-use order"; a caller that wants a fixed layer
    /// set (the sheet flat) states it.
    pub layer_names: Vec<String>,
    /// The style table the primitives' style ids resolve through. The DXF
    /// writer reads each layer's linetype and lineweight here and uses a filled
    /// style to write an arrowhead as `SOLID`; absent means a continuous layer
    /// with a default hairline.
    pub styles: Option<crate::style::StyleTable>,
    /// The paper size in millimetres, `[width, height]` in the drawn
    /// orientation. The DXF writer uses it for the VPORT window and the
    /// LAYOUT paper extents; absent means the A3 landscape default, which
    /// keeps the sheet-metal flat and other callers that state no size
    /// byte-identical to the historical writer.
    pub paper: Option<[f64; 2]>,
}

impl Drawing {
    pub fn new(unit: Unit, primitives: Vec<Primitive>) -> Drawing {
        Drawing {
            unit,
            primitives,
            layer_names: Vec::new(),
            styles: None,
            paper: None,
        }
    }

    /// A drawing whose layer table is the given list, even for a layer no
    /// primitive uses yet.
    pub fn with_layers(
        unit: Unit,
        primitives: Vec<Primitive>,
        layer_names: impl IntoIterator<Item = impl Into<String>>,
    ) -> Drawing {
        Drawing {
            unit,
            primitives,
            layer_names: layer_names.into_iter().map(Into::into).collect(),
            styles: None,
            paper: None,
        }
    }

    /// Attach the style table the primitives' ids were built from.
    pub fn with_styles(mut self, styles: crate::style::StyleTable) -> Drawing {
        self.styles = Some(styles);
        self
    }

    /// State the paper size, `[width, height]` in millimetres in the drawn
    /// orientation. A non-positive or non-finite pair is treated as absent.
    pub fn with_paper(mut self, paper: [f64; 2]) -> Drawing {
        self.paper = Some(paper);
        self
    }

    /// The layer names in table order.
    pub fn layers(&self) -> Vec<&str> {
        if !self.layer_names.is_empty() {
            return self.layer_names.iter().map(String::as_str).collect();
        }
        let mut seen: Vec<&str> = Vec::new();
        for primitive in &self.primitives {
            let layer = primitive.style().layer.as_str();
            if !seen.contains(&layer) {
                seen.push(layer);
            }
        }
        seen
    }
}
