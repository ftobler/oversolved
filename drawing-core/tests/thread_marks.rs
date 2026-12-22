//! The cosmetic thread representation over the real `threaded-plate` fixtures:
//! a 40 x 30 x 20 plate with an M6x1 blind hole tapped 8 deep, projected by the
//! kernel (front looks into the bore, top and right see it side on, iso is
//! oblique). The decoder, the derive and the DXF writer are exercised together.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use drawing_core::doc::features::{
    BaseViewDef, DrawingFeature, NamedView, SourceKind, SourceRef, Standard, ViewOrientation,
};
use drawing_core::doc::refs::Ref;
use drawing_core::doc::DrawingDoc;
use drawing_core::render::{projection_requests_with_store, Deriver, ProjectionStore};
use drawing_core::resolutions::ResolutionStore;
use drawing_core::style;
use export_2d::Primitive;

fn fixture_bytes(stem: &str) -> Vec<u8> {
    let path: PathBuf = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(format!("{stem}.dvp"));
    std::fs::read(&path).unwrap_or_else(|error| panic!("read {}: {error}", path.display()))
}

fn drawing(standard: Standard, named: NamedView, hidden_lines: Option<bool>) -> DrawingDoc {
    let mut doc = DrawingDoc::new_default(standard);
    doc.features.push(DrawingFeature::BaseView {
        id: "v1".to_string(),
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
            at: [200.0, 150.0],
            label_offset: None,
            hidden_lines,
            tangent_edges: None,
            algo: None,
            bodies: None,
            instances: None,
            _legacy_centre_marks: None,
        },
    });
    doc
}

fn derived(doc: &DrawingDoc, stem: &str) -> Deriver {
    let resolutions = ResolutionStore::default();
    let mut store = ProjectionStore::default();
    let requests = projection_requests_with_store(doc, &store, &resolutions);
    store.note_requests(&requests);
    let wanted: HashMap<&str, &str> = [("v1", stem)].into_iter().collect();
    for request in &requests {
        if let Some(stem) = wanted.get(request.view.as_str()) {
            store
                .insert(&request.key, "generation-1", &fixture_bytes(stem))
                .expect("the fixture decodes");
        }
    }
    let mut deriver = Deriver::new();
    deriver.update(doc, &mut store, &resolutions);
    deriver
}

fn primitives(deriver: &Deriver) -> Vec<Primitive> {
    deriver
        .model()
        .views
        .iter()
        .flat_map(|view| view.geometry.primitives.iter().cloned())
        .collect()
}

fn line_length(primitive: &Primitive) -> Option<f64> {
    match primitive {
        Primitive::Line { a, b, .. } => {
            Some(((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2)).sqrt())
        }
        _ => None,
    }
}

fn scale(deriver: &Deriver) -> f64 {
    deriver.model().views[0].placement.scale
}

#[test]
fn the_fixture_carries_one_thread_row() {
    let projection = drawing_core::projection::decode(&fixture_bytes("threaded-plate-front"))
        .expect("the fixture decodes");
    assert_eq!(projection.threads.len(), 1);
    let row = &projection.threads[0];
    assert!((row.major - 3.0).abs() < 1e-9 && (row.minor - 2.5).abs() < 1e-9);
    assert!((row.length - 8.0).abs() < 1e-9);
}

#[test]
fn an_iso_front_view_looking_into_the_bore_draws_the_three_quarter_arc() {
    let doc = drawing(Standard::Iso, NamedView::Front, None);
    let deriver = derived(&doc, "threaded-plate-front");
    let arcs: Vec<Primitive> = primitives(&deriver)
        .into_iter()
        .filter(|primitive| {
            matches!(primitive, Primitive::Arc { .. }) && primitive.style().id == style::THIN
        })
        .collect();
    assert_eq!(arcs.len(), 1, "one thin arc at the major diameter");
    let Primitive::Arc { radius, .. } = &arcs[0] else {
        unreachable!()
    };
    assert!((radius - 3.0 * scale(&deriver)).abs() < 1e-9);
    assert_eq!(arcs[0].style().pick.as_deref(), Some("v:v1"));
}

#[test]
fn a_side_view_through_solid_material_draws_the_thread_as_hidden_lines() {
    let doc = drawing(Standard::Iso, NamedView::Top, None);
    let deriver = derived(&doc, "threaded-plate-top");
    let s = scale(&deriver);
    let hidden: Vec<f64> = primitives(&deriver)
        .iter()
        .filter(|primitive| primitive.style().id == style::HIDDEN)
        .filter_map(line_length)
        .collect();
    let near = |wanted: f64| {
        hidden
            .iter()
            .filter(|len| (**len - wanted * s).abs() < 1e-6)
            .count()
    };
    assert_eq!(
        near(8.0),
        2,
        "the major lines run the tapped length: {hidden:?}"
    );
    assert_eq!(
        near(6.0),
        1,
        "the thread end spans major to major: {hidden:?}"
    );

    // Hidden lines off: the whole thread representation goes with them.
    let off = drawing(Standard::Iso, NamedView::Top, Some(false));
    let deriver = derived(&off, "threaded-plate-top");
    assert!(primitives(&deriver)
        .iter()
        .all(|primitive| primitive.style().id != style::HIDDEN));
}

#[test]
fn an_oblique_view_draws_no_thread() {
    let doc = drawing(Standard::Iso, NamedView::Iso, None);
    let deriver = derived(&doc, "threaded-plate-iso");
    assert!(primitives(&deriver)
        .iter()
        .all(|primitive| primitive.style().id != style::THIN));
}

#[test]
fn ansi_draws_the_end_view_as_a_hidden_circle() {
    let doc = drawing(Standard::Ansi, NamedView::Front, None);
    let deriver = derived(&doc, "threaded-plate-front");
    let s = scale(&deriver);
    let circles = primitives(&deriver)
        .into_iter()
        .filter(|primitive| {
            matches!(primitive, Primitive::Circle { radius, .. } if (radius - 3.0 * s).abs() < 1e-9)
                && primitive.style().id == style::HIDDEN
        })
        .count();
    assert_eq!(circles, 1);
}

#[test]
fn the_dxf_writes_the_thread_arc_on_the_thin_layer() {
    let doc = drawing(Standard::Iso, NamedView::Front, None);
    let deriver = derived(&doc, "threaded-plate-front");
    let dxf = deriver.export_dxf("s1", None).expect("the DXF exports");
    let dxf = String::from_utf8(dxf).expect("the DXF is UTF-8");
    let at = dxf
        .find("0\nARC\n")
        .expect("the thread arc is an ARC entity");
    // The layer is the entity's group code 8, in the lines right after its type.
    assert!(
        dxf[at..].lines().take(14).any(|line| line == "THIN"),
        "the arc sits on the THIN layer: {}",
        &dxf[at..(at + 80).min(dxf.len())]
    );
}
