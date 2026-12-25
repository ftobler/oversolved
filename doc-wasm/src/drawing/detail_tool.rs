//! The detail view tool's question: which spot of the part is under the pointer.

use drawing_core::detail_tool::detail_spot;
use drawing_core::doc::features::DrawingFeature;
use drawing_core::render::ViewStatus;

use super::DrawingEngine;

impl DrawingEngine {
    /// The model point of `view` under a sheet point, with what turns a sheet
    /// radius into a stored one and the scale a new detail starts at. Null for a
    /// view a detail cannot enlarge and for one with no picture yet, whose model
    /// unit is still unknown.
    pub fn detail_spot_at(&mut self, view: &str, sheet_x: f64, sheet_y: f64) -> String {
        self.update_deriver();
        let doc = self.session.doc();
        let spot = doc
            .feature(view)
            .filter(|feature| !matches!(feature, DrawingFeature::DetailView { .. }))
            .and_then(|_| self.placed_view(view))
            .filter(|model| model.geometry.status != (ViewStatus::Pending { stale: false }))
            .map(|model| detail_spot(doc, &model.placement, [sheet_x, sheet_y]));
        serde_json::to_string(&spot).expect("the spot serialises")
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::super::DrawingEngine;

    fn execute(engine: &mut DrawingEngine, mutation: Value) {
        let result = engine.execute(&mutation.to_string());
        assert!(result.contains("\"ok\":true"), "{result}");
    }

    fn spot(engine: &mut DrawingEngine, view: &str, at: [f64; 2]) -> Value {
        serde_json::from_str(&engine.detail_spot_at(view, at[0], at[1])).expect("JSON")
    }

    #[test]
    fn a_spot_becomes_a_detail_around_the_same_point_without_a_projection() {
        let mut engine = DrawingEngine::new_default(11);
        execute(
            &mut engine,
            json!({
                "type": "add_base_view", "id": "v1", "sheet": "@s1", "scale": [2, 1],
                "source": {"doc_id": "part-demo", "kind": "part"},
                "orientation": {"named": "front"}, "at": [150, 150]
            }),
        );
        assert_eq!(spot(&mut engine, "v1", [150.0, 150.0]), Value::Null);
        let key = {
            let requests: Vec<Value> =
                serde_json::from_str(&engine.projection_requests()).expect("JSON");
            requests[0]["key"].as_str().expect("a key").to_string()
        };
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../drawing-core/tests/fixtures/box-hole-front.dvp"
        );
        engine.set_projection(&key, "g1", &std::fs::read(path).expect("the fixture"));

        // The 40 x 30 plate is centred on the click, at 2:1.
        let answer = spot(&mut engine, "v1", [150.0, 150.0]);
        assert_eq!(
            answer,
            json!({"center": [20.0, 15.0], "mm_per_unit": 2.0, "scale": [5, 1]})
        );
        let before = engine.projection_requests();
        execute(
            &mut engine,
            json!({
                "type": "add_detail_view", "id": "d1", "parent": "@v1",
                "center": answer["center"], "radius": 5, "scale": answer["scale"],
                "sheet": "@s1", "at": [300, 100]
            }),
        );
        assert_eq!(engine.projection_requests(), before, "no new projection");
        engine.derive();
        let mark: Value = serde_json::from_str(&engine.pick_info("dc:d1")).expect("JSON");
        assert_eq!(mark["at"], json!([150.0, 150.0]));
        assert_eq!(mark["radius"], 10.0);
        assert_eq!(spot(&mut engine, "d1", [300.0, 100.0]), Value::Null);
        assert_eq!(spot(&mut engine, "s1", [0.0, 0.0]), Value::Null);
        assert_eq!(spot(&mut engine, "missing", [0.0, 0.0]), Value::Null);
    }
}
