//! The local cut tool's questions: the picture of a border while it is drawn or
//! reshaped, what a drag of it holds, and the view's thickness for a new cut.

use serde::Serialize;

use drawing_core::doc::features::{DrawingFeature, LengthUnit};
use drawing_core::local_cut::{
    border_dragged, border_grab, border_picture, boundary_on_sheet, BorderGrab,
};

use super::DrawingEngine;

/// How near a press has to be, in screen pixels, to hold a border corner or
/// drop one on its neighbour.
const GRAB_PX: f64 = 8.0;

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

    fn border(&self, view: &str, sheet: Vec<[f64; 2]>) -> String {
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

    /// The view on `sheet` a point or the span between two sheet points is meant
    /// for: of those that take a border the one it covers most of, else the
    /// nearest. `touches` says whether it reaches the view at all. A click is a
    /// span of no size. Null when no view of the sheet takes a border.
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
    /// a corner before the line, or null.
    pub fn local_cut_grab(
        &self,
        boundary: &str,
        sheet_x: f64,
        sheet_y: f64,
        mm_per_pixel: f64,
    ) -> String {
        let grab = serde_json::from_str::<Vec<[f64; 2]>>(boundary)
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
        mm_per_pixel: f64,
    ) -> String {
        self.update_deriver();
        let (Ok(sheet), Ok(grab)) = (
            serde_json::from_str::<Vec<[f64; 2]>>(boundary),
            serde_json::from_str::<BorderGrab>(grab),
        ) else {
            return "null".to_string();
        };
        self.border(
            view,
            border_dragged(&sheet, grab, [sheet_x, sheet_y], GRAB_PX * mm_per_pixel),
        )
    }

    /// The view's uncut thickness along its normal, in the drawing's unit, or
    /// null while the view has no projection or its projection was made before
    /// the depth extent existed.
    pub fn local_cut_thickness(&self, view: &str) -> String {
        let Some((thickness, _)) = self.cut_metrics(view) else {
            return "null".to_string();
        };
        json(&thickness)
    }

    /// How many model units one drawing unit is in this view, for the card's
    /// Depth field. Null only while the view has no projection.
    pub fn local_cut_unit_scale(&self, view: &str) -> String {
        let Some(scale) = self.cut_scale(view) else {
            return "null".to_string();
        };
        json(&scale)
    }

    /// Model units per drawing unit for a view's source.
    fn cut_scale(&self, view: &str) -> Option<f64> {
        let projection = &self.projections.latest(view)?.projection;
        let drawing_mm = match self.session.doc().length_unit.unwrap_or(LengthUnit::Mm) {
            LengthUnit::Mm => 1.0,
            LengthUnit::Inch => 25.4,
        };
        Some(drawing_mm / projection.unit_to_mm)
    }

    /// (thickness in the drawing's unit, model units per drawing unit).
    fn cut_metrics(&self, view: &str) -> Option<(f64, f64)> {
        let scale = self.cut_scale(view)?;
        let projection = &self.projections.latest(view)?.projection;
        let extent = projection.depth_extent?;
        let thickness = (extent.near - extent.far) / scale;
        (thickness.is_finite() && thickness > 0.0).then_some((thickness, scale))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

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
    fn a_drawn_border_and_a_typed_depth_cut_at_once() {
        let mut engine = engine("box-hole-front.dvp");
        let drawn = json!([[130, 140], [165, 140], [165, 165], [130, 165]]);
        let border = read(&engine.local_cut_border("v1", &drawn.to_string()));
        let expected = json!([
            [130.0, 140.0],
            [165.0, 140.0],
            [165.0, 165.0],
            [130.0, 165.0]
        ]);
        assert_eq!(border["sheet"], expected);
        assert_eq!(
            border["boundary"],
            json!([[0.0, 5.0], [35.0, 5.0], [35.0, 30.0], [0.0, 30.0]])
        );
        assert!(border.get("problem").is_none());
        assert_eq!(read(&engine.local_cut_thickness("v1")), json!(10.0));
        assert_eq!(read(&engine.local_cut_unit_scale("v1")), json!(1.0));
        execute(
            &mut engine,
            json!({
                "type": "add_local_cut", "id": "c1", "view": "@v1",
                "boundary": border["boundary"], "depth": 4.0
            }),
        );
        let asked = requests(&mut engine);
        assert_eq!(asked[0]["cuts"].as_array().map(Vec::len), Some(1));
        assert_eq!(asked[0]["cuts"][0]["depth_origin"], json!([0.0, 0.0, 6.0]));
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
    fn a_dragged_point_moves_and_a_line_gets_a_new_corner() {
        let mut engine = engine("box-hole-front.dvp");
        let drawn = json!([[130, 140], [165, 140], [165, 165], [130, 165]]).to_string();
        let grab = engine.local_cut_grab(&drawn, 165.3, 164.8, 0.1);
        assert_eq!(read(&grab), json!({"point": 2}));
        let border = read(&engine.local_cut_drag("v1", &drawn, &grab, 170.0, 160.0, 0.1));
        assert_eq!(
            border["sheet"],
            json!([
                [130.0, 140.0],
                [165.0, 140.0],
                [170.0, 160.0],
                [130.0, 165.0]
            ])
        );
        let line = engine.local_cut_grab(&drawn, 150.0, 140.0, 0.1);
        assert_eq!(read(&line), json!({"side": 0}));
        let with_point = read(&engine.local_cut_drag("v1", &drawn, &line, 150.0, 135.0, 0.1));
        assert_eq!(
            with_point["sheet"],
            json!([
                [130.0, 140.0],
                [150.0, 135.0],
                [165.0, 140.0],
                [165.0, 165.0],
                [130.0, 165.0]
            ])
        );
        // Dropped on its neighbour: the dragged corner goes.
        let dropped = read(&engine.local_cut_drag("v1", &drawn, &grab, 165.2, 140.3, 0.1));
        assert_eq!(
            dropped["sheet"],
            json!([[130.0, 140.0], [165.0, 140.0], [130.0, 165.0]])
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
        let drawn = json!([[130, 140], [165, 140], [165, 165], [130, 165]]).to_string();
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
        assert_eq!(read(&engine.local_cut_thickness("v2")), Value::Null);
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
    fn thickness_and_scale_follow_the_drawing_unit() {
        let mut engine = engine("box-hole-front.dvp");
        assert_eq!(read(&engine.local_cut_thickness("v1")), json!(10.0));
        assert_eq!(read(&engine.local_cut_unit_scale("v1")), json!(1.0));
        execute(
            &mut engine,
            json!({"type": "set_drawing_field", "field": "length_unit", "value": "inch"}),
        );
        let thickness = read(&engine.local_cut_thickness("v1"))
            .as_f64()
            .expect("a number");
        assert!((thickness - 10.0 / 25.4).abs() < 1e-12);
        assert_eq!(read(&engine.local_cut_unit_scale("v1")), json!(25.4));
        // An inch source in an inch drawing keeps its modelled number.
        let mut inches = DrawingEngine::new_default(11);
        execute(
            &mut inches,
            json!({
                "type": "add_base_view", "id": "v1", "sheet": "@s1",
                "source": {"doc_id": "part-inch", "kind": "part"},
                "orientation": {"named": "front"}, "at": [150, 150]
            }),
        );
        execute(
            &mut inches,
            json!({"type": "set_drawing_field", "field": "length_unit", "value": "inch"}),
        );
        answer(&mut inches, "inch-plate-front.dvp");
        assert_eq!(read(&inches.local_cut_thickness("v1")), json!(0.5));
        assert_eq!(read(&inches.local_cut_unit_scale("v1")), json!(1.0));
    }

    #[test]
    fn moving_the_border_or_the_view_moves_the_pick() {
        let mut engine = engine("box-hole-front.dvp");
        let drawn = json!([[130, 140], [165, 140], [165, 165], [130, 165]]);
        execute(
            &mut engine,
            json!({
                "type": "add_local_cut", "id": "c1", "view": "@v1",
                "boundary": drawn, "depth": 4.0
            }),
        );
        let annotations = |engine: &mut DrawingEngine| -> Value {
            let groups: Vec<Value> =
                serde_json::from_str(&engine.render("interactive").expect("render")).expect("JSON");
            groups
                .into_iter()
                .find(|group| group["key"] == "annotations:v1")
                .expect("the annotations group")
        };
        let before = annotations(&mut engine);
        assert!(before["svg"]
            .as_str()
            .is_some_and(|svg| svg.contains("data-pick=\"lc:c1\"")));
        execute(
            &mut engine,
            json!({
                "type": "set_local_cut_field", "target": "@c1", "field": "boundary",
                "value": [[120, 130], [155, 130], [155, 155], [120, 155]]
            }),
        );
        let border = annotations(&mut engine);
        assert_ne!(before["rev"], border["rev"]);
        assert_ne!(before["svg"], border["svg"]);
        execute(
            &mut engine,
            json!({"type": "move_view", "target": "@v1", "to": [200, 140]}),
        );
        let view = annotations(&mut engine);
        assert_ne!(border["rev"], view["rev"]);
        assert_ne!(border["svg"], view["svg"]);
        let info: Value = serde_json::from_str(&engine.pick_info("lc:c1")).expect("JSON");
        assert_eq!(info["kind"], "local_cut");
        assert_eq!(info["feature"], "c1");
        assert_eq!(info["view"], "v1");
        assert_eq!(info["traced"], false);
    }

    #[test]
    fn a_clicked_thread_line_names_the_part_to_leave_whole() {
        let mut engine = engine("threaded-plate-front.dvp");
        execute(
            &mut engine,
            json!({
                "type": "add_local_cut", "id": "c1", "view": "@v1",
                "boundary": [[-5, -5], [5, -5], [5, 5], [-5, 5]], "depth": 1.0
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
