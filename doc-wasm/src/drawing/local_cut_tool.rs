//! The local cut tool's questions: the picture of a border while it is drawn or
//! reshaped, what a drag of it holds, and the depth a click names.

use serde::Serialize;

use drawing_core::doc::features::DrawingFeature;
use drawing_core::doc::local_cut::{CutBoundary, CutDepth};
use drawing_core::local_cut::{
    border_dragged, border_grab, border_picture, boundary_on_sheet, depth_anchor, BorderGrab,
    NoDepth,
};

use super::DrawingEngine;

/// How near a press has to be, in screen pixels, to hold a border.
const GRAB_PX: f64 = 8.0;

const VARIES: &str =
    "This line has no single depth. Click a hole, a cylinder, a straight edge or a corner.";

fn json<T: Serialize>(answer: &T) -> String {
    serde_json::to_string(answer).expect("the answer serialises")
}

impl DrawingEngine {
    /// The border `boundary` (sheet millimetres) in `view` as JSON: its
    /// picture, its points, and the boundary the document would store. Null
    /// when the view takes no local cut, is not drawn yet, or the boundary does
    /// not read.
    pub fn local_cut_border(&mut self, view: &str, boundary: &str) -> String {
        self.update_deriver();
        match serde_json::from_str(boundary) {
            Ok(sheet) => self.border(view, sheet),
            Err(_) => "null".to_string(),
        }
    }

    /// The same answer for the border a local cut has now.
    pub fn local_cut_border_of(&mut self, cut: &str) -> String {
        self.update_deriver();
        let Some(DrawingFeature::LocalCut { local_cut, .. }) = self.session.doc().feature(cut)
        else {
            return "null".to_string();
        };
        let view = local_cut.view.target().to_string();
        let Some(model) = self.placed_view(&view) else {
            return "null".to_string();
        };
        let sheet = boundary_on_sheet(&local_cut.boundary, &model.placement);
        self.border(&view, sheet)
    }

    fn border(&self, view: &str, sheet: CutBoundary) -> String {
        let picture = self
            .placed_view(view)
            .filter(|_| self.takes_border(view))
            .map(|model| border_picture(sheet, &model.placement, model.paper_height));
        json(&picture)
    }

    fn takes_border(&self, view: &str) -> bool {
        let cuttable = matches!(
            self.session.doc().feature(view),
            Some(DrawingFeature::BaseView { .. } | DrawingFeature::ProjectedView { .. })
        );
        // Where the model lies on the sheet is only known once it was drawn.
        cuttable && self.projections.latest(view).is_some()
    }

    /// The view on `sheet` a rectangle between two sheet points is meant for:
    /// of those that take a border the one it covers most of, else the nearest.
    /// `touches` says whether it reaches the view at all. A click is a rectangle
    /// of no size. Null when no view of the sheet takes a border.
    pub fn local_cut_view(
        &mut self,
        sheet: &str,
        from_x: f64,
        from_y: f64,
        to_x: f64,
        to_y: f64,
    ) -> String {
        self.update_deriver();
        let spans = [[from_x, to_x], [from_y, to_y]];
        let best = self
            .deriver
            .model()
            .views
            .iter()
            .filter(|view| view.sheet == sheet && self.takes_border(&view.id))
            .map(|view| {
                let placement = &view.placement;
                // How far the two overlap along each axis, negative for a gap.
                let overlap = [0, 1].map(|axis| {
                    let half = placement.box_size[axis] * placement.scale * 0.5;
                    let [a, b] = spans[axis];
                    (a.max(b)).min(placement.at[axis] + half)
                        - (a.min(b)).max(placement.at[axis] - half)
                });
                let area = overlap[0].max(0.0) * overlap[1].max(0.0);
                let gap = (-overlap[0]).max(0.0).hypot((-overlap[1]).max(0.0));
                (view.id.as_str(), area, gap)
            })
            .max_by(|a, b| a.1.total_cmp(&b.1).then(b.2.total_cmp(&a.2)));
        json(&best.map(|(view, _, gap)| serde_json::json!({ "view": view, "touches": gap == 0.0 })))
    }

    /// What a press at a sheet point holds of `boundary` (sheet millimetres):
    /// a point before the line, or null.
    pub fn local_cut_grab(
        &self,
        boundary: &str,
        sheet_x: f64,
        sheet_y: f64,
        mm_per_pixel: f64,
    ) -> String {
        let grab = serde_json::from_str::<CutBoundary>(boundary)
            .ok()
            .and_then(|sheet| border_grab(&sheet, [sheet_x, sheet_y], GRAB_PX * mm_per_pixel));
        json(&grab)
    }

    /// The border after its held part moved to a sheet point, as
    /// [`Self::local_cut_border`] answers it.
    pub fn local_cut_drag(
        &mut self,
        view: &str,
        boundary: &str,
        grab: &str,
        sheet_x: f64,
        sheet_y: f64,
    ) -> String {
        self.update_deriver();
        let (Ok(sheet), Ok(grab)) = (
            serde_json::from_str::<CutBoundary>(boundary),
            serde_json::from_str::<BorderGrab>(grab),
        ) else {
            return "null".to_string();
        };
        self.border(view, border_dragged(&sheet, grab, [sheet_x, sheet_y]))
    }

    /// The depth a click on `pick` in `view` names. Null for a pick that is no
    /// line, `{type: "none", problem}` for a line that names none. The anchor is
    /// minted from the current projection, so the cut is made without a Worker
    /// trip to resolve it.
    pub fn local_cut_depth(
        &mut self,
        view: &str,
        pick: &str,
        sheet_x: f64,
        sheet_y: f64,
    ) -> String {
        self.update_deriver();
        let answer = (|| {
            let target = self.deriver.model().picks.get(pick)?;
            if super::pick_view(target).as_deref() != Some(view) {
                return None;
            }
            let placement = &self.placed_view(view)?.placement;
            let (source, generation, projection) = self.current_projection(view)?;
            let anchor = depth_anchor(target, placement, &projection, [sheet_x, sheet_y]);
            Some((source, generation, anchor))
        })();
        match answer {
            Some((source, generation, Ok(anchor))) => {
                self.seed_minted(&source, &generation, &anchor);
                json(&CutDepth::Through { anchor })
            }
            Some((_, _, Err(NoDepth::Varies))) => {
                json(&serde_json::json!({ "type": "none", "problem": VARIES }))
            }
            Some((_, _, Err(NoDepth::NoLine))) | None => "null".to_string(),
        }
    }

    /// Draw the hidden lines of `view` although its options leave them out;
    /// empty ends it. No edit, and no new projection.
    pub fn reveal_hidden(&mut self, view: &str) {
        self.deriver
            .reveal_hidden((!view.is_empty()).then(|| view.to_string()));
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use drawing_core::projection::EdgeGeom;
    use drawing_core::render::PickTarget;

    use super::super::DrawingEngine;

    fn execute(engine: &mut DrawingEngine, mutation: Value) {
        let result = engine.execute(&mutation.to_string());
        assert!(result.contains("\"ok\":true"), "{result}");
    }

    fn requests(engine: &mut DrawingEngine) -> Vec<Value> {
        serde_json::from_str(&engine.projection_requests()).expect("the requests are JSON")
    }

    fn engine(file: &str) -> DrawingEngine {
        let mut engine = DrawingEngine::new_default(11);
        execute(
            &mut engine,
            json!({
                "type": "add_base_view", "id": "v1", "sheet": "@s1",
                "source": {"doc_id": "part-demo", "kind": "part"},
                "orientation": {"named": "front"}, "at": [150, 150]
            }),
        );
        answer(&mut engine, file);
        engine
    }

    /// Answer every open request with one fixture.
    fn answer(engine: &mut DrawingEngine, file: &str) {
        let path = format!(
            "{}/../drawing-core/tests/fixtures/{file}",
            env!("CARGO_MANIFEST_DIR")
        );
        let bytes = std::fs::read(path).expect("the fixture");
        for request in requests(engine) {
            let key = request["key"].as_str().expect("a key").to_string();
            engine.set_projection(&key, "g1", &bytes);
        }
    }

    fn read(text: &str) -> Value {
        serde_json::from_str(text).expect("JSON")
    }

    fn pick_of(engine: &mut DrawingEngine, wanted: impl Fn(&str, &PickTarget) -> bool) -> String {
        engine.update_deriver();
        let picks = &engine.deriver.model().picks;
        picks
            .iter()
            .find(|(pick, target)| wanted(pick, target))
            .map(|(pick, _)| pick.clone())
            .expect("a pick")
    }

    #[test]
    fn a_drawn_border_and_a_clicked_depth_cut_at_once() {
        let mut engine = engine("box-hole-front.dvp");
        let drawn = json!({"points": [[130, 140], [165, 140], [165, 165], [130, 165]]});
        let border = read(&engine.local_cut_border("v1", &drawn.to_string()));
        assert_eq!(
            border["sheet"],
            json!({"points": [[130.0, 140.0], [165.0, 140.0], [165.0, 165.0], [130.0, 165.0]]})
        );
        assert!(border.get("problem").is_none());
        // The rim of the hole, by its middle: every other edge is straight.
        let rim = pick_of(
            &mut engine,
            |_, target| matches!(target, PickTarget::Edge { minted, .. } if minted.contains("@skHole/hole")),
        );
        let depth = read(&engine.local_cut_depth("v1", &rim, 150.0, 150.0));
        assert_eq!(depth["type"], "through");
        assert_eq!(depth["anchor"]["role"], "center");
        execute(
            &mut engine,
            json!({
                "type": "add_local_cut", "id": "c1", "view": "@v1",
                "boundary": border["boundary"], "depth": depth
            }),
        );
        let asked = requests(&mut engine);
        assert_eq!(asked[0]["cuts"].as_array().map(Vec::len), Some(1));
        // The border read back is the one that was drawn.
        let back = read(&engine.local_cut_border_of("c1"));
        for (got, want) in back["handles"].as_array().expect("points").iter().zip([
            [130.0, 140.0],
            [165.0, 140.0],
            [165.0, 165.0],
            [130.0, 165.0],
        ]) {
            for axis in [0, 1] {
                let got = got[axis].as_f64().expect("a number");
                assert!((got - want[axis]).abs() < 1e-9, "{back}");
            }
        }
    }

    #[test]
    fn a_dragged_point_moves_and_the_rest_stays() {
        let mut engine = engine("box-hole-front.dvp");
        let drawn = json!({"rect": [[130, 140], [165, 165]]}).to_string();
        let grab = engine.local_cut_grab(&drawn, 165.3, 164.8, 0.1);
        assert_eq!(read(&grab), json!({"point": 2}));
        let border = read(&engine.local_cut_drag("v1", &drawn, &grab, 170.0, 160.0));
        assert_eq!(
            border["sheet"],
            json!({"rect": [[130.0, 140.0], [170.0, 160.0]]})
        );
        assert_eq!(
            read(&engine.local_cut_grab(&drawn, 150.0, 150.0, 0.1)),
            Value::Null
        );
    }

    #[test]
    fn only_a_base_or_projected_view_takes_a_border() {
        let mut engine = engine("box-hole-front.dvp");
        execute(
            &mut engine,
            json!({
                "type": "add_detail_view", "id": "v3", "parent": "@v1", "center": [0, 0],
                "radius": 10, "scale": [2, 1], "sheet": "@s1", "at": [300, 100]
            }),
        );
        let drawn = json!({"rect": [[130, 140], [165, 165]]}).to_string();
        assert_ne!(read(&engine.local_cut_border("v1", &drawn)), Value::Null);
        for view in ["v3", "missing"] {
            assert_eq!(read(&engine.local_cut_border(view, &drawn)), Value::Null);
        }
        assert_eq!(read(&engine.local_cut_border("v1", "{}")), Value::Null);
        assert_eq!(read(&engine.local_cut_border_of("v1")), Value::Null);
        // A view the kernel has not drawn yet has no place for one either.
        execute(
            &mut engine,
            json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "left", "offset": 100}),
        );
        assert_eq!(read(&engine.local_cut_border("v2", &drawn)), Value::Null);
    }

    #[test]
    fn a_drag_means_the_view_it_covers_and_a_click_beside_one_the_nearest() {
        let mut engine = engine("box-hole-front.dvp");
        execute(
            &mut engine,
            json!({"type": "add_projected_view", "id": "v2", "parent": "@v1", "from": "left", "offset": 100}),
        );
        let mut over = |from: [f64; 2], to: [f64; 2]| {
            read(&engine.local_cut_view("s1", from[0], from[1], to[0], to[1]))
        };
        // Both corners beside the view: around it, and down its middle.
        let v1 = json!({"view": "v1", "touches": true});
        assert_eq!(over([100.0, 200.0], [200.0, 100.0]), v1);
        assert_eq!(over([100.0, 200.0], [150.0, 100.0]), v1);
        assert_eq!(over([150.0, 150.0], [150.0, 150.0]), v1);
        // The child is nearer, but not drawn yet, so nothing can be cut there.
        let beside = json!({"view": "v1", "touches": false});
        assert_eq!(over([300.0, 150.0], [300.0, 150.0]), beside);
        assert_eq!(over([10.0, 10.0], [20.0, 20.0]), beside);
        answer(&mut engine, "box-hole-right.dvp");
        let mut over = |from: [f64; 2], to: [f64; 2]| {
            read(&engine.local_cut_view("s1", from[0], from[1], to[0], to[1]))
        };
        assert_eq!(
            over([300.0, 150.0], [300.0, 150.0]),
            json!({"view": "v2", "touches": false})
        );
        // Across both, the view it covers more of.
        assert_eq!(over([100.0, 200.0], [245.0, 100.0]), v1);
        assert_eq!(
            read(&engine.local_cut_view("missing", 0.0, 0.0, 9.0, 9.0)),
            Value::Null
        );
    }

    #[test]
    fn a_line_without_one_depth_says_so() {
        let mut engine = engine("spline-block-front.dvp");
        let curves: Vec<String> = {
            let (_, _, projection) = engine.current_projection("v1").expect("drawn");
            projection
                .edges
                .iter()
                .filter(|edge| {
                    matches!(
                        edge.geom,
                        EdgeGeom::Ellipse { .. } | EdgeGeom::Spline { .. }
                    )
                })
                .map(|edge| projection.edge_query(edge).expect("named").to_string())
                .collect()
        };
        let pick = pick_of(
            &mut engine,
            |_, target| matches!(target, PickTarget::Edge { minted, .. } if curves.contains(minted)),
        );
        let answer = read(&engine.local_cut_depth("v1", &pick, 150.0, 150.0));
        assert_eq!(answer["type"], "none");
        assert!(answer["problem"]
            .as_str()
            .expect("a reason")
            .contains("no single depth"));
        // A pick that is no line has nothing to say.
        assert_eq!(
            read(&engine.local_cut_depth("v1", "v:v1", 150.0, 150.0)),
            Value::Null
        );
    }

    #[test]
    fn hidden_lines_shown_for_picking_never_export() {
        let mut engine = engine("box-hole-right.dvp");
        execute(
            &mut engine,
            json!({"type": "set_view_field", "target": "@v1", "field": "hidden_lines", "value": false}),
        );
        let plain = engine.export_svg("s1").expect("the sheet");
        let shown = |engine: &mut DrawingEngine| {
            engine.update_deriver();
            engine.deriver.model().views[0].geometry.primitives.len()
        };
        let before = shown(&mut engine);
        engine.reveal_hidden("v1");
        let revealed = shown(&mut engine);
        assert!(revealed > before, "{revealed} lines, {before} before");
        assert_eq!(engine.export_svg("s1").expect("the sheet"), plain);
        // The export leaves the tool's lines on the screen.
        assert_eq!(shown(&mut engine), revealed);
    }

    #[test]
    fn a_clicked_thread_line_names_the_part_to_leave_whole() {
        let mut engine = engine("threaded-plate-front.dvp");
        execute(
            &mut engine,
            json!({
                "type": "add_local_cut", "id": "c1", "view": "@v1",
                "boundary": {"rect": [[-5, -5], [5, 5]]}, "depth": {"type": "at", "depth": 0}
            }),
        );
        let thread = pick_of(&mut engine, |pick, target| {
            pick.starts_with("h:") && matches!(target, PickTarget::Thread { .. })
        });
        let bodies: Vec<String> =
            serde_json::from_str(&engine.section_bodies("c1")).expect("a list");
        assert_eq!(engine.section_body_at("c1", &thread), bodies[0]);
    }
}
