//! The derive budget: a 10k-segment sheet, cold derive plus interactive render.
//!
//! Run with
//! `cargo test --release -p drawing-core --test derive_bench -- --ignored --nocapture`.
//! The measured figures are recorded in the knowledge base; the wasm figure is
//! measured again in step 6. Encoding the `DVP1` buffer happens before the timed
//! loop, so the number is the derive and SVG writer, not the decoder.

use std::time::Instant;

use drawing_core::doc::features::{
    BaseViewDef, DrawingFeature, NamedView, SourceKind, SourceRef, ViewOrientation,
};
use drawing_core::doc::refs::Ref;
use drawing_core::doc::DrawingDoc;
use drawing_core::projection::{
    decode, Body, Curve2d, EdgeGeom, EdgeRow, Frame, Projection, Segment, DVP_VERSION,
};
use drawing_core::render::{projection_requests, Deriver, ProjectionStore, SvgMode};
use drawing_core::resolutions::ResolutionStore;

const SEGMENTS: usize = 10_000;

fn bench_projection() -> Projection {
    let pairs = SEGMENTS / 2;
    let columns = 100;
    let mut strings = vec!["body".to_string()];
    let mut edges = Vec::with_capacity(pairs);
    let mut segments = Vec::with_capacity(SEGMENTS);
    for pair in 0..pairs {
        let x = (pair % columns) as f64 * 4.0;
        let y = (pair / columns) as f64 * 3.0;
        let query = strings.len() as u32;
        strings.push(format!("?edge-{pair}"));
        edges.push(EdgeRow {
            body: 0,
            query,
            geom: EdgeGeom::Line {
                start: [x, y, 0.0],
                end: [x + 4.0, y, 0.0],
            },
        });
        // A visible edge and its hidden back edge share the same picture; the
        // hidden one is the precedence work.
        segments.push(Segment {
            class: 3,
            source_kind: 0,
            source: pair as u32,
            curve: Curve2d::Line {
                p0: [x, y],
                p1: [x + 4.0, y],
            },
        });
        segments.push(Segment {
            class: 2,
            source_kind: 0,
            source: pair as u32,
            curve: Curve2d::Line {
                p0: [x, y],
                p1: [x + 4.0, y],
            },
        });
    }
    Projection {
        version: DVP_VERSION,
        unit_to_mm: 1.0,
        frame: Frame {
            origin: [0.0, 0.0, 0.0],
            dir: [0.0, 0.0, -1.0],
            x_dir: [1.0, 0.0, 0.0],
        },
        strings,
        bodies: vec![Body {
            id: 0,
            instance_path: None,
        }],
        edges,
        vertices: Vec::new(),
        faces: Vec::new(),
        segments,
        regions: Vec::new(),
        threads: Vec::new(),
        depth_extent: None,
        hlr_ms: 0.0,
    }
}

fn encode(projection: &Projection) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(b"DVP1");
    out.push(DVP_VERSION);
    out.extend_from_slice(&[0, 0, 0]);
    out.extend_from_slice(&projection.unit_to_mm.to_le_bytes());
    for value in [
        projection.frame.origin[0],
        projection.frame.origin[1],
        projection.frame.origin[2],
        projection.frame.dir[0],
        projection.frame.dir[1],
        projection.frame.dir[2],
        projection.frame.x_dir[0],
        projection.frame.x_dir[1],
        projection.frame.x_dir[2],
    ] {
        out.extend_from_slice(&value.to_le_bytes());
    }
    out.extend_from_slice(&(projection.strings.len() as u32).to_le_bytes());
    for string in &projection.strings {
        out.extend_from_slice(&(string.len() as u32).to_le_bytes());
        out.extend_from_slice(string.as_bytes());
    }
    out.extend_from_slice(&(projection.bodies.len() as u32).to_le_bytes());
    for body in &projection.bodies {
        out.extend_from_slice(&body.id.to_le_bytes());
        out.extend_from_slice(&body.instance_path.unwrap_or(u32::MAX).to_le_bytes());
    }
    out.extend_from_slice(&(projection.edges.len() as u32).to_le_bytes());
    for edge in &projection.edges {
        out.extend_from_slice(&edge.body.to_le_bytes());
        out.extend_from_slice(&edge.query.to_le_bytes());
        out.push(0);
        if let EdgeGeom::Line { start, end } = &edge.geom {
            for value in start.iter().chain(end.iter()) {
                out.extend_from_slice(&value.to_le_bytes());
            }
        }
    }
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&(projection.segments.len() as u32).to_le_bytes());
    for segment in &projection.segments {
        out.push(segment.class);
        out.push(segment.source_kind);
        out.extend_from_slice(&segment.source.to_le_bytes());
        out.push(0);
        let params = match &segment.curve {
            Curve2d::Line { p0, p1 } => vec![p0[0], p0[1], p1[0], p1[1]],
            _ => Vec::new(),
        };
        out.extend_from_slice(&(params.len() as u32).to_le_bytes());
        for value in params {
            out.extend_from_slice(&value.to_le_bytes());
        }
    }
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&0u32.to_le_bytes());
    out.extend_from_slice(&projection.hlr_ms.to_le_bytes());
    out
}

fn median(values: &mut [f64]) -> f64 {
    values.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    values[values.len() / 2]
}

#[test]
#[ignore]
fn derive_bench() {
    let mut doc = DrawingDoc::new_default();
    doc.features.push(DrawingFeature::BaseView {
        id: "v1".to_string(),
        label: None,
        visible: None,
        base_view: BaseViewDef {
            sheet: Ref::new("s1"),
            source: SourceRef {
                doc_id: "part-bench".to_string(),
                kind: SourceKind::Part,
            },
            orientation: ViewOrientation::Named {
                named: NamedView::Front,
            },
            scale: None,
            at: [210.0, 148.0],
            label_offset: None,
            hidden_lines: None,
            tangent_edges: None,
            algo: None,
            bodies: None,
            instances: None,
            _legacy_centre_marks: None,
        },
    });
    let projection = bench_projection();
    let bytes = encode(&projection);
    decode(&bytes).expect("the bench buffer decodes");
    let requests = projection_requests(&doc);
    let mut store = ProjectionStore::default();
    store.note_requests(&requests);
    store
        .insert(&requests[0].key, "bench", &bytes)
        .expect("the bench projection stores");

    let mut cold = Vec::new();
    let mut warm = Vec::new();
    let mut derive_only = Vec::new();
    let mut render_only = Vec::new();
    for _ in 0..15 {
        let mut deriver = Deriver::new();
        let start = Instant::now();
        deriver.update(&doc, &mut store, &ResolutionStore::default());
        let after_update = start.elapsed().as_secs_f64() * 1000.0;
        let groups = deriver.render(SvgMode::Interactive);
        cold.push(start.elapsed().as_secs_f64() * 1000.0);
        derive_only.push(after_update);
        render_only.push(start.elapsed().as_secs_f64() * 1000.0 - after_update);
        let start = Instant::now();
        let again = deriver.render(SvgMode::Interactive);
        warm.push(start.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(groups.len(), again.len());
    }
    let cold_median = median(&mut cold);
    let warm_median = median(&mut warm);
    let derive_median = median(&mut derive_only);
    let render_median = median(&mut render_only);
    eprintln!(
        "derive_bench: {SEGMENTS} segments, cold derive+render median {cold_median:.3} ms (derive {derive_median:.3}, render {render_median:.3}), warm re-render median {warm_median:.3} ms"
    );
    assert!(
        cold_median < 16.0,
        "cold derive+render {cold_median:.3} ms over the 16 ms budget"
    );
}
