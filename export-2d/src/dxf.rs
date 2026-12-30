//! AC1015 (R2000) DXF writer.
//!
//! R2000 from the first line, never R12: SPLINE, ELLIPSE and LWPOLYLINE only
//! exist from R2000 on, and the sheet metal flat needs SPLINE for a sampled
//! contour. The writer is pure: a `Drawing` in, UTF-8 DXF text out.
//!
//! The section list is the AC1015 reference's minimal reader set: HEADER,
//! CLASSES, TABLES (VPORT, LTYPE, LAYER, STYLE, VIEW, UCS, APPID, DIMSTYLE,
//! BLOCK_RECORD), BLOCKS, ENTITIES and OBJECTS, with unique hex handles and a
//! `$HANDSEED` past the last one. Checked against the AC1015 reference, the
//! only addition to the plan's list is an entity-level code 6 when a style's
//! dash differs from its layer's linetype: a centre mark's solid pieces share
//! the CENTER layer, which is dashed, so without the override each piece would
//! print dashed. A filled triangle, a filled quad and a filled circle's fan are
//! written as SOLID; a filled outline with more corners is a solid HATCH, since
//! SOLID holds four.
//!
//! One drawing is one file. A drawing sheet is model geometry at 1:1 paper
//! millimetres; the sheet metal flat passes its own document unit.

use std::collections::HashMap;

use crate::style::StyleDef;
use crate::{Drawing, Primitive, Style, Unit, P2};

/// The DXF text for one drawing, ASCII with the entity order preserved.
pub fn write_dxf(drawing: &Drawing) -> String {
    write_dxf_filtered(drawing, None)
}

/// The DXF text for one drawing, optionally keeping only the named layers.
///
/// The filter is a writer-level one: a caller that will read the file back
/// through a profile importer can hand it only the layer the importer accepts,
/// instead of exporting annotation entities it would refuse. A null filter
/// keeps every layer.
pub fn write_dxf_filtered(drawing: &Drawing, layers: Option<&[String]>) -> String {
    let filtered;
    let drawing = match layers {
        Some(names) => {
            filtered = restrict_layers(drawing, names);
            &filtered
        }
        None => drawing,
    };
    Writer::new(drawing).write()
}

fn restrict_layers(drawing: &Drawing, names: &[String]) -> Drawing {
    let keep = |layer: &str| names.iter().any(|name| name.eq_ignore_ascii_case(layer));
    let mut out = drawing.clone();
    out.primitives
        .retain(|primitive| keep(&primitive.style().layer));
    out.layer_names.retain(|name| keep(name));
    if let Some(styles) = &drawing.styles {
        out.styles = Some(crate::style::StyleTable::new(
            styles.defs().iter().filter(|def| keep(&def.layer)).cloned(),
        ));
    }
    out
}

struct Writer<'a> {
    drawing: &'a Drawing,
    next: u64,
    tables: String,
    blocks: String,
    entities: String,
    objects: String,
    model_record: String,
    paper_record: String,
    layer_linetype: HashMap<String, String>,
}

impl<'a> Writer<'a> {
    fn new(drawing: &'a Drawing) -> Self {
        Writer {
            drawing,
            next: 0x10,
            tables: String::new(),
            blocks: String::new(),
            entities: String::new(),
            objects: String::new(),
            model_record: String::new(),
            paper_record: String::new(),
            layer_linetype: HashMap::new(),
        }
    }

    /// The paper size in millimetres, and whether the caller stated one.
    /// The default is A3 landscape, the historical hard-coded window.
    /// A stated paper drives the VPORT and LAYOUT extents and fills the
    /// PlotSettings paper codes; the unstated default keeps those codes
    /// exactly as the historical writer wrote them.
    fn paper(&self) -> ([f64; 2], bool) {
        match self.drawing.paper {
            Some([width, height])
                if width.is_finite() && height.is_finite() && width > 0.0 && height > 0.0 =>
            {
                ([width, height], true)
            }
            _ => ([420.0, 297.0], false),
        }
    }

    fn handle(&mut self) -> String {
        let handle = format!("{:X}", self.next);
        self.next += 1;
        handle
    }

    fn write(mut self) -> String {
        self.build_tables();
        self.build_blocks();
        self.build_entities();
        self.build_objects();

        let mut out = String::new();
        out.push_str("0\nSECTION\n2\nHEADER\n");
        pair(&mut out, 9, "$ACADVER");
        pair(&mut out, 1, "AC1015");
        pair(&mut out, 9, "$HANDSEED");
        pair(&mut out, 5, &format!("{:X}", self.next));
        pair(&mut out, 9, "$INSUNITS");
        pair(&mut out, 70, &self.drawing.unit.insunits().to_string());
        // $MEASUREMENT: 1 metric, 0 imperial. $INSUNITS is the actual unit; this
        // is the drafting convention a reader falls back to.
        pair(&mut out, 9, "$MEASUREMENT");
        pair(
            &mut out,
            70,
            if self.drawing.unit == Unit::Millimetre {
                "1"
            } else {
                "0"
            },
        );
        out.push_str("0\nENDSEC\n");
        out.push_str("0\nSECTION\n2\nCLASSES\n0\nENDSEC\n");
        out.push_str(&self.tables);
        out.push_str(&self.blocks);
        out.push_str(&self.entities);
        out.push_str(&self.objects);
        out.push_str("0\nEOF\n");
        out
    }

    fn layer_names(&self) -> Vec<String> {
        let mut out = vec!["0".to_string()];
        if let Some(styles) = &self.drawing.styles {
            for layer in styles.layers() {
                push_layer(&mut out, &layer);
            }
        }
        for layer in self.drawing.layers() {
            push_layer(&mut out, layer);
        }
        out
    }

    fn layer_style(&self, layer: &str) -> StyleDef {
        if let Some(styles) = &self.drawing.styles {
            let mut fallback = None;
            for def in styles.defs() {
                if !def.layer.eq_ignore_ascii_case(layer) {
                    continue;
                }
                if def.dash.is_some() {
                    return def.clone();
                }
                if fallback.is_none() {
                    fallback = Some(def.clone());
                }
            }
            if let Some(def) = fallback {
                return def;
            }
        }
        StyleDef::new(0, 0.25, layer)
    }

    fn dashed_linetypes(&self) -> Vec<(String, Vec<f64>)> {
        let mut out: Vec<(String, Vec<f64>)> = Vec::new();
        if let Some(styles) = &self.drawing.styles {
            for def in styles.defs() {
                let Some(dash) = &def.dash else {
                    continue;
                };
                let name = linetype_name(def).to_string();
                if !out.iter().any(|(known, _)| known == &name) {
                    out.push((name, dash.clone()));
                }
            }
        }
        // DASHED first, then CENTER, so the table order is stable even when a
        // caller declared its styles the other way round.
        out.sort_by_key(|(name, _)| match name.as_str() {
            "DASHED" => 0,
            "CENTER" => 1,
            _ => 2,
        });
        out
    }

    fn build_tables(&mut self) {
        let mut out = String::from("0\nSECTION\n2\nTABLES\n");
        let layers = self.layer_names();
        let linetypes = self.dashed_linetypes();

        // VPORT: one *Active viewport, centred on the paper and sized to
        // it. The model itself is 1:1 paper millimetres, which is what a
        // drawing's DXF consumer reads.
        let (paper, explicit_paper) = self.paper();
        let vport_table = self.table(&mut out, "VPORT", 1, false);
        self.record(&mut out, "VPORT", &vport_table, "AcDbViewportTableRecord");
        pair(&mut out, 2, "*Active");
        pair(&mut out, 70, "0");
        pair(&mut out, 10, "0");
        pair(&mut out, 20, "0");
        pair(&mut out, 11, "1");
        pair(&mut out, 21, "1");
        if explicit_paper {
            pair(&mut out, 12, &number(paper[0] / 2.0));
            pair(&mut out, 22, &number(paper[1] / 2.0));
        } else {
            pair(&mut out, 12, "210");
            pair(&mut out, 22, "148.5");
        }
        pair(&mut out, 13, "0");
        pair(&mut out, 23, "0");
        pair(&mut out, 14, "10");
        pair(&mut out, 24, "10");
        pair(&mut out, 15, "10");
        pair(&mut out, 25, "10");
        pair(&mut out, 16, "0");
        pair(&mut out, 26, "0");
        pair(&mut out, 36, "1");
        pair(&mut out, 17, "0");
        pair(&mut out, 27, "0");
        pair(&mut out, 37, "0");
        if explicit_paper {
            pair(&mut out, 40, &number(paper[1]));
            pair(&mut out, 41, &number(paper[0] / paper[1]));
        } else {
            pair(&mut out, 40, "297");
            pair(&mut out, 41, "1.414141414141414");
        }
        pair(&mut out, 42, "50");
        pair(&mut out, 43, "0");
        pair(&mut out, 44, "0");
        pair(&mut out, 50, "0");
        pair(&mut out, 51, "0");
        pair(&mut out, 71, "0");
        pair(&mut out, 72, "100");
        pair(&mut out, 73, "1");
        pair(&mut out, 74, "3");
        pair(&mut out, 75, "0");
        pair(&mut out, 76, "0");
        pair(&mut out, 77, "0");
        pair(&mut out, 78, "0");
        pair(&mut out, 281, "0");
        out.push_str("0\nENDTAB\n");

        let count = 3 + linetypes.len();
        let ltype_table = self.table(&mut out, "LTYPE", count, false);
        for name in ["ByBlock", "ByLayer", "Continuous"] {
            self.write_linetype(&mut out, &ltype_table, name, &[]);
        }
        for (name, dash) in &linetypes {
            self.write_linetype(&mut out, &ltype_table, name, dash);
        }
        out.push_str("0\nENDTAB\n");

        let layer_table = self.table(&mut out, "LAYER", layers.len(), false);
        for layer in &layers {
            let def = self.layer_style(layer);
            let linetype = linetype_name(&def).to_string();
            self.layer_linetype.insert(layer.clone(), linetype.clone());
            self.record(&mut out, "LAYER", &layer_table, "AcDbLayerTableRecord");
            pair(&mut out, 2, layer);
            // Flags 0 (not frozen, not locked) and colour 7 (white on a dark
            // sheet, black on paper). The layer names carry the meaning.
            pair(&mut out, 70, "0");
            pair(&mut out, 62, "7");
            pair(&mut out, 6, &linetype);
            pair(&mut out, 370, &lineweight(def.width_mm));
        }
        out.push_str("0\nENDTAB\n");

        let style_table = self.table(&mut out, "STYLE", 1, false);
        self.record(&mut out, "STYLE", &style_table, "AcDbTextStyleTableRecord");
        pair(&mut out, 2, "Standard");
        pair(&mut out, 70, "0");
        pair(&mut out, 40, "0");
        pair(&mut out, 41, "1");
        pair(&mut out, 50, "0");
        pair(&mut out, 71, "0");
        pair(&mut out, 42, "2.5");
        // The shape font, not a TrueType file: no font is embedded or fetched.
        pair(&mut out, 3, "txt");
        pair(&mut out, 4, "");
        out.push_str("0\nENDTAB\n");

        self.table(&mut out, "VIEW", 0, false);
        out.push_str("0\nENDTAB\n");
        self.table(&mut out, "UCS", 0, false);
        out.push_str("0\nENDTAB\n");

        let appid_table = self.table(&mut out, "APPID", 1, false);
        self.record(&mut out, "APPID", &appid_table, "AcDbRegAppTableRecord");
        pair(&mut out, 2, "ACAD");
        pair(&mut out, 70, "0");
        out.push_str("0\nENDTAB\n");

        let dimstyle_table = self.table(&mut out, "DIMSTYLE", 1, true);
        // DIMSTYLE records carry their handle on code 105, unlike every other
        // symbol table record (DXF reference, DIMSTYLE table).
        let dimstyle_handle = self.handle();
        out.push_str(&format!(
            "0\nDIMSTYLE\n105\n{dimstyle_handle}\n330\n{dimstyle_table}\n100\nAcDbSymbolTableRecord\n100\nAcDbDimStyleTableRecord\n"
        ));
        pair(&mut out, 2, "Standard");
        pair(&mut out, 70, "0");
        out.push_str("0\nENDTAB\n");

        let block_table = self.table(&mut out, "BLOCK_RECORD", 2, false);
        let model = self.record(
            &mut out,
            "BLOCK_RECORD",
            &block_table,
            "AcDbBlockTableRecord",
        );
        pair(&mut out, 2, "*Model_Space");
        pair(&mut out, 70, "0");
        pair(&mut out, 280, "1");
        pair(&mut out, 281, "0");
        let paper = self.record(
            &mut out,
            "BLOCK_RECORD",
            &block_table,
            "AcDbBlockTableRecord",
        );
        pair(&mut out, 2, "*Paper_Space");
        pair(&mut out, 70, "0");
        pair(&mut out, 280, "1");
        pair(&mut out, 281, "0");
        out.push_str("0\nENDTAB\n");
        out.push_str("0\nENDSEC\n");
        self.model_record = model;
        self.paper_record = paper;
        self.tables = out;
    }

    /// The handle of one table, with its `100 AcDbSymbolTable` marker and its
    /// owner handle. The record count is the number of records written.
    fn table(&mut self, out: &mut String, name: &str, count: usize, dimstyle: bool) -> String {
        let handle = self.handle();
        out.push_str(&format!(
            "0\nTABLE\n2\n{name}\n5\n{handle}\n330\n0\n100\nAcDbSymbolTable\n70\n{count}\n"
        ));
        if dimstyle {
            out.push_str("100\nAcDbDimStyleTable\n71\n0\n");
        }
        handle
    }

    fn record(&mut self, out: &mut String, kind: &str, table: &str, subclass: &str) -> String {
        let handle = self.handle();
        out.push_str(&format!(
            "0\n{kind}\n5\n{handle}\n330\n{table}\n100\nAcDbSymbolTableRecord\n100\n{subclass}\n"
        ));
        handle
    }

    fn write_linetype(&mut self, out: &mut String, table: &str, name: &str, dash: &[f64]) {
        self.record(out, "LTYPE", table, "AcDbLinetypeTableRecord");
        pair(out, 2, name);
        pair(out, 70, "0");
        pair(out, 3, if dash.is_empty() { "Solid line" } else { "" });
        pair(out, 72, "65");
        pair(out, 73, &dash.len().to_string());
        let total: f64 = dash.iter().sum();
        pair(out, 40, &number(total));
        for (index, value) in dash.iter().enumerate() {
            // Alternate ink and gap; a gap is a negative pattern element.
            let signed = if index % 2 == 0 { *value } else { -*value };
            pair(out, 49, &number(signed));
            pair(out, 74, "0");
        }
    }

    fn build_blocks(&mut self) {
        let mut out = String::from("0\nSECTION\n2\nBLOCKS\n");
        let model = self.model_record.clone();
        let paper = self.paper_record.clone();
        self.write_block(&mut out, "*Model_Space", &model);
        self.write_block(&mut out, "*Paper_Space", &paper);
        out.push_str("0\nENDSEC\n");
        self.blocks = out;
    }

    fn write_block(&mut self, out: &mut String, name: &str, record: &str) {
        let begin = self.handle();
        out.push_str(&format!(
            "0\nBLOCK\n5\n{begin}\n330\n{record}\n100\nAcDbEntity\n8\n0\n100\nAcDbBlockBegin\n"
        ));
        pair(out, 2, name);
        pair(out, 70, "0");
        pair(out, 10, "0");
        pair(out, 20, "0");
        pair(out, 30, "0");
        pair(out, 3, name);
        pair(out, 1, "");
        let end = self.handle();
        out.push_str(&format!(
            "0\nENDBLK\n5\n{end}\n330\n{record}\n100\nAcDbEntity\n8\n0\n100\nAcDbBlockEnd\n"
        ));
    }

    fn build_entities(&mut self) {
        let mut out = String::from("0\nSECTION\n2\nENTITIES\n");
        for primitive in &self.drawing.primitives {
            self.write_entity(&mut out, primitive);
        }
        out.push_str("0\nENDSEC\n");
        self.entities = out;
    }

    fn write_entity(&mut self, out: &mut String, primitive: &Primitive) {
        let style = primitive.style().clone();
        let def = match &self.drawing.styles {
            Some(styles) => styles.resolve(style.id, &style.layer),
            None => StyleDef::new(style.id, 0.25, style.layer.clone()),
        };
        let filled = def.fill.is_filled();
        // A zero-width unfilled shape is the title block's invisible hit area:
        // it exists for the canvas, never for paper.
        if def.width_mm == 0.0 && !filled {
            return;
        }
        match primitive {
            Primitive::Line { a, b, .. } => {
                self.entity_start(out, "LINE", &style, &def, "AcDbLine");
                point(out, 10, *a);
                point(out, 11, *b);
            }
            Primitive::Arc {
                centre,
                radius,
                start_angle,
                end_angle,
                ccw,
                ..
            } => {
                if !radius.is_finite() || *radius <= 0.0 {
                    return;
                }
                self.entity_start(out, "ARC", &style, &def, "AcDbCircle");
                point(out, 10, *centre);
                pair(out, 40, &number(*radius));
                out.push_str("100\nAcDbArc\n");
                // DXF arcs always run counter-clockwise from code 50 to 51, so
                // a clockwise primitive is written with its ends swapped.
                let (start, end) = if *ccw {
                    (*start_angle, *end_angle)
                } else {
                    (*end_angle, *start_angle)
                };
                pair(out, 50, &degrees(start));
                pair(out, 51, &degrees(end));
            }
            Primitive::Circle { centre, radius, .. } => {
                if !radius.is_finite() || *radius <= 0.0 {
                    return;
                }
                if filled {
                    self.write_filled_circle(out, &style, &def, *centre, *radius);
                } else {
                    self.entity_start(out, "CIRCLE", &style, &def, "AcDbCircle");
                    point(out, 10, *centre);
                    pair(out, 40, &number(*radius));
                }
            }
            Primitive::EllipseArc {
                centre,
                a,
                b,
                rotation,
                start_angle,
                end_angle,
                ..
            } => {
                if !a.is_finite() || !b.is_finite() || *a <= 0.0 || *b <= 0.0 {
                    return;
                }
                self.entity_start(out, "ELLIPSE", &style, &def, "AcDbEllipse");
                point(out, 10, *centre);
                // ELLIPSE names its major axis vector and the minor/major ratio.
                // When `b` is the longer semi-axis the major vector turns with it
                // and the parameter runs the other way, so the arc is re-based.
                let (major, ratio, start, end) = if a >= b {
                    (
                        [a * rotation.cos(), a * rotation.sin()],
                        b / a,
                        *start_angle,
                        *end_angle,
                    )
                } else {
                    (
                        [-b * rotation.sin(), b * rotation.cos()],
                        a / b,
                        std::f64::consts::FRAC_PI_2 - end_angle,
                        std::f64::consts::FRAC_PI_2 - start_angle,
                    )
                };
                pair(out, 11, &number(major[0]));
                pair(out, 21, &number(major[1]));
                pair(out, 31, "0");
                pair(out, 40, &number(ratio));
                pair(out, 41, &number(start));
                pair(out, 42, &number(end));
            }
            Primitive::LwPolyline { points, closed, .. } => {
                if points.len() > 4 && *closed && filled {
                    self.write_hatch(out, &style, &def, points);
                } else if points.len() >= 3 && *closed && filled {
                    self.write_solid(out, &style, &def, points);
                } else {
                    self.entity_start(out, "LWPOLYLINE", &style, &def, "AcDbPolyline");
                    pair(out, 90, &points.len().to_string());
                    pair(out, 70, if *closed { "1" } else { "0" });
                    for point in points {
                        // An LWPOLYLINE vertex is 2D: it has 10/20, not the 30
                        // elevation a LINE or a SPLINE pole carries.
                        point_2d(out, 10, *point);
                    }
                }
            }
            Primitive::Spline { poles, knots, .. } => {
                self.entity_start(out, "SPLINE", &style, &def, "AcDbSpline");
                // Planar spline, cubic, no fit points: the poles are the control
                // points and the knots are already the clamped vector.
                pair(out, 70, "8");
                pair(out, 71, "3");
                let knots = clamped_knots(knots);
                pair(out, 72, &knots.len().to_string());
                pair(out, 73, &poles.len().to_string());
                pair(out, 74, "0");
                for knot in &knots {
                    pair(out, 40, &number(*knot));
                }
                for pole in poles {
                    point(out, 10, *pole);
                }
            }
            Primitive::Text {
                at,
                height,
                text,
                angle,
                ..
            } => {
                // A TEXT entity is one line, so a multi-line text is one entity
                // per line on the baselines the SVG and PDF writers use.
                let below = [angle.sin(), -angle.cos()];
                for (line, body) in text.split('\n').enumerate() {
                    let step = line as f64 * height * crate::text::LINE_ADVANCE;
                    let at = [at[0] + below[0] * step, at[1] + below[1] * step];
                    self.entity_start(out, "TEXT", &style, &def, "AcDbText");
                    point(out, 10, at);
                    pair(out, 40, &number(*height));
                    pair(out, 1, &single_line(body));
                    pair(out, 50, &degrees(*angle));
                    pair(out, 7, "Standard");
                    // 72/73 are horizontal and vertical alignment: left and
                    // baseline, matching the SVG writer's baseline placement.
                    pair(out, 72, "0");
                    point(out, 11, at);
                    pair(out, 73, "0");
                }
            }
        }
    }

    /// A filled circle is a fan of SOLID triangles; DXF has no filled circle
    /// entity and a plain CIRCLE would print as an outline. Sixteen wedges
    /// keep the dot's edge visually round at drawing sizes.
    fn write_filled_circle(
        &mut self,
        out: &mut String,
        style: &Style,
        def: &StyleDef,
        centre: P2,
        radius: f64,
    ) {
        const SEGMENTS: usize = 16;
        let mut previous = [centre[0] + radius, centre[1]];
        for step in 1..=SEGMENTS {
            let angle = step as f64 / SEGMENTS as f64 * std::f64::consts::TAU;
            let next = [
                centre[0] + radius * angle.cos(),
                centre[1] + radius * angle.sin(),
            ];
            self.write_solid(out, style, def, &[centre, previous, next]);
            previous = next;
        }
    }

    /// A solid fill bounded by one closed polyline, which may be concave.
    fn write_hatch(&mut self, out: &mut String, style: &Style, def: &StyleDef, points: &[P2]) {
        self.entity_start(out, "HATCH", style, def, "AcDbHatch");
        // Elevation, then the plane's normal.
        point(out, 10, [0.0, 0.0]);
        pair(out, 210, "0");
        pair(out, 220, "0");
        pair(out, 230, "1");
        pair(out, 2, "SOLID");
        pair(out, 70, "1"); // solid fill
        pair(out, 71, "0"); // not associative
        pair(out, 91, "1"); // one boundary path
        pair(out, 92, "3"); // external polyline
        pair(out, 72, "0"); // no bulges
        pair(out, 73, "1"); // closed
        pair(out, 93, &points.len().to_string());
        for point in points {
            point_2d(out, 10, *point);
        }
        pair(out, 97, "0"); // no source objects
        pair(out, 75, "0"); // odd parity
        pair(out, 76, "1"); // predefined pattern
        pair(out, 98, "1"); // one seed point
        point_2d(out, 10, points[0]);
    }

    fn write_solid(&mut self, out: &mut String, style: &Style, def: &StyleDef, points: &[P2]) {
        // SOLID shares TRACE's subclass marker in the AC1015 reference.
        self.entity_start(out, "SOLID", style, def, "AcDbTrace");
        // SOLID takes four corners; a triangle repeats its last. A quad lists
        // its opposite corners as 0, 1, 3, 2 so the fill does not bow-tie.
        let quad = if points.len() >= 4 {
            [points[0], points[1], points[3], points[2]]
        } else {
            [points[0], points[1], points[2], points[2]]
        };
        for (index, point) in quad.iter().enumerate() {
            let code = 10 + index as u16;
            pair(out, code, &number(point[0]));
            pair(out, code + 10, &number(point[1]));
            pair(out, code + 20, "0");
        }
    }

    fn entity_start(
        &mut self,
        out: &mut String,
        kind: &str,
        style: &Style,
        def: &StyleDef,
        subclass: &str,
    ) {
        let handle = self.handle();
        out.push_str(&format!(
            "0\n{kind}\n5\n{handle}\n330\n{}\n100\nAcDbEntity\n8\n{}\n",
            self.model_record, style.layer
        ));
        let layer_linetype = self
            .layer_linetype
            .get(&style.layer)
            .cloned()
            .unwrap_or_else(|| "Continuous".to_string());
        let entity_linetype = linetype_name(def);
        if entity_linetype != layer_linetype.as_str() {
            pair(out, 6, entity_linetype);
        }
        // The colour sits on the entity, so a coloured shape keeps its layer.
        if let Some(colour) = style.colour {
            pair(out, 62, &colour.aci.to_string());
        }
        out.push_str("100\n");
        out.push_str(subclass);
        out.push('\n');
    }

    fn build_objects(&mut self) {
        let root = self.handle();
        let group = self.handle();
        let layouts = self.handle();
        let model_layout = self.handle();
        let paper_layout = self.handle();

        let mut out = String::new();
        out.push_str(&format!(
            "0\nSECTION\n2\nOBJECTS\n0\nDICTIONARY\n5\n{root}\n330\n0\n100\nAcDbDictionary\n281\n1\n3\nACAD_GROUP\n350\n{group}\n3\nACAD_LAYOUT\n350\n{layouts}\n"
        ));
        out.push_str(&format!(
            "0\nDICTIONARY\n5\n{group}\n330\n{root}\n100\nAcDbDictionary\n281\n1\n"
        ));
        out.push_str(&format!(
            "0\nDICTIONARY\n5\n{layouts}\n330\n{root}\n100\nAcDbDictionary\n281\n1\n3\nModel\n350\n{model_layout}\n3\nLayout1\n350\n{paper_layout}\n"
        ));
        let model_record = self.model_record.clone();
        let paper_record = self.paper_record.clone();
        self.write_layout(&mut out, &model_layout, &layouts, "Model", 1, &model_record);
        self.write_layout(
            &mut out,
            &paper_layout,
            &layouts,
            "Layout1",
            0,
            &paper_record,
        );
        out.push_str("0\nENDSEC\n");
        self.objects = out;
    }

    fn write_layout(
        &mut self,
        out: &mut String,
        handle: &str,
        owner: &str,
        name: &str,
        layout_type: u16,
        record: &str,
    ) {
        // The paper name is code 4, and the paper width and height are
        // PlotSettings codes 44 and 45; the AcDbLayout limmax is codes
        // 11 and 21. A stated paper fills all of them; the unstated A3
        // default keeps the historical zeroes and extents.
        let (paper, explicit_paper) = self.paper();
        out.push_str(&format!(
            "0\nLAYOUT\n5\n{handle}\n330\n{owner}\n100\nAcDbPlotSettings\n"
        ));
        pair(out, 1, "");
        pair(out, 2, "none_device");
        pair(out, 4, &paper_name(paper));
        pair(out, 6, "");
        pair(out, 40, "0");
        pair(out, 41, "0");
        pair(out, 42, "0");
        pair(out, 43, "0");
        if explicit_paper {
            pair(out, 44, &number(paper[0]));
            pair(out, 45, &number(paper[1]));
        } else {
            pair(out, 44, "0");
            pair(out, 45, "0");
        }
        pair(out, 46, "0");
        pair(out, 47, "0");
        pair(out, 48, "0");
        pair(out, 49, "0");
        pair(out, 140, "0");
        pair(out, 141, "0");
        pair(out, 142, "1");
        pair(out, 143, "1");
        pair(out, 70, "0");
        pair(out, 72, "1");
        pair(out, 73, "0");
        pair(out, 74, "5");
        pair(out, 7, "");
        pair(out, 75, "16");
        pair(out, 76, "0");
        pair(out, 77, "2");
        pair(out, 78, "300");
        pair(out, 147, "1");
        pair(out, 148, "0");
        pair(out, 149, "0");
        out.push_str("100\nAcDbLayout\n");
        pair(out, 1, name);
        pair(out, 70, &layout_type.to_string());
        pair(out, 71, "0");
        pair(out, 10, "0");
        pair(out, 20, "0");
        if explicit_paper {
            pair(out, 11, &number(paper[0]));
            pair(out, 21, &number(paper[1]));
        } else {
            pair(out, 11, "420");
            pair(out, 21, "297");
        }
        pair(out, 12, "0");
        pair(out, 22, "0");
        pair(out, 14, "0");
        pair(out, 24, "0");
        pair(out, 15, "0");
        pair(out, 25, "0");
        pair(out, 146, "0");
        pair(out, 13, "0");
        pair(out, 23, "0");
        pair(out, 16, "1");
        pair(out, 26, "1");
        pair(out, 36, "1");
        pair(out, 17, "0");
        pair(out, 27, "0");
        pair(out, 37, "0");
        pair(out, 76, "0");
        pair(out, 330, record);
    }
}

fn push_layer(out: &mut Vec<String>, layer: &str) {
    if !out.iter().any(|known| known.eq_ignore_ascii_case(layer)) {
        out.push(layer.to_string());
    }
}

/// The paper size name for code 4, from the paper dimensions alone.
/// The writer knows no sheet-size vocabulary, so a dimension pair is
/// matched against the ISO A series and the ANSI sizes in portrait
/// form; either orientation names itself with its actual width and
/// height, so landscape A4 is `ISO_A4_(297.00_x_210.00_MM)`, not the
/// portrait pair. An unmatched pair is a custom size, named with its
/// own dimensions.
fn paper_name(paper: [f64; 2]) -> String {
    const SIZES: &[(&str, [f64; 2])] = &[
        ("ISO_A0", [841.0, 1189.0]),
        ("ISO_A1", [594.0, 841.0]),
        ("ISO_A2", [420.0, 594.0]),
        ("ISO_A3", [297.0, 420.0]),
        ("ISO_A4", [210.0, 297.0]),
        ("ANSI_A", [215.9, 279.4]),
        ("ANSI_B", [279.4, 431.8]),
        ("ANSI_C", [431.8, 558.8]),
        ("ANSI_D", [558.8, 863.6]),
        ("ANSI_E", [863.6, 1117.6]),
    ];
    let close = |a: f64, b: f64| (a - b).abs() <= 1e-6;
    for (name, dims) in SIZES {
        if (close(paper[0], dims[0]) && close(paper[1], dims[1]))
            || (close(paper[0], dims[1]) && close(paper[1], dims[0]))
        {
            return format!("{name}_({:.2}_x_{:.2}_MM)", paper[0], paper[1]);
        }
    }
    format!("CUSTOM_({:.2}_x_{:.2}_MM)", paper[0], paper[1])
}

/// A layer or entity linetype name. A solid style is Continuous; a dashed one
/// names the pattern the style table carries (CENTER on the centre layer unless
/// it names its own, as the symbol's scaled pattern does).
fn linetype_name(def: &StyleDef) -> &str {
    if let Some(name) = &def.linetype {
        return name;
    }
    match &def.dash {
        None => "Continuous",
        Some(_) if def.layer.eq_ignore_ascii_case("CENTER") => "CENTER",
        Some(_) => "DASHED",
    }
}

/// DXF lineweight in hundredths of a millimetre, the valid R2000 table values.
fn lineweight(width_mm: f64) -> String {
    let value = (width_mm * 100.0).round() as i64;
    if value <= 0 {
        return "0".to_string();
    }
    // Values such as 0.35 mm round to 35, which is a valid table entry; clamp
    // the rest into the table's 0..211 range rather than inventing a code.
    value.min(211).to_string()
}

/// The clamped cubic knot vector of a Bezier-chain spline: multiplicity 4 at
/// both ends and 3 at every interior chord knot, which is exactly the shape
/// `FitSpline::poles()` expects. Callers pass the chord parameters (one per fit
/// point) here; a curve with fewer than two knots is passed through, because it
/// has no interior to expand.
fn clamped_knots(chord: &[f64]) -> Vec<f64> {
    if chord.len() < 2 {
        return chord.to_vec();
    }
    let mut out = Vec::with_capacity(3 * chord.len() + 2);
    out.extend([chord[0]; 4]);
    for knot in &chord[1..chord.len() - 1] {
        out.extend([*knot; 3]);
    }
    out.extend([chord[chord.len() - 1]; 4]);
    out
}

fn single_line(text: &str) -> String {
    text.replace(['\r', '\n'], " ")
}

/// Rust's shortest round-trip number, with negative zero collapsed so a golden
/// file never carries `-0`.
fn number(value: f64) -> String {
    let v = if value == 0.0 { 0.0 } else { value };
    format!("{v}")
}

/// A radians angle in DXF degrees, with the binary conversion noise rounded
/// away so a 30 degree text writes `30`, not `30.000000000000004`.
fn degrees(angle: f64) -> String {
    number((angle.to_degrees() * 1e9).round() / 1e9)
}

fn pair(out: &mut String, code: u16, value: &str) {
    out.push_str(&code.to_string());
    out.push('\n');
    out.push_str(value);
    out.push('\n');
}

fn point(out: &mut String, code: u16, p: P2) {
    pair(out, code, &number(p[0]));
    pair(out, code + 10, &number(p[1]));
    pair(out, code + 20, "0");
}

/// A 2D point: only the two in-plane codes. An LWPOLYLINE vertex takes no
/// elevation, unlike a LINE endpoint or a SPLINE pole.
fn point_2d(out: &mut String, code: u16, p: P2) {
    pair(out, code, &number(p[0]));
    pair(out, code + 10, &number(p[1]));
}
