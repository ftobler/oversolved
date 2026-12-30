//! The labels at a section's cut line and its title: their place, their
//! apostrophe on the second end, their picks and their drag frame.

use std::path::Path;

use export_2d::Primitive;
use serde_json::{json, Value};

use crate::doc::features::{
    DrawingFeature, LineOrientation, SectionLabelPlace, SectionLineLabels, SectionViewDef, Side,
    SourceKind, SourceRef,
};
use crate::doc::validate::validate;
use crate::doc::DrawingDoc;
use crate::frames::ViewFrame;
use crate::layout::Placement;
use crate::mutations::{DrawingMutation, SectionField, SectionFieldValue};
use crate::projection::{decode, Projection};
use crate::render::{
    projection_requests, projection_requests_with_store, Deriver, PickTarget, ProjectionStore,
};
use crate::resolutions::ResolutionStore;
use crate::section::{line_coordinate, section_line_primitives, DrawnLine};
use crate::section_ends::LineEnd;
use crate::section_tool::preview_svg;
use crate::style;
use crate::style::LineOptions;

const GENERATION: &str = "g1";

fn fixture() -> Projection {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/box-hole-front.dvp");
    decode(&std::fs::read(path).expect("the fixture reads")).expect("the fixture decodes")
}

fn drawing(from: &str, extra: Value) -> DrawingDoc {
    let orientation = match from {
        "left" | "right" => "vertical",
        _ => "horizontal",
    };
    let mut section = json!({
        "parent": "@v1", "from": from, "offset": 90.0, "letter": "A",
        "line": {"type": "at", "orientation": orientation, "position": 0.0},
    });
    for (key, value) in extra.as_object().expect("an object") {
        section[key] = value.clone();
    }
    serde_json::from_value(super::document(vec![
        super::sheet_feature("s1"),
        super::base_view_feature("v1", "@s1"),
        json!({"kind": "section_view", "id": "v2", "section_view": section}),
    ]))
    .expect("the drawing parses")
}

fn derived(doc: &DrawingDoc) -> Deriver {
    let mut store = ProjectionStore::default();
    let key = projection_requests(doc).remove(0).key;
    store.insert_decoded("v1", &key, GENERATION, fixture());
    let mut deriver = Deriver::new();
    deriver.update(doc, &mut store, &ResolutionStore::default());
    deriver
}

fn placement_of(deriver: &Deriver, id: &str) -> Placement {
    deriver
        .model()
        .views
        .iter()
        .find(|view| view.id == id)
        .expect("the view is drawn")
        .placement
        .clone()
}

fn picked<'a>(primitives: &'a [Primitive], pick: &str) -> Vec<&'a Primitive> {
    primitives
        .iter()
        .filter(|primitive| primitive.style().pick.as_deref() == Some(pick))
        .collect()
}

fn text_of(primitive: &Primitive) -> Option<(&str, [f64; 2], f64)> {
    match primitive {
        Primitive::Text {
            text, at, height, ..
        } => Some((text.as_str(), *at, *height)),
        _ => None,
    }
}

fn label_of<'a>(deriver: &'a Deriver, pick: &str) -> (&'a str, [f64; 2], f64) {
    let notes = &deriver.model().views[0].notes.primitives;
    let labels = picked(notes, pick);
    assert_eq!(labels.len(), 1, "{pick}");
    text_of(labels[0]).expect("the label is text")
}

fn label_centre(deriver: &Deriver, pick: &str) -> [f64; 2] {
    let (text, at, height) = label_of(deriver, pick);
    let width = export_2d::text::width(text, height);
    [at[0] + width * 0.5, at[1] + height * 0.5]
}

fn info(deriver: &Deriver, pick: &str) -> Option<Value> {
    deriver.model().pick_info(pick)
}

fn test_placement() -> Placement {
    Placement {
        id: "v1".to_string(),
        projection_view: "v1".to_string(),
        sheet: "s1".to_string(),
        source: SourceRef {
            doc_id: "part-demo".to_string(),
            kind: SourceKind::Part,
        },
        frame: ViewFrame::named(crate::doc::features::NamedView::Front),
        at: [100.0, 100.0],
        scale: 1.0,
        box_centre: [0.0, 0.0],
        box_size: [20.0, 30.0],
        origin_on_sheet: [100.0, 100.0],
        options: LineOptions::default(),
        algo: crate::doc::features::HlrAlgo::Exact,
        bodies: None,
        instances: None,
    }
}

/// The frame of one line end: the arrow direction and the direction away from
/// the line's middle.
fn axes(from: Side, orientation: LineOrientation, end: LineEnd) -> ([f64; 2], [f64; 2]) {
    let [dx, dy] = from.sheet_vector();
    let ahead = [-dx, -dy];
    let along = match orientation {
        LineOrientation::Vertical => [0.0, 1.0],
        LineOrientation::Horizontal => [1.0, 0.0],
    };
    let out = match end {
        LineEnd::Start => [-along[0], -along[1]],
        LineEnd::End => along,
    };
    (ahead, out)
}

fn dot(a: [f64; 2], b: [f64; 2]) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

fn label_frame(
    centre: [f64; 2],
    tip: [f64; 2],
    from: Side,
    orientation: LineOrientation,
    end: LineEnd,
) -> [f64; 2] {
    let (ahead, out) = axes(from, orientation, end);
    let offset = [centre[0] - tip[0], centre[1] - tip[1]];
    [dot(offset, out), dot(offset, ahead)]
}

fn orientation_of(section: &SectionViewDef) -> LineOrientation {
    section.line.orientation()
}

/// The two label frames of a drawing, and the two tips they measure from.
fn label_frames(doc: &DrawingDoc) -> [[f64; 2]; 2] {
    let deriver = derived(doc);
    let parent = placement_of(&deriver, "v1");
    let Some(DrawingFeature::SectionView { section_view, .. }) = doc.feature("v2") else {
        panic!("a section");
    };
    let orientation = orientation_of(section_view);
    let coordinate =
        line_coordinate(&section_view.line, &parent, None).expect("the line has a place");
    let line = DrawnLine {
        orientation,
        coordinate,
        ends: section_view.ends,
    };
    let [start, end] = line.segment(&parent);
    let start_centre = label_centre(&deriver, "sl:v2:start");
    let end_centre = label_centre(&deriver, "sl:v2:end");
    [
        label_frame(
            start_centre,
            start,
            section_view.from,
            orientation,
            LineEnd::Start,
        ),
        label_frame(
            end_centre,
            end,
            section_view.from,
            orientation,
            LineEnd::End,
        ),
    ]
}

fn near(a: [f64; 2], b: [f64; 2]) -> bool {
    (a[0] - b[0]).abs() < 1e-6 && (a[1] - b[1]).abs() < 1e-6
}

#[test]
fn the_default_labels_stand_beyond_their_own_ends_in_every_direction() {
    let parent = test_placement();
    for (from, orientation) in [
        (Side::Left, LineOrientation::Vertical),
        (Side::Right, LineOrientation::Vertical),
        (Side::Above, LineOrientation::Horizontal),
        (Side::Below, LineOrientation::Horizontal),
    ] {
        let line = DrawnLine {
            orientation,
            coordinate: 0.0,
            ends: None,
        };
        let [start, end] = line.segment(&parent);
        let drawing = section_line_primitives("A", line, from, &parent, None);
        assert_eq!(drawing.labels.len(), 2);
        let want = match orientation {
            LineOrientation::Vertical => ["A'", "A"],
            LineOrientation::Horizontal => ["A", "A'"],
        };
        assert_eq!(
            drawing
                .labels
                .iter()
                .map(|label| label.text.as_str())
                .collect::<Vec<_>>(),
            want,
            "{from:?}"
        );
        let texts: Vec<&Primitive> = drawing
            .primitives
            .iter()
            .filter(|primitive| text_of(primitive).is_some())
            .collect();
        assert_eq!(texts.len(), 2, "{from:?}");
        let mut gaps = Vec::new();
        for label in &drawing.labels {
            let tip = match label.end {
                LineEnd::Start => start,
                LineEnd::End => end,
            };
            let (ahead, out) = axes(from, orientation, label.end);
            let width = export_2d::text::width(&label.text, style::TEXT_LARGE_MM);
            let height = style::TEXT_LARGE_MM;
            let box_centre = [
                label.baseline[0] + width * 0.5,
                label.baseline[1] + height * 0.5,
            ];
            let offset = [box_centre[0] - tip[0], box_centre[1] - tip[1]];
            let ahead_extent = if ahead[0] != 0.0 { width } else { height };
            let out_extent = if out[0] != 0.0 { width } else { height };
            let ahead_gap = dot(offset, ahead) - ahead_extent * 0.5;
            let out_gap = dot(offset, out) - out_extent * 0.5;
            assert!((ahead_gap - 6.0).abs() < 1e-9, "{from:?}: {label:?}");
            assert!((out_gap - 4.0).abs() < 1e-9, "{from:?}: {label:?}");
            assert!(dot(offset, out) > 0.0, "{from:?}: beyond its own end");
            gaps.push((ahead_gap, out_gap));
        }
        assert!(
            gaps.windows(2).all(|pair| {
                (pair[0].0 - pair[1].0).abs() < 1e-9 && (pair[0].1 - pair[1].1).abs() < 1e-9
            }),
            "{from:?}"
        );
    }
}

#[test]
fn the_second_end_is_apostrophied_and_the_title_names_both() {
    for from in ["left", "right", "above", "below"] {
        let doc = drawing(from, json!({}));
        let deriver = derived(&doc);
        let vertical = matches!(from, "left" | "right");
        let (start, end) = if vertical { ("A'", "A") } else { ("A", "A'") };
        assert_eq!(label_of(&deriver, "sl:v2:start").0, start, "{from}");
        assert_eq!(label_of(&deriver, "sl:v2:end").0, end, "{from}");
        let title = picked(&deriver.model().views[1].notes.primitives, "vl:v2");
        assert_eq!(text_of(title[0]).expect("a text").0, "A-A'", "{from}");
    }
    // A label of two characters keeps the mark on the second end and the title.
    let mut session = super::session_from(drawing("right", json!({})));
    super::exec_ok(
        &mut session,
        json!({
            "type": "set_section_field", "target": "@v2", "field": "letter",
            "value": {"letter": "AA"}
        }),
    );
    let deriver = derived(session.doc());
    assert_eq!(label_of(&deriver, "sl:v2:start").0, "AA'");
    assert_eq!(label_of(&deriver, "sl:v2:end").0, "AA");
    let title = picked(&deriver.model().views[1].notes.primitives, "vl:v2");
    assert_eq!(text_of(title[0]).expect("a text").0, "AA-AA'");
}

#[test]
fn svg_pdf_and_dxf_carry_the_apostrophe() {
    let doc = drawing("right", json!({}));
    let deriver = derived(&doc);
    let svg = deriver.export_sheet("s1").expect("the sheet exports");
    assert!(svg.contains(">A&apos;</text>"), "{svg}");
    assert!(svg.contains(">A-A&apos;</text>"), "{svg}");
    let pdf = deriver.export_pdf("Apostrophe").expect("the PDF exports");
    let pdf = String::from_utf8(pdf.bytes).expect("the PDF is ASCII");
    assert!(pdf.contains("A'"), "PDF");
    assert!(pdf.contains("A-A'"), "PDF");
    let dxf = deriver.export_dxf("s1", None).expect("the DXF exports");
    let dxf = String::from_utf8(dxf).expect("the DXF is UTF-8");
    assert!(dxf.contains("A'"), "DXF");
    assert!(dxf.contains("A-A'"), "DXF");
}

#[test]
fn dxf_layout_carries_the_sheet_paper() {
    // The fixture sheet is A3 landscape; an A4 portrait sheet must move
    // the VPORT centre, the LAYOUT extents and the paper name, which
    // only happen when export_dxf passes the sheet's paper on.
    let mut doc = drawing("right", json!({}));
    for feature in &mut doc.features {
        if let DrawingFeature::Sheet { sheet, .. } = feature {
            sheet.size = crate::doc::features::SheetSize::A4;
            sheet.orientation = crate::doc::features::Orientation::Portrait;
        }
    }
    let deriver = derived(&doc);
    let dxf = deriver.export_dxf("s1", None).expect("the DXF exports");
    let dxf = String::from_utf8(dxf).expect("the DXF is UTF-8");
    assert!(dxf.contains("ISO_A4_(210.00_x_297.00_MM)"), "{dxf}");
    assert!(
        dxf.contains("\n12\n105\n"),
        "the VPORT centre is the A4 portrait centre: {dxf}"
    );
    assert!(
        dxf.contains("\n44\n210\n45\n297\n"),
        "PlotSettings 44/45 carry the paper: {dxf}"
    );
    assert!(
        dxf.contains("\n11\n210\n21\n297\n"),
        "the LAYOUT limmax is the paper: {dxf}"
    );
}

#[test]
fn a_section_title_with_ends_agrees_with_its_actual_placement() {
    let section_fixture = decode(
        &std::fs::read(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/box-hole-section.dvp"),
        )
        .expect("the section fixture reads"),
    )
    .expect("the section fixture decodes");
    let doc = drawing("right", json!({"ends": {"start": 2, "end": 8}}));
    let mut store = ProjectionStore::default();
    let key = projection_requests(&doc).remove(0).key;
    store.insert_decoded("v1", &key, GENERATION, fixture());
    let resolutions = ResolutionStore::default();
    for request in projection_requests_with_store(&doc, &store, &resolutions) {
        if request.view != "v2" {
            continue;
        }
        store.insert_decoded("v2", &request.key, GENERATION, section_fixture.clone());
        if let Some(whole) = &request.whole_key {
            store.insert_decoded("v2", whole, GENERATION, section_fixture.clone());
        }
    }
    let mut session = super::session_from(doc);
    super::exec_ok(
        &mut session,
        json!({"type": "move_view_label", "target": "@v2", "to": [210.0, 70.0]}),
    );
    let mut deriver = Deriver::new();
    deriver.update(session.doc(), &mut store, &resolutions);
    let placement = placement_of(&deriver, "v2");
    let label = crate::section::view_label(session.doc(), &placement).expect("the title");
    assert!(
        near(label.centre, [210.0, 70.0]),
        "{:?} against its placement {:?}",
        label.centre,
        placement.at
    );
}

#[test]
fn a_label_follows_a_moved_line_a_shortened_end_a_scale_and_a_direction_switch() {
    let start = SectionLabelPlace {
        out: 5.0,
        ahead: 7.0,
    };
    let end = SectionLabelPlace {
        out: -3.0,
        ahead: 9.0,
    };
    let labels = json!({
        "line_labels": {
            "start": {"out": start.out, "ahead": start.ahead},
            "end": {"out": end.out, "ahead": end.ahead}
        }
    });
    let doc = drawing("right", labels.clone());
    let stored = [[start.out, start.ahead], [end.out, end.ahead]];
    let check = |doc: &DrawingDoc| {
        let frames = label_frames(doc);
        for index in 0..2 {
            assert!(
                near(frames[index], stored[index]),
                "label {index}: {:?}, not {:?}",
                frames[index],
                stored[index]
            );
        }
    };
    check(&doc);

    // Moved across its parent.
    let mut session = super::session_from(doc.clone());
    super::exec_ok(
        &mut session,
        json!({
            "type": "set_section_field", "target": "@v2", "field": "line",
            "value": {"type": "at", "orientation": "vertical", "position": 3.0}
        }),
    );
    check(session.doc());

    // An end shortened.
    let before_shortening = label_centre(&derived(&doc), "sl:v2:start");
    let mut session = super::session_from(doc.clone());
    super::exec_ok(
        &mut session,
        json!({
            "type": "set_section_field", "target": "@v2", "field": "ends",
            "value": {"ends": {"start": 2, "end": 8}}
        }),
    );
    check(session.doc());
    assert!(
        !near(
            label_centre(&derived(session.doc()), "sl:v2:start"),
            before_shortening
        ),
        "the shortened end carries its label"
    );

    // The parent scaled.
    let mut session = super::session_from(doc.clone());
    super::exec_ok(
        &mut session,
        json!({"type": "set_view_field", "target": "@v1", "field": "scale", "value": [2, 1]}),
    );
    check(session.doc());

    // Direction switched: the same frame puts both labels on the other side.
    let before = derived(&doc);
    let old_centre = label_centre(&before, "sl:v2:start");
    let old_line_x = {
        let parent = placement_of(&before, "v1");
        let Some(DrawingFeature::SectionView { section_view, .. }) = doc.feature("v2") else {
            panic!("a section");
        };
        let coordinate = line_coordinate(&section_view.line, &parent, None).expect("a place");
        let [a, _] = DrawnLine {
            orientation: LineOrientation::Vertical,
            coordinate,
            ends: None,
        }
        .segment(&parent);
        a[0]
    };
    let mut session = super::session_from(doc);
    super::exec_ok(
        &mut session,
        json!({
            "type": "set_section_field", "target": "@v2", "field": "from",
            "value": {"from": "left"}
        }),
    );
    check(session.doc());
    let after = derived(session.doc());
    let new_centre = label_centre(&after, "sl:v2:start");
    assert!(
        old_centre[0] < old_line_x,
        "the old label is ahead of the line"
    );
    assert!(
        new_centre[0] > old_line_x,
        "the direction switch puts it on the other side"
    );
}

#[test]
fn each_end_is_set_alone_and_cleared_with_its_label_field() {
    let mut session = super::session_from(drawing("right", json!({})));
    let before = super::doc_value(&session);
    let place = json!({"start": {"out": 5.0, "ahead": 7.0}});
    let set = |value: Value| {
        json!({
            "type": "set_section_field", "target": "@v2", "field": "line_labels", "value": value
        })
    };
    super::exec_ok(&mut session, set(json!({"line_labels": place})));
    assert_eq!(
        super::doc_value(&session)["features"][2]["section_view"]["line_labels"],
        place
    );
    assert_eq!(
        session.undo_labels().last().map(String::as_str),
        Some("move section label")
    );
    let only_start = derived(session.doc());

    // Writing the other end replaces the pair, which is what the hook avoids by
    // keeping the other end it read.
    super::exec_ok(
        &mut session,
        set(json!({"line_labels": {"end": {"out": -2.0, "ahead": 3.0}}})),
    );
    assert_eq!(
        super::doc_value(&session)["features"][2]["section_view"]["line_labels"],
        json!({"end": {"out": -2.0, "ahead": 3.0}})
    );
    let only_end = derived(session.doc());
    let default_start = {
        let quiet = derived(&drawing("right", json!({})));
        label_centre(&quiet, "sl:v2:start")
    };
    assert!(
        (label_centre(&only_end, "sl:v2:start")[0] - default_start[0]).abs() < 1e-9,
        "an absent start keeps its default place"
    );
    assert!(label_centre(&only_start, "sl:v2:start") != default_start);

    super::exec_ok(&mut session, set(Value::Null));
    assert_eq!(super::doc_value(&session), before);
    assert!(session.undo() && session.undo() && session.undo());
    assert_eq!(super::doc_value(&session), before);

    let place = SectionLabelPlace {
        out: f64::NAN,
        ahead: 1.0,
    };
    let line_labels = SectionLineLabels {
        start: Some(place),
        end: None,
    };
    let error = session
        .execute(&DrawingMutation::SetSectionField {
            target: "@v2".to_string(),
            field: SectionField::LineLabels,
            value: SectionFieldValue::LineLabels { line_labels },
        })
        .expect_err("a NaN place is refused");
    assert_eq!(error.message, "the label position must be a finite point");

    let mut bad = drawing("right", json!({}));
    if let Some(DrawingFeature::SectionView { section_view, .. }) = bad.feature_mut("v2") {
        section_view.line_labels = Some(line_labels);
    }
    let codes: Vec<String> = validate(&bad, &crate::context::DrawingContext::standard())
        .into_iter()
        .map(|row| row.code)
        .collect();
    assert_eq!(codes, ["not-finite"]);

    let mut bad_title = drawing("right", json!({}));
    if let Some(DrawingFeature::SectionView { section_view, .. }) = bad_title.feature_mut("v2") {
        section_view.label_offset = Some([0.0, f64::INFINITY]);
    }
    let codes: Vec<String> = validate(&bad_title, &crate::context::DrawingContext::standard())
        .into_iter()
        .map(|row| row.code)
        .collect();
    assert_eq!(codes, ["not-finite"]);
}

#[test]
fn the_title_and_both_labels_are_separate_picks_of_the_section() {
    let deriver = derived(&drawing("right", json!({})));
    let section = |id: &str| {
        deriver
            .model()
            .views
            .iter()
            .find(|view| view.id == id)
            .expect("the view")
            .clone()
    };
    let title_centre = {
        let view = section("v2");
        let labels = view
            .notes
            .primitives
            .iter()
            .filter(|primitive| primitive.style().pick.as_deref() == Some("vl:v2"))
            .collect::<Vec<_>>();
        let (text, at, height) = text_of(labels[0]).expect("a text");
        let width = export_2d::text::width(text, height);
        [at[0] + width * 0.5, at[1] + height * 0.5]
    };
    let start = label_centre(&deriver, "sl:v2:start");
    let end = label_centre(&deriver, "sl:v2:end");
    assert_eq!(
        info(&deriver, "vl:v2"),
        Some(json!({"kind": "view_label", "view": "v2", "at": title_centre}))
    );
    assert_eq!(
        info(&deriver, "sl:v2:start"),
        Some(json!({"kind": "section_label", "view": "v2", "end": "start", "at": start}))
    );
    assert_eq!(
        info(&deriver, "sl:v2:end"),
        Some(json!({"kind": "section_label", "view": "v2", "end": "end", "at": end}))
    );
    let mut points = vec![title_centre, start, end];
    points.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
    points.dedup_by(|a, b| near(*a, *b));
    assert_eq!(points.len(), 3, "three distinct centres");

    let title = deriver.model().grab_shapes("v2").expect("the title box");
    let start_box = deriver
        .model()
        .grab_shapes("sl:v2:start")
        .expect("the start label box");
    let end_box = deriver
        .model()
        .grab_shapes("sl:v2:end")
        .expect("the end label box");
    assert_eq!(title.text.centre, title_centre);
    for (box_, centre) in [(start_box, start), (end_box, end)] {
        assert!((box_.text.centre[0] - centre[0]).abs() < 1e-6);
        assert!((box_.text.centre[1] - centre[1]).abs() < 1e-6);
        assert!(box_.points.is_empty());
    }
    assert!(start_box.text.size[0] > title.text.size[0] / 4.0);

    let notes = &section("v1").notes.primitives;
    for primitive in picked(notes, "cl:v2") {
        assert!(
            !matches!(primitive, Primitive::Text { .. }),
            "the line's pick no longer covers its labels"
        );
    }
    for pick in ["sl:v2:start", "sl:v2:end"] {
        assert!(matches!(
            picked(notes, pick).as_slice(),
            [Primitive::Text { .. }]
        ));
        assert!(matches!(
            deriver.model().picks.get(pick),
            Some(PickTarget::SectionLabel { .. })
        ));
    }
}

fn svg_baseline(svg: &str, text: &str) -> [f64; 2] {
    let escaped = text.replace('\'', "&apos;");
    let (head, _) = svg
        .split_once(&format!(">{escaped}</text>"))
        .unwrap_or_else(|| panic!("{text} is drawn in {svg}"));
    let (_, tag) = head.rsplit_once("translate(").expect("its place");
    let numbers: Vec<f64> = tag
        .split(')')
        .next()
        .expect("the place ends")
        .split([' ', ','])
        .map(|number| number.parse().expect("a number"))
        .collect();
    [numbers[0], numbers[1]]
}

#[test]
fn a_line_preview_draws_the_labels_where_the_document_has_them() {
    let parent = test_placement();
    let line = DrawnLine {
        orientation: LineOrientation::Vertical,
        coordinate: 0.0,
        ends: None,
    };
    let labels = SectionLineLabels {
        start: Some(SectionLabelPlace {
            out: 11.0,
            ahead: -2.0,
        }),
        end: None,
    };
    let drawing = section_line_primitives("A", line, Side::Right, &parent, Some(labels));
    let svg = preview_svg("A", line, Side::Right, &parent, Some(labels), 297.0);
    for label in &drawing.labels {
        assert!(
            near(svg_baseline(&svg, &label.text), label.baseline),
            "{}: {}",
            label.text,
            svg
        );
    }
    let plain = preview_svg("A", line, Side::Right, &parent, None, 297.0);
    assert!(
        !near(svg_baseline(&svg, "A'"), svg_baseline(&plain, "A'"),),
        "a moved label changes the preview"
    );
    assert_eq!(drawing.labels.len(), 2);
}
