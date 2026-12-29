//! SVG goldens and render-model checks over the real `DVP1` fixtures.
//!
//! Every fixture view is one A3 page without the sheet frame; the full sheets
//! are A3 drawings with the frame and title block. Regenerate deliberately
//! with `UPDATE_GOLDEN=1 cargo test -p drawing-core --test svg_golden`, then
//! read the diff. The structural numbers are asserted below.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};

use drawing_core::doc::features::{
    Anchor, AnchorRole, BaseViewDef, DetailViewDef, DimKind, DimensionDef, DrawingFeature, Extreme,
    LineOrientation, NamedView, NoteAttach, Orientation, ProjectedSide, ProjectedViewDef,
    ProjectionAngle, Ratio, SectionLine, SectionViewDef, SheetDef, SheetSize, Side, SourceKind,
    SourceRef, TextDef, TitleBlock, Tolerance, ViewOrientation,
};
use drawing_core::doc::refs::Ref;
use drawing_core::doc::DrawingDoc;
use drawing_core::projection::SurfaceFacts;
use drawing_core::render::{
    projection_requests, projection_requests_with_store, Deriver, ProjectionStore,
};
use drawing_core::resolutions::ResolutionStore;
use drawing_core::sheet::Rect;
use drawing_core::style;
use drawing_core::title_block;
use export_2d::svg::{self, Group, Mode};
use export_2d::Primitive;

const PARTS: &[&str] = &[
    "box",
    "box-hole",
    "cylinder",
    "fillet-block",
    "inch-plate",
    "two-bodies",
    "spline-block",
    "revolve-cone",
    "revolve-sphere",
    "revolve-torus",
    "cut-spheres",
];
const VIEWS: &[(&str, NamedView)] = &[
    ("front", NamedView::Front),
    ("top", NamedView::Top),
    ("right", NamedView::Right),
    ("iso", NamedView::Iso),
];

fn fixture_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
}

fn golden_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("golden")
}

fn fixture_bytes(stem: &str) -> Vec<u8> {
    let path = fixture_dir().join(format!("{stem}.dvp"));
    std::fs::read(&path).unwrap_or_else(|error| panic!("read {}: {error}", path.display()))
}

fn base_view(id: &str, at: [f64; 2], named: NamedView) -> DrawingFeature {
    DrawingFeature::BaseView {
        id: id.to_string(),
        label: None,
        visible: None,
        base_view: BaseViewDef {
            sheet: Ref::new("s1"),
            source: SourceRef {
                doc_id: "part-demo".to_string(),
                kind: SourceKind::Part,
            },
            orientation: ViewOrientation::Named { named },
            scale: None,
            at,
            label_offset: None,
            hidden_lines: None,
            tangent_edges: None,
            algo: None,
            bodies: None,
            instances: None,
            _legacy_centre_marks: None,
        },
    }
}

/// The same base view with hidden lines explicitly turned on.
fn base_view_with_hidden_lines(id: &str, at: [f64; 2], named: NamedView) -> DrawingFeature {
    let mut view = base_view(id, at, named);
    if let DrawingFeature::BaseView { base_view, .. } = &mut view {
        base_view.hidden_lines = Some(true);
    }
    view
}

fn projected_view(id: &str, parent: &str, from: ProjectedSide, offset: f64) -> DrawingFeature {
    DrawingFeature::ProjectedView {
        id: id.to_string(),
        label: None,
        visible: None,
        projected_view: ProjectedViewDef {
            parent: Ref::new(parent),
            from,
            offset: Some(offset),
            shift: None,
            hidden_lines: None,
            tangent_edges: None,
            _legacy_centre_marks: None,
        },
    }
}

fn section_view(
    id: &str,
    parent: &str,
    orientation: LineOrientation,
    position: f64,
    from: Side,
    offset: f64,
) -> DrawingFeature {
    DrawingFeature::SectionView {
        id: id.to_string(),
        label: None,
        visible: None,
        section_view: SectionViewDef {
            parent: Ref::new(parent),
            line: SectionLine::At {
                orientation,
                position,
            },
            from,
            offset,
            letter: None,
            hidden_lines: None,
            uncut: None,
            ends: None,
            at: None,
            label_offset: None,
            line_labels: None,
            last: None,
        },
    }
}

fn detail_view(
    id: &str,
    parent: &str,
    center: [f64; 2],
    radius: f64,
    scale: Ratio,
    at: [f64; 2],
) -> DrawingFeature {
    DrawingFeature::DetailView {
        id: id.to_string(),
        label: None,
        visible: None,
        detail_view: DetailViewDef {
            parent: Ref::new(parent),
            center,
            radius,
            scale,
            sheet: Ref::new("s1"),
            at,
            label_offset: None,
            circle_label: None,
            letter: None,
        },
    }
}

fn text(id: &str, attach: NoteAttach, at: [f64; 2], text: &str) -> DrawingFeature {
    DrawingFeature::Text {
        id: id.to_string(),
        label: None,
        visible: None,
        text: TextDef {
            attach,
            at,
            text: text.to_string(),
        },
    }
}

fn title(text: &str) -> TitleBlock {
    TitleBlock {
        title: text.to_string(),
        number: "DWG-001".to_string(),
        revision: "A".to_string(),
        material: "Steel".to_string(),
        drawn_by: "AB".to_string(),
        checked_by: "CD".to_string(),
        subtitle: "Left hand".to_string(),
        tolerances: "ISO 2768-mK".to_string(),
        surface_finish: "Ra 3.2".to_string(),
        approved_by: "EF".to_string(),
    }
}

fn set_sheet(doc: &mut DrawingDoc, size: SheetSize, scale: Ratio) {
    if let Some(DrawingFeature::Sheet { sheet, .. }) = doc.features.first_mut() {
        *sheet = SheetDef {
            size,
            orientation: Orientation::Landscape,
            scale,
            title_block: title("A&B Bracket"),
        };
    }
}

/// Build a drawing, install one projection per view and derive it.
fn derived(doc: &DrawingDoc, fixtures: &[(&str, &str)]) -> (Deriver, ProjectionStore) {
    derived_with(doc, fixtures, &ResolutionStore::default())
}

fn derived_with(
    doc: &DrawingDoc,
    fixtures: &[(&str, &str)],
    resolutions: &ResolutionStore,
) -> (Deriver, ProjectionStore) {
    let wanted: HashMap<&str, &str> = fixtures.iter().copied().collect();
    let mut store = ProjectionStore::default();
    let mut inserted: Vec<String> = Vec::new();
    // A section request only exists once its parent's projection is stored, so
    // ask again after each pass; this is the host's own two-pass shape.
    loop {
        let requests = projection_requests_with_store(doc, &store, resolutions);
        store.note_requests(&requests);
        let mut progressed = false;
        for request in &requests {
            let Some(stem) = wanted.get(request.view.as_str()) else {
                continue;
            };
            if inserted.contains(&request.view) {
                continue;
            }
            store
                .insert(&request.key, "generation-1", &fixture_bytes(stem))
                .unwrap_or_else(|error| panic!("{}: {error}", request.view));
            inserted.push(request.view.clone());
            progressed = true;
        }
        if !progressed {
            break;
        }
    }
    let mut deriver = Deriver::new();
    deriver.update(doc, &mut store, resolutions);
    (deriver, store)
}

/// Every edge and face query in a fixture answered as itself, so a dimension's
/// anchors resolve against the projection the test drew.
fn all_resolved(name: &str) -> ResolutionStore {
    use drawing_core::resolutions::{ResolutionRow, ResolutionStatus};
    let projection = drawing_core::projection::decode(&fixture_bytes(name))
        .unwrap_or_else(|error| panic!("{name}: {error}"));
    let mut rows = Vec::new();
    for edge in &projection.edges {
        if let Some(query) = projection.edge_query(edge) {
            rows.push(ResolutionRow {
                query: query.to_string(),
                status: ResolutionStatus::Resolved,
                minted: Some(query.to_string()),
                instance: None,
                message: None,
            });
        }
    }
    for face in &projection.faces {
        if let Some(query) = projection.face_query(face) {
            rows.push(ResolutionRow {
                query: query.to_string(),
                status: ResolutionStatus::Resolved,
                minted: Some(query.to_string()),
                instance: None,
                message: None,
            });
        }
    }
    let mut store = ResolutionStore::default();
    store.merge("part-demo", "generation-1", rows);
    store
}

fn anchor(query: &str, role: AnchorRole) -> Anchor {
    Anchor {
        r#ref: query.to_string(),
        instance: None,
        role,
    }
}

fn edge_query(name: &str, index: usize) -> String {
    let projection = drawing_core::projection::decode(&fixture_bytes(name))
        .unwrap_or_else(|error| panic!("{name}: {error}"));
    projection
        .edge_query(&projection.edges[index])
        .expect("the edge is named")
        .to_string()
}

fn face_query(name: &str, index: usize) -> String {
    let projection = drawing_core::projection::decode(&fixture_bytes(name))
        .unwrap_or_else(|error| panic!("{name}: {error}"));
    projection
        .face_query(&projection.faces[index])
        .expect("the face is named")
        .to_string()
}

fn centre_mark(id: &str, view: &str, anchor: Anchor) -> DrawingFeature {
    DrawingFeature::CentreMark {
        id: id.to_string(),
        label: None,
        visible: None,
        centre_mark: drawing_core::doc::features::CentreMarkDef {
            view: Ref::new(view),
            anchor,
            last: None,
        },
    }
}

fn dimension(
    id: &str,
    view: &str,
    kind: DimKind,
    a: Anchor,
    b: Option<Anchor>,
    text_at: [f64; 2],
) -> DrawingFeature {
    DrawingFeature::Dimension {
        id: id.to_string(),
        label: None,
        visible: None,
        dimension: DimensionDef {
            view: Ref::new(view),
            kind,
            along: (kind == DimKind::Linear).then_some(LINEAR_X),
            rays: None,
            space: None,
            a,
            b,
            text_at,
            text: None,
            precision: None,
            tolerance: None,
            last: None,
        },
    }
}

/// A linear dimension along model X: the front view's sheet horizontal.
const LINEAR_X: [f64; 3] = [1.0, 0.0, 0.0];

/// A linear dimension along model Y in a front view, the sheet vertical.
fn vertical_dimension(
    id: &str,
    view: &str,
    a: Anchor,
    b: Option<Anchor>,
    text_at: [f64; 2],
) -> DrawingFeature {
    let mut feature = dimension(id, view, DimKind::Linear, a, b, text_at);
    if let DrawingFeature::Dimension { dimension, .. } = &mut feature {
        dimension.along = Some([0.0, 1.0, 0.0]);
    }
    feature
}

fn normalise(text: &str) -> String {
    let mut out: String = text
        .replace("\r\n", "\n")
        .lines()
        .map(str::trim_end)
        .collect::<Vec<_>>()
        .join("\n");
    out.push('\n');
    out
}

fn compare(name: &str, text: &str) {
    let path = golden_dir().join(name);
    let text = normalise(text);
    if std::env::var("UPDATE_GOLDEN").as_deref() == Ok("1") {
        std::fs::create_dir_all(golden_dir()).expect("create the golden directory");
        std::fs::write(&path, &text).expect("write the golden");
        return;
    }
    let golden = std::fs::read_to_string(&path).unwrap_or_else(|_| {
        panic!(
            "missing golden {}; regenerate with UPDATE_GOLDEN=1 cargo test -p drawing-core --test svg_golden",
            path.display()
        )
    });
    assert_eq!(normalise(&golden), text, "{name} drifted");
}

fn fixture_svg(doc: &DrawingDoc, fixture: &str) -> String {
    let (deriver, _store) = derived(doc, &[("v1", fixture)]);
    let view = deriver.model().views.first().expect("one view");
    let styles = style::table();
    svg::write_svg(
        [420.0, 297.0],
        &[Group {
            key: "view",
            primitives: &view.geometry.primitives,
        }],
        &styles,
        Mode::Export,
    )
}

#[test]
fn every_fixture_view_has_a_golden_svg() {
    for part in PARTS {
        for (view, named) in VIEWS {
            let mut doc = DrawingDoc::new_default();
            doc.features.push(base_view("v1", [210.0, 148.0], *named));
            let stem = format!("{part}-{view}");
            let text = fixture_svg(&doc, &stem);
            compare(&format!("{stem}.svg"), &text);
        }
    }
}

/// A full A3 sheet of the box with a hole, in an authored projection angle or
/// the default one.
fn full_sheet(projection: Option<ProjectionAngle>) -> (Deriver, String) {
    let mut doc = DrawingDoc::new_default();
    doc.projection = projection;
    set_sheet(&mut doc, SheetSize::A3, Ratio::ONE_TO_ONE);
    doc.features
        .push(base_view("v1", [160.0, 180.0], NamedView::Front));
    doc.features
        .push(projected_view("v2", "v1", ProjectedSide::Above, 90.0));
    doc.features
        .push(projected_view("v3", "v1", ProjectedSide::Right, 100.0));
    doc.features
        .push(base_view("v4", [330.0, 180.0], NamedView::Iso));
    doc.features.push(text(
        "n1",
        NoteAttach::View(Ref::new("v1")),
        [-40.0, -30.0],
        "DEBURR ALL EDGES",
    ));
    let (deriver, _store) = derived(
        &doc,
        &[
            ("v1", "box-hole-front"),
            ("v2", "box-hole-top"),
            ("v3", "box-hole-right"),
            ("v4", "box-hole-iso"),
        ],
    );
    let svg = deriver.export_sheet("s1").expect("the sheet exports");
    (deriver, svg)
}

#[test]
fn the_full_sheet_has_its_golden() {
    let (_, svg) = full_sheet(None);
    compare("a3.svg", &svg);
}

#[test]
fn the_full_sheet_carries_its_geometry_in_both_angles() {
    let (first, svg) = full_sheet(None);
    let (third, _) = full_sheet(Some(ProjectionAngle::ThirdAngle));
    let layout = &first.model().sheets[0].layout;
    assert_eq!(
        layout.frame,
        Rect {
            x0: 10.0,
            y0: 10.0,
            x1: 410.0,
            y1: 287.0
        }
    );
    assert_eq!(
        layout.title_block.rect,
        Rect {
            x0: 133.0,
            y0: 10.0,
            x1: 410.0,
            y1: 31.0
        }
    );
    assert_eq!(layout.title_block.cells.len(), 11);
    assert!(title_block::symbol_circle_side(&layout.title_block.symbol) > 0.0);

    let third_layout = &third.model().sheets[0].layout;
    assert_eq!(third_layout.frame, layout.frame);
    assert_eq!(third_layout.title_block.cells, layout.title_block.cells);
    assert!(title_block::symbol_circle_side(&third_layout.title_block.symbol) < 0.0);

    // First angle puts the top view below and the right view left of the
    // front; third angle puts them above and right. The images do not move.
    let at = |model: &drawing_core::render::DrawingModel, id: &str| {
        model
            .views
            .iter()
            .find(|view| view.id == id)
            .expect(id)
            .placement
            .at
    };
    assert!(at(first.model(), "v2")[1] < at(first.model(), "v1")[1]);
    assert!(at(first.model(), "v3")[0] < at(first.model(), "v1")[0]);
    assert!(at(third.model(), "v2")[1] > at(third.model(), "v1")[1]);
    assert!(at(third.model(), "v3")[0] > at(third.model(), "v1")[0]);

    assert!(svg.contains("1:1"), "the scale field is derived");
    assert!(svg.contains("A&amp;B"), "the title is XML-escaped");
    assert!(svg.contains(">1 / 1<"), "the sheet number is derived");
}

#[test]
fn the_box_front_view_has_no_hidden_primitives_after_precedence() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [210.0, 148.0], NamedView::Front));
    let (deriver, _) = derived(&doc, &[("v1", "box-front")]);
    assert_eq!(
        count_style(&deriver, style::HIDDEN),
        0,
        "the four back edges are covered by the front edges"
    );
    assert!(count_style(&deriver, style::VISIBLE) >= 4);
}

#[test]
fn the_box_hole_top_view_keeps_the_non_seam_silhouette() {
    // The hole's two generator silhouettes are hidden lines in this view. The
    // x=24 piece is the periodic face's seam, so R7 keeps it dropped: HLR marks
    // the whole seam hidden, and relabelling it would draw one dashed circle
    // over the bore's visible half. Only a VISIBLE seam silhouette is
    // relabelled (see the cut-spheres front golden).
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view_with_hidden_lines(
        "v1",
        [210.0, 148.0],
        NamedView::Top,
    ));
    let (deriver, _) = derived(&doc, &[("v1", "box-hole-top")]);
    let hidden: Vec<&Primitive> = deriver
        .model()
        .views
        .iter()
        .flat_map(|view| view.geometry.primitives.iter())
        .filter(|primitive| primitive.style().id == style::HIDDEN)
        .collect();
    assert_eq!(hidden.len(), 1, "only the x=16 face outline survives");
    match hidden[0] {
        Primitive::Line { a, b, .. } => {
            assert!(
                (a[0] - b[0]).abs() <= 1e-9,
                "the surviving hidden piece is the hole's generator line"
            );
            let expected = deriver.model().views[0]
                .placement
                .model_to_sheet([16.0, 0.0])[0];
            assert!(
                (a[0] - expected).abs() <= 1e-6,
                "at the silhouette ({expected}), got {a:?}"
            );
        }
        other => panic!("expected the silhouette line, got {other:?}"),
    }
    assert!(
        count_style(&deriver, style::VISIBLE) >= 3,
        "the visible outer rectangle is still there"
    );
}

#[test]
fn the_cylinder_front_view_draws_the_seam_coincident_silhouette() {
    // The +x lateral generator is the periodic face's seam, so OCCT reports it
    // as a sewn piece. Being the visible silhouette, it is relabelled to the
    // owning face's outline instead of dropped, which leaves both generators
    // and both cap lines in the view.
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [210.0, 148.0], NamedView::Front));
    let (deriver, _) = derived(&doc, &[("v1", "cylinder-front")]);
    let visible: Vec<&Primitive> = deriver
        .model()
        .views
        .iter()
        .flat_map(|view| view.geometry.primitives.iter())
        .filter(|primitive| primitive.style().id == style::VISIBLE)
        .collect();
    assert_eq!(visible.len(), 4, "left and right generators plus both caps");
}

#[test]
fn the_cut_spheres_front_view_draws_both_full_sphere_circles() {
    // The report's part: each sphere's left silhouette half is the revolve
    // seam. Relabelled, the front view has four arcs (two halves per sphere),
    // all on the analytic radius, centred on the two sphere centres.
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [210.0, 148.0], NamedView::Front));
    let (deriver, _) = derived(&doc, &[("v1", "cut-spheres-front")]);
    let view = &deriver.model().views[0];
    let mut arcs = Vec::new();
    for primitive in &view.geometry.primitives {
        if primitive.style().id != style::VISIBLE {
            continue;
        }
        match primitive {
            Primitive::Arc { centre, radius, .. } | Primitive::Circle { centre, radius, .. } => {
                arcs.push((*centre, *radius))
            }
            other => panic!("the front view's outline is arcs only, got {other:?}"),
        }
    }
    assert_eq!(arcs.len(), 4, "two halves for each of the two spheres");
    for (centre, radius) in &arcs {
        assert!((*radius - 5.0).abs() <= 1e-9, "the sphere radius");
        let at_zero = view.placement.model_to_sheet([0.0, 0.0]);
        let at_fourteen = view.placement.model_to_sheet([14.0, 0.0]);
        let on_a = (centre[0] - at_zero[0]).abs() <= 1e-6 && (centre[1] - at_zero[1]).abs() <= 1e-6;
        let on_b = (centre[0] - at_fourteen[0]).abs() <= 1e-6
            && (centre[1] - at_fourteen[1]).abs() <= 1e-6;
        assert!(on_a || on_b, "arc centre {centre:?} is not a sphere centre");
    }
}

fn count_style(deriver: &Deriver, id: u32) -> usize {
    deriver
        .model()
        .views
        .iter()
        .flat_map(|view| view.geometry.primitives.iter())
        .filter(|primitive| primitive.style().id == id)
        .count()
}

#[test]
fn a_pending_view_renders_its_placeholder_and_status() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [210.0, 148.0], NamedView::Front));
    let mut store = ProjectionStore::default();
    let mut deriver = Deriver::new();
    deriver.update(&doc, &mut store, &ResolutionStore::default());
    assert!(deriver.status_json().contains("\"pending\""));
    let view = &deriver.model().views[0];
    assert!(view
        .geometry
        .primitives
        .iter()
        .any(|primitive| matches!(primitive, Primitive::Text { text, .. } if text == "PENDING")));
    assert!(view.geometry.picks.iter().any(|(pick, _)| pick == "v:v1"));
}

#[test]
fn a_refused_projection_leaves_the_previous_one_in_place() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [210.0, 148.0], NamedView::Front));
    let requests = projection_requests(&doc);
    let mut store = ProjectionStore::default();
    store.note_requests(&requests);
    let bytes = fixture_bytes("box-front");
    store
        .insert(&requests[0].key, "g1", &bytes)
        .expect("the fixture decodes");
    let mut deriver = Deriver::new();
    deriver.update(&doc, &mut store, &ResolutionStore::default());
    let before = deriver.export_sheet("s1").expect("exports");
    assert!(!before.contains("PENDING"));

    let refused = store.insert(&requests[0].key, "g2", &bytes[..bytes.len() / 2]);
    assert!(refused.is_err());
    deriver.update(&doc, &mut store, &ResolutionStore::default());
    let after = deriver.export_sheet("s1").expect("exports");
    assert_eq!(before, after, "the previous projection still renders");
}

#[test]
fn a_new_request_key_keeps_the_last_projection_and_reads_pending() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [210.0, 148.0], NamedView::Front));
    let requests = projection_requests(&doc);
    let mut store = ProjectionStore::default();
    store.note_requests(&requests);
    store
        .insert(&requests[0].key, "g1", &fixture_bytes("box-front"))
        .expect("the fixture decodes");
    let mut deriver = Deriver::new();
    deriver.update(&doc, &mut store, &ResolutionStore::default());
    let old_key = requests[0].key.clone();

    if let Some(DrawingFeature::BaseView { base_view, .. }) = doc.feature_mut("v1") {
        base_view.orientation = ViewOrientation::Named {
            named: NamedView::Back,
        };
    }
    let new_requests = projection_requests(&doc);
    store.note_requests(&new_requests);
    assert_ne!(new_requests[0].key, old_key);
    deriver.update(&doc, &mut store, &ResolutionStore::default());
    let status = deriver.status_json();
    assert!(status.contains("pending"));
    assert!(status.contains("showing the last projection"));
    assert_eq!(
        count_style(&deriver, style::VISIBLE),
        4,
        "the stale image is still drawn"
    );
}

#[test]
fn a_note_is_xml_escaped_and_moves_with_its_view() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [210.0, 148.0], NamedView::Front));
    doc.features.push(text(
        "n1",
        NoteAttach::View(Ref::new("v1")),
        [5.0, 5.0],
        "<script>&\"'",
    ));
    let (deriver, _) = derived(&doc, &[("v1", "box-front")]);
    let svg = deriver.export_sheet("s1").expect("exports");
    assert!(svg.contains("&lt;script&gt;&amp;&quot;&apos;"));
    assert!(!svg.contains("<script>"));
}

#[test]
fn render_groups_carry_decimal_revisions_and_picks() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [210.0, 148.0], NamedView::Front));
    let (mut deriver, _) = derived(&doc, &[("v1", "box-front")]);
    let groups = deriver.render(Mode::Interactive);
    assert!(groups.len() >= 3, "sheet, view and annotations groups");
    for group in &groups {
        assert!(
            !group.rev.is_empty() && group.rev.chars().all(|c| c.is_ascii_digit()),
            "{} has a decimal u64 rev",
            group.key
        );
    }
    let view = groups
        .iter()
        .find(|group| group.key == "view:v1")
        .expect("the view group");
    assert!(view.svg.contains("data-group=\"view:v1\""));
    assert!(view.svg.contains("data-pick=\"e:v1:"));
    assert!(view.svg.contains("class=\"visible\""));
}

#[test]
fn the_deriver_reuses_a_view_when_its_inputs_do_not_move() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [210.0, 148.0], NamedView::Front));
    doc.features.push(text(
        "n1",
        NoteAttach::View(Ref::new("v1")),
        [5.0, 5.0],
        "first",
    ));
    let (mut deriver, mut store) = derived(&doc, &[("v1", "box-front")]);
    let first = deriver.render(Mode::Interactive);
    let view_rev = first
        .iter()
        .find(|group| group.key == "view:v1")
        .expect("view")
        .rev
        .clone();
    let note_rev = first
        .iter()
        .find(|group| group.key == "annotations:v1")
        .expect("notes")
        .rev
        .clone();

    deriver.update(&doc, &mut store, &ResolutionStore::default());
    let second = deriver.render(Mode::Interactive);
    let view_second = second
        .iter()
        .find(|group| group.key == "view:v1")
        .expect("view")
        .rev
        .clone();
    assert_eq!(view_second, view_rev);

    if let Some(DrawingFeature::Text { text, .. }) = doc.feature_mut("n1") {
        text.text = "second".to_string();
    }
    deriver.update(&doc, &mut store, &ResolutionStore::default());
    let third = deriver.render(Mode::Interactive);
    let view_after = third
        .iter()
        .find(|group| group.key == "view:v1")
        .expect("view")
        .rev
        .clone();
    let note_after = third
        .iter()
        .find(|group| group.key == "annotations:v1")
        .expect("notes")
        .rev
        .clone();
    assert_eq!(
        view_after, view_rev,
        "a note drag re-derives only its group"
    );
    assert_ne!(note_after, note_rev);
}

#[test]
fn an_outline_pick_reports_its_face_and_an_extreme() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(base_view_with_hidden_lines(
        "v1",
        [210.0, 148.0],
        NamedView::Top,
    ));
    let (deriver, _) = derived(&doc, &[("v1", "box-hole-top")]);
    let outline = deriver
        .model()
        .picks
        .iter()
        .find(|(pick, _)| pick.starts_with("o:v1:"))
        .expect("an outline pick");
    let info = deriver
        .model()
        .pick_info(outline.0)
        .expect("the pick is known");
    assert_eq!(info["kind"], "outline");
    assert_eq!(info["view"], "v1");
    assert!(
        info["face"]
            .as_str()
            .is_some_and(|face| face.contains(":cylinderface")),
        "the hole's silhouette names its cylinder face: {info}"
    );
    assert!(info["extreme"].as_str().is_some());
    assert_eq!(info["minted"], info["face"]);
}

#[test]
fn pick_info_answers_each_scheme() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [210.0, 148.0], NamedView::Front));
    doc.features.push(text(
        "n1",
        NoteAttach::View(Ref::new("v1")),
        [5.0, 5.0],
        "note",
    ));
    let (deriver, _) = derived(&doc, &[("v1", "box-front")]);
    let model = deriver.model();
    let edge = model
        .picks
        .keys()
        .find(|pick| pick.starts_with("e:v1:"))
        .expect("an edge pick");
    let info = model.pick_info(edge).expect("edge info");
    assert_eq!(info["kind"], "edge");
    assert_eq!(info["view"], "v1");
    assert!(info["minted"].as_str().is_some());
    let view = model.pick_info("v:v1").expect("view info");
    assert_eq!(view["kind"], "view");
    let note = model.pick_info("n:n1").expect("text info");
    assert_eq!(note["kind"], "text");
    assert_eq!(note["feature"], "n1");
    let title = model.pick_info("t:s1:scale").expect("title info");
    assert_eq!(title["kind"], "title");
    assert_eq!(title["field"], "scale");
}

#[test]
fn a_fixture_view_is_placed_on_the_projection_box_centre() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [210.0, 148.0], NamedView::Front));
    let (deriver, _) = derived(&doc, &[("v1", "box-front")]);
    let view = &deriver.model().views[0];

    // The fixture's own 2D box, computed from its segments rather than read
    // back from the placement.
    let projection =
        drawing_core::projection::decode(&fixture_bytes("box-front")).expect("the fixture decodes");
    let mut min = [f64::INFINITY, f64::INFINITY];
    let mut max = [f64::NEG_INFINITY, f64::NEG_INFINITY];
    for segment in &projection.segments {
        for point in curve_points(&segment.curve) {
            min[0] = min[0].min(point[0]);
            min[1] = min[1].min(point[1]);
            max[0] = max[0].max(point[0]);
            max[1] = max[1].max(point[1]);
        }
    }
    let fixture_centre = [(min[0] + max[0]) * 0.5, (min[1] + max[1]) * 0.5];
    assert!((view.placement.box_centre[0] - fixture_centre[0]).abs() <= 1e-12);
    assert!((view.placement.box_centre[1] - fixture_centre[1]).abs() <= 1e-12);

    // The drawn primitives must be centred on the authored `at`.
    let (drawn_min, drawn_max) = view
        .geometry
        .primitives
        .iter()
        .filter_map(primitive_bounds)
        .fold(
            (
                [f64::INFINITY, f64::INFINITY],
                [f64::NEG_INFINITY, f64::NEG_INFINITY],
            ),
            |(mut min, mut max), (low, high)| {
                min[0] = min[0].min(low[0]);
                min[1] = min[1].min(low[1]);
                max[0] = max[0].max(high[0]);
                max[1] = max[1].max(high[1]);
                (min, max)
            },
        );
    let drawn_centre = [
        (drawn_min[0] + drawn_max[0]) * 0.5,
        (drawn_min[1] + drawn_max[1]) * 0.5,
    ];
    assert!((drawn_centre[0] - 210.0).abs() <= 1e-9, "{drawn_centre:?}");
    assert!((drawn_centre[1] - 148.0).abs() <= 1e-9, "{drawn_centre:?}");
    assert!((drawn_max[0] - drawn_min[0] - 10.0).abs() <= 1e-9);
    assert!((drawn_max[1] - drawn_min[1] - 20.0).abs() <= 1e-9);
}

fn full_sweep(delta: f64) -> f64 {
    let sweep = delta.rem_euclid(std::f64::consts::TAU);
    if sweep <= 1e-12 {
        std::f64::consts::TAU
    } else {
        sweep
    }
}

fn curve_points(curve: &drawing_core::projection::Curve2d) -> Vec<[f64; 2]> {
    use drawing_core::projection::Curve2d;
    match curve {
        Curve2d::Line { p0, p1 } => vec![*p0, *p1],
        Curve2d::Arc {
            center,
            radius,
            angle_start,
            angle_end,
        } => {
            let sweep = full_sweep(angle_end - angle_start);
            (0..=64)
                .map(|step| {
                    let angle = angle_start + sweep * step as f64 / 64.0;
                    [
                        center[0] + radius * angle.cos(),
                        center[1] + radius * angle.sin(),
                    ]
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
            let sweep = full_sweep(t1 - t0);
            (0..=64)
                .map(|step| {
                    let t = t0 + sweep * step as f64 / 64.0;
                    let (sin_r, cos_r) = rotation.sin_cos();
                    let (sin_t, cos_t) = t.sin_cos();
                    [
                        center[0] + a * cos_t * cos_r - b * sin_t * sin_r,
                        center[1] + a * cos_t * sin_r + b * sin_t * cos_r,
                    ]
                })
                .collect()
        }
        Curve2d::Polyline { points } => points.clone(),
    }
}

fn primitive_bounds(primitive: &Primitive) -> Option<([f64; 2], [f64; 2])> {
    let mut min = [f64::INFINITY, f64::INFINITY];
    let mut max = [f64::NEG_INFINITY, f64::NEG_INFINITY];
    let mut include = |point: [f64; 2]| {
        min[0] = min[0].min(point[0]);
        min[1] = min[1].min(point[1]);
        max[0] = max[0].max(point[0]);
        max[1] = max[1].max(point[1]);
    };
    match primitive {
        Primitive::Line { a, b, .. } => {
            include(*a);
            include(*b);
        }
        Primitive::Arc {
            centre,
            radius,
            start_angle,
            end_angle,
            ..
        } => {
            let sweep = full_sweep(end_angle - start_angle);
            for step in 0..=64 {
                let angle = start_angle + sweep * step as f64 / 64.0;
                include([
                    centre[0] + radius * angle.cos(),
                    centre[1] + radius * angle.sin(),
                ]);
            }
        }
        Primitive::Circle { centre, radius, .. } => {
            include([centre[0] - radius, centre[1] - radius]);
            include([centre[0] + radius, centre[1] + radius]);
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
            let sweep = full_sweep(end_angle - start_angle);
            for step in 0..=64 {
                let t = start_angle + sweep * step as f64 / 64.0;
                let (sin_r, cos_r) = rotation.sin_cos();
                let (sin_t, cos_t) = t.sin_cos();
                include([
                    centre[0] + a * cos_t * cos_r - b * sin_t * sin_r,
                    centre[1] + a * cos_t * sin_r + b * sin_t * cos_r,
                ]);
            }
        }
        Primitive::LwPolyline { points, .. } => {
            for point in points {
                include(*point);
            }
        }
        Primitive::Spline { poles, .. } => {
            for point in poles {
                include(*point);
            }
        }
        Primitive::Text { .. } => return None,
    }
    Some((min, max))
}

#[test]
fn every_fixture_frame_is_the_named_view_request_frame() {
    for part in PARTS {
        for (view, named) in VIEWS {
            let stem = format!("{part}-{view}");
            let projection =
                drawing_core::projection::decode(&fixture_bytes(&stem)).expect("decodes");
            let expected = drawing_core::frames::ViewFrame::named(*named).request_frame();
            assert_eq!(projection.frame, expected, "{stem}: stored frame differs");
        }
    }
}

#[test]
fn the_fixture_set_is_complete() {
    for part in PARTS {
        for (view, _) in VIEWS {
            let stem = format!("{part}-{view}");
            assert!(
                fixture_dir().join(format!("{stem}.dvp")).is_file(),
                "missing fixture {stem}.dvp"
            );
        }
    }
    // The goldens use the default angle rather than an authored one.
    assert_eq!(
        DrawingDoc::new_default().effective_projection(),
        ProjectionAngle::FirstAngle
    );
}

/// A dimensioned A3 sheet: a width, a height, a diameter, a radius and the
/// derived centre marks on one front view.
fn dimensioned_drawing() -> (DrawingDoc, Deriver) {
    let mut doc = DrawingDoc::new_default();
    set_sheet(&mut doc, SheetSize::A3, Ratio::ONE_TO_ONE);
    doc.features
        .push(base_view("v1", [200.0, 150.0], NamedView::Front));
    let left = edge_query("box-hole-front", 5);
    let right = edge_query("box-hole-front", 8);
    let bottom = edge_query("box-hole-front", 1);
    let top = edge_query("box-hole-front", 9);
    let hole = edge_query("box-hole-front", 12);
    doc.features.push(dimension(
        "d1",
        "v1",
        DimKind::Linear,
        anchor(&left, AnchorRole::Mid),
        Some(anchor(&right, AnchorRole::Mid)),
        [20.0, -20.0],
    ));
    doc.features.push(vertical_dimension(
        "d2",
        "v1",
        anchor(&bottom, AnchorRole::Whole),
        Some(anchor(&top, AnchorRole::Whole)),
        [-20.0, 15.0],
    ));
    doc.features.push(dimension(
        "d3",
        "v1",
        DimKind::Diameter,
        anchor(&hole, AnchorRole::Whole),
        None,
        [50.0, 20.0],
    ));
    doc.features.push(dimension(
        "d4",
        "v1",
        DimKind::Radius,
        anchor(&hole, AnchorRole::Whole),
        None,
        [-15.0, 25.0],
    ));
    let resolutions = all_resolved("box-hole-front");
    let (deriver, _store) = derived_with(&doc, &[("v1", "box-hole-front")], &resolutions);
    (doc, deriver)
}

#[test]
fn the_dimensioned_sheet_has_its_golden() {
    let (_doc, deriver) = dimensioned_drawing();
    let svg = deriver.export_sheet("s1").expect("the sheet exports");
    compare("a3-dimensions.svg", &svg);
}

#[test]
fn interactive_groups_use_current_color_while_export_stays_black_on_white() {
    let (_doc, mut deriver) = dimensioned_drawing();
    let groups = deriver.render(Mode::Interactive);
    for group in &groups {
        assert!(
            !group.svg.contains("#000000"),
            "interactive group {} keeps export ink: {}",
            group.key,
            group.svg
        );
    }
    let dimensions = groups
        .iter()
        .find(|group| group.key == "dimensions:v1")
        .expect("the dimensions group");
    assert!(
        dimensions
            .svg
            .contains("fill=\"currentColor\" stroke=\"currentColor\""),
        "the DIM arrowheads follow the canvas ink: {}",
        dimensions.svg
    );
    assert!(
        dimensions.svg.contains("fill=\"currentColor\">"),
        "dimension text follows the canvas ink: {}",
        dimensions.svg
    );
    let exported = deriver.export_sheet("s1").expect("the sheet exports");
    assert!(exported.contains("fill=\"#ffffff\""));
    assert!(exported.contains("stroke=\"#000000\""));
    assert!(!exported.contains("currentColor"));
}

fn section_detail_sheet() -> String {
    let mut doc = DrawingDoc::new_default();
    set_sheet(&mut doc, SheetSize::A3, Ratio::ONE_TO_ONE);
    doc.features
        .push(base_view("v1", [140.0, 180.0], NamedView::Front));
    doc.features.push(section_view(
        "v2",
        "v1",
        LineOrientation::Vertical,
        0.0,
        Side::Right,
        90.0,
    ));
    doc.features.push(detail_view(
        "d1",
        "v1",
        [0.0, 0.0],
        12.0,
        Ratio(5, 1),
        [330.0, 120.0],
    ));
    let (deriver, _store) = derived(
        &doc,
        &[("v1", "box-hole-front"), ("v2", "box-hole-section")],
    );
    deriver.export_sheet("s1").expect("the sheet exports")
}

#[test]
fn the_section_and_detail_sheet_has_its_golden() {
    compare("a3-section-detail.svg", &section_detail_sheet());
}

/// An L, a U and a ring cut across: one body per hatch pattern, outlines whose
/// arcs are walked both ways, and a hole.
#[test]
fn the_section_of_three_profiles_has_its_golden() {
    let mut doc = DrawingDoc::new_default();
    set_sheet(&mut doc, SheetSize::A3, Ratio::ONE_TO_ONE);
    doc.features
        .push(base_view("v1", [200.0, 110.0], NamedView::Top));
    doc.features.push(section_view(
        "v2",
        "v1",
        LineOrientation::Horizontal,
        0.0,
        Side::Below,
        90.0,
    ));
    let (deriver, _store) = derived(
        &doc,
        &[
            ("v1", "section-profiles-top"),
            ("v2", "section-profiles-section"),
        ],
    );
    compare(
        "a3-section-profiles.svg",
        &deriver.export_sheet("s1").expect("the sheet exports"),
    );
}

#[test]
fn the_section_view_hatches_both_sides_of_the_hole() {
    let mut doc = DrawingDoc::new_default();
    set_sheet(&mut doc, SheetSize::A3, Ratio::ONE_TO_ONE);
    doc.features
        .push(base_view("v1", [140.0, 180.0], NamedView::Front));
    doc.features.push(section_view(
        "v2",
        "v1",
        LineOrientation::Vertical,
        0.0,
        Side::Right,
        90.0,
    ));
    let (deriver, _store) = derived(
        &doc,
        &[("v1", "box-hole-front"), ("v2", "box-hole-section")],
    );
    let hatches = deriver
        .model()
        .views
        .iter()
        .find(|view| view.id == "v2")
        .expect("the section")
        .geometry
        .primitives
        .iter()
        .filter(|primitive| primitive.style().id == style::HATCH)
        .count();
    assert!(hatches >= 4, "two regions are hatched: {hatches} lines");
    let svg = deriver.export_sheet("s1").expect("exports");
    assert!(svg.contains("A-A&apos;"), "the section label");
}

#[test]
fn a_detail_dimension_equals_the_same_dimension_in_the_parent() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [140.0, 180.0], NamedView::Front));
    doc.features.push(detail_view(
        "dv1",
        "v1",
        [0.0, 0.0],
        12.0,
        Ratio(5, 1),
        [330.0, 120.0],
    ));
    let hole = edge_query("box-hole-front", 12);
    doc.features.push(dimension(
        "d1",
        "v1",
        DimKind::Diameter,
        anchor(&hole, AnchorRole::Whole),
        None,
        [20.0, 20.0],
    ));
    doc.features.push(dimension(
        "d2",
        "dv1",
        DimKind::Diameter,
        anchor(&hole, AnchorRole::Whole),
        None,
        [0.0, 20.0],
    ));
    let resolutions = all_resolved("box-hole-front");
    let (deriver, _store) = derived_with(&doc, &[("v1", "box-hole-front")], &resolutions);
    let rows: serde_json::Value =
        serde_json::from_str(&deriver.dimension_json()).expect("the rows are JSON");
    let parent = &rows[0];
    let detail = &rows[1];
    assert_eq!(parent["status"], "ok", "{rows}");
    assert_eq!(detail["status"], "ok", "{rows}");
    assert_eq!(
        detail["value"], parent["value"],
        "a detail prints the model value"
    );
    assert_eq!(detail["text"], parent["text"]);
    assert!(
        deriver
            .export_sheet("s1")
            .expect("exports")
            .contains("A (5:1)"),
        "the detail label names its own scale"
    );

    // The detail's pieces are the parent's picture clipped to the circle and
    // enlarged about its centre: nothing drawn lies outside the 5:1 circle. The
    // border is that circle, so only its bounding corners do.
    let detail = deriver
        .model()
        .views
        .iter()
        .find(|view| view.id == "dv1")
        .expect("the detail view");
    assert!(!detail.geometry.primitives.is_empty());
    let is_border = |pick: Option<&str>| pick == Some("v:dv1");
    for primitive in &detail.geometry.primitives {
        if is_border(primitive.style().pick.as_deref()) {
            continue;
        }
        let Some((min, max)) = primitive_bounds(primitive) else {
            continue;
        };
        for corner in [min, [min[0], max[1]], [max[0], min[1]], max] {
            let distance = ((corner[0] - detail.placement.at[0]).powi(2)
                + (corner[1] - detail.placement.at[1]).powi(2))
            .sqrt();
            assert!(
                distance <= 60.0 + 1e-6,
                "{corner:?} is outside the detail circle"
            );
        }
    }
}

#[test]
fn the_dimensioned_sheet_writes_pdf_and_dxf() {
    let (doc, deriver) = dimensioned_drawing();
    let title = match doc.features.first() {
        Some(DrawingFeature::Sheet { sheet, .. }) => sheet.title_block.title.clone(),
        _ => panic!("the default drawing has a sheet"),
    };
    let pdf = deriver.export_pdf(&title).expect("the PDF exports");
    let text = String::from_utf8(pdf.bytes).expect("the PDF is ASCII");
    assert!(text.starts_with("%PDF-1.4\n"));
    assert!(text.contains("/Title (A&B Bracket)"));
    assert!(text.contains("/Producer (Oversolved)"));
    assert!(pdf.notes.is_empty(), "the A3 text is WinAnsi-clean");

    let dxf = deriver.export_dxf("s1", None).expect("the DXF exports");
    let dxf = String::from_utf8(dxf).expect("the DXF is UTF-8");
    assert!(dxf.contains("$ACADVER\n1\nAC1015\n"));
    assert!(dxf.contains("2\nVISIBLE\n"));
    assert!(dxf.contains("2\nHIDDEN\n"));
    assert!(dxf.contains("2\nCENTER\n"));
    assert!(
        dxf.contains("2\nCENTER_SYMBOL\n"),
        "the symbol's centre lines carry their own scaled linetype"
    );
    assert!(dxf.contains("6\nCENTER_SYMBOL\n"));
    assert!(dxf.contains("2\nDIM\n"));
    assert!(dxf.contains("0\nSOLID\n"), "the arrowheads are filled");
    assert_eq!(
        dxf.matches("0\nHATCH\n").count(),
        4,
        "the mark's four outlines are filled"
    );
    assert!(dxf.contains("0\nTEXT\n"), "the dimension text prints");
    assert!(dxf.contains("2\nDASHED\n"), "the hidden layer is dashed");
}

#[test]
fn every_export_of_a_drafted_sheet_carries_two_line_weights() {
    // Hundredths of a millimetre, the unit a DXF layer states its weight in.
    // The title block's mark is a fill with no outline, so its zero is no line.
    let two_weights = BTreeSet::from([25, 50]);
    let hundredths = |mm: f64| (mm * 100.0).round() as i64;
    let (_doc, deriver) = dimensioned_drawing();

    let svg = deriver.export_sheet("s1").expect("the SVG exports");
    for line in svg
        .lines()
        .filter(|line| line.contains("stroke-width=\"0\""))
    {
        assert!(
            !line.contains("fill=\"none\""),
            "a line of no width: {line}"
        );
    }
    let svg_weights: BTreeSet<i64> = svg
        .split("stroke-width=\"")
        .skip(1)
        .map(|rest| rest.split('"').next().expect("a closing quote"))
        .map(|width| hundredths(width.parse().expect("a width")))
        .filter(|weight| *weight != 0)
        .collect();
    assert_eq!(svg_weights, two_weights, "SVG");

    let pdf = deriver.export_pdf("Weights").expect("the PDF exports");
    let pdf = String::from_utf8(pdf.bytes).expect("the PDF is ASCII");
    let pdf_weights: BTreeSet<i64> = pdf
        .lines()
        .filter_map(|line| line.strip_suffix(" w")?.parse::<f64>().ok())
        .map(|points| hundredths(points * 25.4 / 72.0))
        .filter(|weight| *weight != 0)
        .collect();
    assert_eq!(pdf_weights, two_weights, "PDF");

    let dxf = deriver.export_dxf("s1", None).expect("the DXF exports");
    let dxf = String::from_utf8(dxf).expect("the DXF is UTF-8");
    let weight_of = |layer: &str| -> &str {
        let (_, record) = dxf
            .split_once(&format!("AcDbLayerTableRecord\n2\n{layer}\n"))
            .unwrap_or_else(|| panic!("the {layer} layer is written"));
        let (_, weight) = record.split_once("\n370\n").expect("a lineweight");
        weight.lines().next().expect("a lineweight value")
    };
    for (layer, weight) in [
        ("VISIBLE", "50"),
        ("FRAME", "50"),
        ("DIM", "25"),
        ("TITLE", "25"),
    ] {
        assert_eq!(weight_of(layer), weight, "DXF layer {layer}");
    }
}

/// Every text of an exported SVG with its cap height in hundredths of a
/// millimetre, the unit the size table is compared in.
fn text_sizes(svg: &str) -> Vec<(String, i64)> {
    // Helvetica's cap height over its em, which the writer divides out.
    const CAP: f64 = 0.718;
    svg.lines()
        .filter(|line| line.starts_with("<text"))
        .map(|line| {
            let (_, rest) = line.split_once("font-size=\"").expect("a font size");
            let (size, rest) = rest.split_once('"').expect("a closing quote");
            let body = rest.split_once('>').expect("a text body").1;
            let body = body.split("</text>").next().expect("a body");
            let size: f64 = size.parse().expect("a font size");
            (body.to_string(), (size * CAP * 100.0).round() as i64)
        })
        .collect()
}

#[test]
fn every_text_of_a_sheet_draws_at_a_size_from_the_table() {
    let mut doc = DrawingDoc::new_default();
    set_sheet(&mut doc, SheetSize::A3, Ratio::ONE_TO_ONE);
    doc.features
        .push(base_view("v1", [140.0, 180.0], NamedView::Front));
    doc.features.push(section_view(
        "v2",
        "v1",
        LineOrientation::Vertical,
        0.0,
        Side::Right,
        90.0,
    ));
    doc.features.push(detail_view(
        "v3",
        "v1",
        [0.0, 0.0],
        12.0,
        Ratio(5, 1),
        [330.0, 120.0],
    ));
    doc.features
        .push(base_view("v4", [60.0, 60.0], NamedView::Top));
    doc.features.push(text(
        "n1",
        NoteAttach::View(Ref::new("v1")),
        [-40.0, -30.0],
        "DEBURR",
    ));
    let mut toleranced = dimension(
        "d1",
        "v1",
        DimKind::Diameter,
        anchor(&edge_query("box-hole-front", 12), AnchorRole::Whole),
        None,
        [50.0, 20.0],
    );
    if let DrawingFeature::Dimension { dimension, .. } = &mut toleranced {
        dimension.tolerance = Some(Tolerance::Deviation {
            upper: 0.25,
            lower: -0.125,
        });
        dimension.precision = Some(3);
    }
    doc.features.push(toleranced);
    // The top view has no projection, so it stays the pending placeholder.
    let (deriver, _store) = derived_with(
        &doc,
        &[("v1", "box-hole-front"), ("v2", "box-hole-section")],
        &all_resolved("box-hole-front"),
    );
    let svg = deriver.export_sheet("s1").expect("the sheet exports");
    let sizes = text_sizes(&svg);
    let of = |wanted: &str| -> BTreeSet<i64> {
        let found: BTreeSet<i64> = sizes
            .iter()
            .filter(|(body, _)| body == wanted)
            .map(|(_, size)| *size)
            .collect();
        assert!(!found.is_empty(), "no text {wanted:?} in {sizes:?}");
        found
    };
    for (body, size) in [
        ("Material", 180),
        ("+0.250", 250),
        ("DEBURR", 350),
        ("PENDING", 350),
        ("Steel", 250),
        ("Left hand", 250),
        ("A&amp;B Bracket", 500),
        ("A-A&apos;", 500),
        ("B (5:1)", 500),
        ("B", 500),
    ] {
        assert_eq!(of(body), BTreeSet::from([size]), "{body}");
    }
    let diameter = sizes
        .iter()
        .find(|(body, _)| body.starts_with('\u{00d8}') || body.starts_with('\u{2300}'))
        .unwrap_or_else(|| panic!("no diameter value in {sizes:?}"));
    assert_eq!(diameter.1, 350, "a dimension value");
    let all: BTreeSet<i64> = sizes.iter().map(|(_, size)| *size).collect();
    assert_eq!(all, BTreeSet::from([180, 250, 350, 500]));
}

#[test]
fn the_drafted_sheet_exports_only_its_visible_layer_for_a_profiled_round_trip() {
    let (_doc, deriver) = dimensioned_drawing();
    let dxf = deriver
        .export_dxf("s1", Some(&["VISIBLE".to_string()]))
        .expect("the DXF exports");
    let text = String::from_utf8(dxf).expect("the DXF is UTF-8");
    assert!(!text.contains("0\nSOLID\n"));
    assert!(!text.contains("0\nELLIPSE\n"));
    assert!(!text.contains("0\nTEXT\n"));
    assert!(!text.contains("2\nHIDDEN\n"));
}

#[test]
fn a_dimensioned_view_reports_its_values_and_marks() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [200.0, 150.0], NamedView::Front));
    let left = edge_query("box-hole-front", 5);
    let right = edge_query("box-hole-front", 8);
    doc.features.push(dimension(
        "d1",
        "v1",
        DimKind::Linear,
        anchor(&left, AnchorRole::Mid),
        Some(anchor(&right, AnchorRole::Mid)),
        [20.0, -20.0],
    ));
    let resolutions = all_resolved("box-hole-front");
    let (deriver, _store) = derived_with(&doc, &[("v1", "box-hole-front")], &resolutions);
    let rows: serde_json::Value =
        serde_json::from_str(&deriver.dimension_json()).expect("the rows are JSON");
    let row = &rows[0];
    assert_eq!(row["id"], "d1");
    assert_eq!(row["status"], "ok");
    assert_eq!(row["value"], 40.0);
    assert_eq!(row["text"], "40");

    let statuses: Vec<_> = deriver
        .model()
        .statuses
        .iter()
        .map(|row| (row.id.as_str(), row.kind, row.status))
        .collect();
    assert!(statuses.contains(&("d1", "dimension", "ok")));

    let dimensions = deriver
        .model()
        .views
        .iter()
        .find(|view| view.id == "v1")
        .expect("the view")
        .dimensions
        .clone();
    assert!(
        !dimensions.primitives.is_empty(),
        "the box dimension is drawn in the dimensions group"
    );
}

#[test]
fn a_dimension_without_an_answer_is_grey_and_names_its_view() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [200.0, 150.0], NamedView::Front));
    doc.features.push(dimension(
        "d1",
        "v1",
        DimKind::Linear,
        anchor("q-lost", AnchorRole::Mid),
        Some(anchor("q-gone", AnchorRole::Mid)),
        [20.0, -20.0],
    ));
    let resolutions = ResolutionStore::default();
    let (deriver, _store) = derived_with(&doc, &[("v1", "box-hole-front")], &resolutions);
    let rows: serde_json::Value =
        serde_json::from_str(&deriver.dimension_json()).expect("the rows are JSON");
    assert_eq!(rows[0]["status"], "pending");
    let status = deriver
        .model()
        .statuses
        .iter()
        .find(|row| row.id == "d1")
        .expect("the dimension status");
    assert_eq!(status.kind, "dimension");
    assert_eq!(status.status, "pending");
    assert_eq!(
        status.message.as_deref(),
        Some("Dimension 1 in Base view 1 waits for the projection")
    );
    assert!(
        deriver
            .model()
            .views
            .iter()
            .find(|view| view.id == "v1")
            .expect("the view")
            .dimensions
            .primitives
            .iter()
            .all(|primitive| !matches!(primitive, Primitive::Line { .. })),
        "no derived centre marks draw while the dimension waits"
    );
}

#[test]
fn the_outline_extreme_of_a_cylinder_is_its_radius_across() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [200.0, 150.0], NamedView::Front));
    let projection = drawing_core::projection::decode(&fixture_bytes("cylinder-front"))
        .expect("the fixture decodes");
    let cylinder = projection
        .face_query(&projection.faces[2])
        .expect("the face is named")
        .to_string();
    doc.features.push(dimension(
        "d1",
        "v1",
        DimKind::Diameter,
        anchor(
            &cylinder,
            AnchorRole::Outline {
                extreme: Extreme::XMin,
            },
        ),
        Some(anchor(
            &cylinder,
            AnchorRole::Outline {
                extreme: Extreme::XMax,
            },
        )),
        [0.0, -10.0],
    ));
    let resolutions = all_resolved("cylinder-front");
    let (deriver, _store) = derived_with(&doc, &[("v1", "cylinder-front")], &resolutions);
    let rows: serde_json::Value =
        serde_json::from_str(&deriver.dimension_json()).expect("the rows are JSON");
    assert_eq!(rows[0]["value"], 10.0);
    assert_eq!(rows[0]["text"], "\u{00d8}10");
}

#[test]
fn a_view_with_no_centre_mark_features_draws_no_centre_strokes() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [200.0, 150.0], NamedView::Front));
    let (deriver, _store) = derived(&doc, &[("v1", "box-hole-front")]);
    let view = deriver
        .model()
        .views
        .iter()
        .find(|view| view.id == "v1")
        .expect("the view");
    assert!(
        view.dimensions.primitives.iter().all(|primitive| {
            primitive.style().id != style::CENTER_MARK && primitive.style().id != style::CENTER
        }),
        "no authored mark means no centre strokes"
    );
}

#[test]
fn a_scale_change_moves_the_dimensions_group_but_not_its_value() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [200.0, 150.0], NamedView::Front));
    let left = edge_query("box-hole-front", 5);
    let right = edge_query("box-hole-front", 8);
    doc.features.push(dimension(
        "d1",
        "v1",
        DimKind::Linear,
        anchor(&left, AnchorRole::Mid),
        Some(anchor(&right, AnchorRole::Mid)),
        [20.0, -20.0],
    ));
    let resolutions = all_resolved("box-hole-front");
    let (before, _store) = derived_with(&doc, &[("v1", "box-hole-front")], &resolutions);
    let view = |deriver: &Deriver| {
        deriver
            .model()
            .views
            .iter()
            .find(|view| view.id == "v1")
            .expect("the view")
            .clone()
    };
    let rev_before = view(&before).dimensions_rev;
    let value_before = before
        .model()
        .dimension_reports
        .iter()
        .find(|row| row.id == "d1")
        .and_then(|row| row.value)
        .expect("a value");

    if let Some(DrawingFeature::BaseView { base_view, .. }) = doc.feature_mut("v1") {
        base_view.scale = Some(Ratio(1, 2));
    }
    let (after, _store) = derived_with(&doc, &[("v1", "box-hole-front")], &resolutions);
    assert_ne!(
        view(&after).dimensions_rev,
        rev_before,
        "the drawn geometry follows the view scale"
    );
    assert_eq!(
        after
            .model()
            .dimension_reports
            .iter()
            .find(|row| row.id == "d1")
            .and_then(|row| row.value),
        Some(value_before),
        "a dimension prints the true size at any scale"
    );
}

#[test]
fn renaming_a_dimension_moves_its_group_and_its_message() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [200.0, 150.0], NamedView::Front));
    doc.features.push(dimension(
        "d1",
        "v1",
        DimKind::Linear,
        anchor("q-lost", AnchorRole::Mid),
        Some(anchor("q-gone", AnchorRole::Mid)),
        [20.0, -20.0],
    ));
    let resolutions = ResolutionStore::default();
    let (before, _store) = derived_with(&doc, &[("v1", "box-hole-front")], &resolutions);
    let rev = |deriver: &Deriver| {
        deriver
            .model()
            .views
            .iter()
            .find(|view| view.id == "v1")
            .expect("the view")
            .dimensions_rev
    };
    let rev_before = rev(&before);
    if let Some(DrawingFeature::Dimension { label, .. }) = doc.feature_mut("d1") {
        *label = Some("Width".to_string());
    }
    let (after, _store) = derived_with(&doc, &[("v1", "box-hole-front")], &resolutions);
    assert_ne!(rev(&after), rev_before, "a rename moves the group");
    let message = after
        .model()
        .statuses
        .iter()
        .find(|row| row.id == "d1")
        .and_then(|row| row.message.clone())
        .expect("a message");
    assert!(message.starts_with("Width in "), "{message}");
}

#[test]
fn a_bodies_change_moves_the_dimensions_group_and_drops_the_marks() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [200.0, 150.0], NamedView::Front));
    let hole = edge_query("box-hole-front", 12);
    doc.features
        .push(centre_mark("m1", "v1", anchor(&hole, AnchorRole::Center)));
    let resolutions = all_resolved("box-hole-front");
    let (before, _store) = derived_with(&doc, &[("v1", "box-hole-front")], &resolutions);
    let view = |deriver: &Deriver| {
        deriver
            .model()
            .views
            .iter()
            .find(|view| view.id == "v1")
            .expect("the view")
            .clone()
    };
    assert!(
        !view(&before).dimensions.primitives.is_empty(),
        "the hole has an authored mark"
    );
    let rev_before = view(&before).dimensions_rev;

    if let Some(DrawingFeature::BaseView { base_view, .. }) = doc.feature_mut("v1") {
        base_view.bodies = Some(vec!["body_other".to_string()]);
    }
    let (after, _store) = derived_with(&doc, &[("v1", "box-hole-front")], &resolutions);
    let view_after = view(&after);
    assert_ne!(
        view_after.dimensions_rev, rev_before,
        "the shown bodies are part of the group's input"
    );
    assert!(
        view_after.dimensions.primitives.is_empty(),
        "a mark outside the shown bodies is not drawn"
    );
}

#[test]
fn a_centre_mark_on_a_face_on_circle_draws_a_cross_past_the_circle() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [200.0, 150.0], NamedView::Front));
    let hole = edge_query("box-hole-front", 12);
    doc.features
        .push(centre_mark("m1", "v1", anchor(&hole, AnchorRole::Center)));
    let resolutions = all_resolved("box-hole-front");
    let (deriver, _store) = derived_with(&doc, &[("v1", "box-hole-front")], &resolutions);
    let view = deriver
        .model()
        .views
        .iter()
        .find(|view| view.id == "v1")
        .expect("the view");
    let projection = drawing_core::projection::decode(&fixture_bytes("box-hole-front"))
        .expect("the fixture decodes");
    let drawing_core::projection::EdgeGeom::Circle { radius, .. } = &projection.edges[12].geom
    else {
        panic!("edge 12 is the hole circle");
    };
    let expected = 2.0 * (radius * view.placement.scale + style::CENTRE_MARK_ARM_MM);
    let ends = centre_mark_ends(&view.dimensions.primitives);
    for axis in [0, 1] {
        let length = extent(&ends, axis);
        assert!((length - expected).abs() <= 1e-9, "{length} != {expected}");
    }
}

/// Both ends of every piece the centre mark `m1` paints.
fn centre_mark_ends(primitives: &[Primitive]) -> Vec<[f64; 2]> {
    let mut ends = Vec::new();
    for primitive in primitives {
        if primitive.style().id != style::CENTER_MARK {
            continue;
        }
        let Primitive::Line { a, b, style } = primitive else {
            panic!("a centre mark is lines, got {primitive:?}");
        };
        assert_eq!(style.pick.as_deref(), Some("m:m1"));
        ends.extend([*a, *b]);
    }
    assert!(!ends.is_empty(), "the mark draws");
    ends
}

/// How far the points spread along one sheet axis.
fn extent(points: &[[f64; 2]], axis: usize) -> f64 {
    let (low, high) = points
        .iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(low, high), point| {
            (low.min(point[axis]), high.max(point[axis]))
        });
    high - low
}

/// The kernel stores a pin's or a hole's axis with its origin at one end, so
/// the origin must not decide how far the line runs to either side.
#[test]
fn a_centre_line_passes_both_ends_of_its_face_by_the_overshoot() {
    for (what, name, named, low, high) in [
        ("a pin", "cylinder-front", NamedView::Front, 0.0, 20.0),
        ("a through hole", "box-hole-top", NamedView::Top, -10.0, 0.0),
        (
            "a blind hole",
            "threaded-plate-top",
            NamedView::Top,
            0.0,
            12.0,
        ),
    ] {
        let projection = drawing_core::projection::decode(&fixture_bytes(name))
            .unwrap_or_else(|error| panic!("{name}: {error}"));
        let face = projection
            .faces
            .iter()
            .position(|face| matches!(face.facts, SurfaceFacts::Cylinder { .. }))
            .expect("a cylinder");
        let mut doc = DrawingDoc::new_default();
        doc.features.push(base_view("v1", [200.0, 150.0], named));
        let axis = anchor(&face_query(name, face), AnchorRole::Axis);
        doc.features.push(centre_mark("m1", "v1", axis));
        let (deriver, _store) = derived_with(&doc, &[("v1", name)], &all_resolved(name));
        let view = deriver
            .model()
            .views
            .iter()
            .find(|view| view.id == "v1")
            .expect("the view");
        let ends = centre_mark_ends(&view.dimensions.primitives);
        assert!(extent(&ends, 0) <= 1e-9, "{what}: one line along the axis");
        let heights = || ends.iter().map(|end| end[1]);
        let drawn = [
            heights().fold(f64::INFINITY, f64::min),
            heights().fold(f64::NEG_INFINITY, f64::max),
        ];
        let sheet = |y: f64| view.placement.model_to_sheet([0.0, y])[1];
        let expected = [
            sheet(low) - style::CENTRE_LINE_OVERSHOOT_MM,
            sheet(high) + style::CENTRE_LINE_OVERSHOOT_MM,
        ];
        assert!(
            (drawn[0] - expected[0]).abs() <= 1e-9 && (drawn[1] - expected[1]).abs() <= 1e-9,
            "{what}: {drawn:?} != {expected:?}"
        );
    }
}

#[test]
fn an_unresolved_centre_mark_that_never_stood_draws_nothing_and_reports_its_status() {
    const LOST: &str =
        "Centre mark 1 in Base view 1 lost its reference. Delete it and insert a new one.";
    use drawing_core::resolutions::{ResolutionRow, ResolutionStatus};

    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [200.0, 150.0], NamedView::Front));
    doc.features.push(centre_mark(
        "m1",
        "v1",
        anchor("q-lost", AnchorRole::Center),
    ));
    let mut resolutions = ResolutionStore::default();
    resolutions.merge(
        "part-demo",
        "generation-1",
        [ResolutionRow {
            query: "q-lost".to_string(),
            status: ResolutionStatus::Unresolved,
            minted: None,
            instance: None,
            message: None,
        }],
    );
    let (deriver, _store) = derived_with(&doc, &[("v1", "box-hole-front")], &resolutions);
    let view = deriver
        .model()
        .views
        .iter()
        .find(|view| view.id == "v1")
        .expect("the view");
    assert!(
        view.dimensions
            .primitives
            .iter()
            .all(|primitive| primitive.style().pick.as_deref() != Some("m:m1")),
        "an unresolved mark draws nothing"
    );
    let rows: serde_json::Value =
        serde_json::from_str(&deriver.centre_mark_json()).expect("the rows are JSON");
    assert_eq!(rows[0]["status"], "error", "{rows}");
    assert_eq!(rows[0]["message"], LOST, "{rows}");
    let status = deriver
        .model()
        .statuses
        .iter()
        .find(|row| row.id == "m1")
        .expect("the mark status");
    assert_eq!(status.kind, "centre_mark");
    assert_eq!(status.status, "error");
    assert_eq!(status.message.as_deref(), Some(LOST));
}

#[test]
fn the_centre_mark_pick_maps_to_its_target() {
    let mut doc = DrawingDoc::new_default();
    doc.features
        .push(base_view("v1", [200.0, 150.0], NamedView::Front));
    let hole = edge_query("box-hole-front", 12);
    doc.features
        .push(centre_mark("m1", "v1", anchor(&hole, AnchorRole::Center)));
    let resolutions = all_resolved("box-hole-front");
    let (deriver, _store) = derived_with(&doc, &[("v1", "box-hole-front")], &resolutions);
    assert_eq!(
        deriver.model().picks.get("m:m1"),
        Some(&drawing_core::render::PickTarget::CentreMark {
            feature: "m1".to_string(),
            view: "v1".to_string(),
        })
    );
    let info = deriver.model().pick_info("m:m1").expect("pick info");
    assert_eq!(info["kind"], "centre_mark");
    assert_eq!(info["feature"], "m1");
    assert_eq!(info["view"], "v1");
}

#[test]
fn the_mark_is_theme_ink_on_the_canvas_and_black_on_paper() {
    let (_doc, mut deriver) = dimensioned_drawing();
    let marks = |svg: &str, ink: &str| {
        svg.lines()
            .filter(|line| line.contains("stroke-width=\"0\"") && line.contains(ink))
            .count()
    };
    let paper = deriver.export_sheet("s1").expect("the SVG exports");
    assert_eq!(marks(&paper, "fill=\"#000000\""), 4);
    let canvas: String = deriver
        .render(Mode::Interactive)
        .into_iter()
        .map(|group| group.svg)
        .collect::<Vec<_>>()
        .join("\n");
    assert_eq!(marks(&canvas, "fill=\"currentColor\""), 4);
}
