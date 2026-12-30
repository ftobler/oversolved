//! The section view tool's questions: where a cut line through the pointer
//! would run, and what the line looks like while it is placed or dragged.

use serde::Serialize;

use drawing_core::doc::features::{Anchor, DrawingFeature, LineOrientation, SectionLine, Side};
use drawing_core::mutations::DrawingMutation;
use drawing_core::projection::{Body, Projection};
use drawing_core::render::{PickTarget, ViewModel};
use drawing_core::section::DrawnLine;
use drawing_core::section_ends::{LineEnd, ParentLine};
use drawing_core::section_place::{section_place, SectionPlace};
use drawing_core::section_tool::{self, SectionLineAt};

use super::DrawingEngine;

/// How near a cut line has to pass, in screen pixels, to snap.
const SNAP_PX: f64 = 8.0;

#[derive(Serialize)]
struct SectionLineAtOut<'a> {
    #[serde(flatten)]
    lines: &'a SectionLineAt,
    /// The view's picture on the sheet, lower left and upper right corner: a
    /// section is placed beside it.
    picture: [[f64; 2]; 2],
}

/// What a section names a body by, the same rule the Worker reads.
fn body_path<'a>(projection: &'a Projection, body: &Body) -> Option<&'a str> {
    projection
        .body_instance_path(body)
        .or_else(|| projection.body_id(body))
}

impl DrawingEngine {
    /// The vertical and horizontal cut line through a sheet point of `view`, or
    /// null when the view cannot be cut or has no current projection. `free`
    /// (the Alt key) snaps nothing. A snapped line's anchor is minted from the
    /// current projection, so it resolves without a Worker trip.
    pub fn section_line_at(
        &mut self,
        view: &str,
        sheet_x: f64,
        sheet_y: f64,
        mm_per_pixel: f64,
        free: bool,
    ) -> String {
        self.update_deriver();
        let cuttable = matches!(
            self.session.doc().feature(view),
            Some(DrawingFeature::BaseView { .. } | DrawingFeature::ProjectedView { .. })
        );
        let Some(placement) = self
            .placed_view(view)
            .filter(|_| cuttable)
            .map(|model| model.placement.clone())
        else {
            return "null".to_string();
        };
        let Some((source, generation, projection)) = self.current_projection(view) else {
            return "null".to_string();
        };
        let tolerance = if free { 0.0 } else { SNAP_PX * mm_per_pixel };
        let lines =
            section_tool::section_line_at(&placement, &projection, [sheet_x, sheet_y], tolerance);
        for line in [&lines.vertical.line, &lines.horizontal.line] {
            if let SectionLine::Through { anchor, .. } = line {
                self.seed_minted(&source, &generation, anchor);
            }
        }
        let corner = |sign: f64| {
            [0, 1].map(|axis| {
                placement.at[axis] + sign * placement.box_size[axis] * placement.scale * 0.5
            })
        };
        serde_json::to_string(&SectionLineAtOut {
            lines: &lines,
            picture: [corner(-1.0), corner(1.0)],
        })
        .expect("the section line answer serialises")
    }

    /// The cut line's picture at `coordinate` (sheet millimetres from the
    /// parent's annotation origin) as one SVG group, without touching the
    /// document. `section` names the section being dragged; empty means the one
    /// the tool is about to add, which takes the next free letter.
    pub fn section_line_preview(
        &mut self,
        parent: &str,
        section: &str,
        orientation: &str,
        coordinate: f64,
        from: &str,
    ) -> String {
        self.update_deriver();
        let doc = self.session.doc();
        let letter = doc
            .view_letter(section)
            .unwrap_or_else(|| doc.next_free_letter());
        let read = |text: &str| serde_json::Value::String(text.to_string());
        let orientation = serde_json::from_value::<LineOrientation>(read(orientation));
        let from = serde_json::from_value::<Side>(read(from));
        let (Some(view), Ok(orientation), Ok(from)) = (self.placed_view(parent), orientation, from)
        else {
            return String::new();
        };
        // A moved line keeps its ends and its dragged labels.
        let (ends, line_labels) = match doc.feature(section) {
            Some(DrawingFeature::SectionView { section_view, .. }) => {
                (section_view.ends, section_view.line_labels)
            }
            _ => (None, None),
        };
        let line = DrawnLine {
            orientation,
            coordinate,
            ends,
        };
        section_tool::preview_svg(
            &letter,
            line,
            from,
            &view.placement,
            line_labels,
            view.paper_height,
        )
    }

    /// The two ends of a section's line on the sheet, the lower or left one
    /// first, as JSON. Null while the parent shows no line for it.
    pub fn section_grips(&mut self, section: &str) -> String {
        self.update_deriver();
        let grips = self
            .drawn_line(section)
            .map(|(line, view)| line.segment(&view.placement));
        serde_json::to_string(&grips).expect("the grips serialise")
    }

    /// A section's line with one of its ends (`start` or `end`) at a sheet
    /// point, or null when it has no line to drag. `free` (the Alt key) snaps
    /// nothing. The document is not touched.
    pub fn section_end_drag(
        &mut self,
        section: &str,
        which: &str,
        sheet_x: f64,
        sheet_y: f64,
        mm_per_pixel: f64,
        free: bool,
    ) -> String {
        self.update_deriver();
        let which = match which {
            "start" => LineEnd::Start,
            "end" => LineEnd::End,
            _ => return "null".to_string(),
        };
        let answer = (|| {
            let doc = self.session.doc();
            let Some(DrawingFeature::SectionView { section_view, .. }) = doc.feature(section)
            else {
                return None;
            };
            let (line, view) = self.drawn_line(section)?;
            let (_, _, projection) = self.current_projection(&view.id)?;
            let tolerance = if free { 0.0 } else { SNAP_PX * mm_per_pixel };
            let parent = ParentLine {
                def: section_view,
                letter: &doc.view_letter(section)?,
                coordinate: line.coordinate,
                parent: &view.placement,
                projection: &projection,
                paper_height: view.paper_height,
            };
            Some(parent.end_at(which, [sheet_x, sheet_y], tolerance))
        })();
        serde_json::to_string(&answer).expect("the dragged end serialises")
    }

    /// A section's cut line and the view it is drawn on.
    fn drawn_line(&self, section: &str) -> Option<(DrawnLine, &ViewModel)> {
        let DrawingFeature::SectionView { section_view, .. } =
            self.session.doc().feature(section)?
        else {
            return None;
        };
        let model = self.deriver.model();
        let at = model.picks.values().find_map(|target| match target {
            PickTarget::SectionLine { view, at } if view == section => Some(*at),
            _ => None,
        })?;
        let view = self.placed_view(section_view.parent.target())?;
        let orientation = section_view.line.orientation();
        let axis = orientation.position_axis();
        let line = DrawnLine {
            orientation,
            coordinate: at[axis] - view.placement.origin_on_sheet[axis],
            ends: section_view.ends,
        };
        Some((line, view))
    }

    /// Where a section is, as the document places it, or null for a view that
    /// is no section on the sheet.
    pub fn section_place(&mut self, section: &str) -> String {
        self.update_deriver();
        serde_json::to_string(&self.place_of(section)).expect("the place serialises")
    }

    /// Where a section dragged to a sheet point stands, and the edit that puts
    /// it there: back in line with its parent near that line, else free.
    pub fn section_move(&mut self, section: &str, sheet_x: f64, sheet_y: f64) -> String {
        #[derive(Serialize)]
        struct Move {
            at: [f64; 2],
            mutation: DrawingMutation,
        }
        self.update_deriver();
        let (doc, to) = (self.session.doc(), [sheet_x, sheet_y]);
        let answer = self.place_of(section).map(|place| Move {
            at: place.snapped(doc, section, to),
            mutation: place.moved(doc, section, to),
        });
        serde_json::to_string(&answer).expect("the move serialises")
    }

    fn place_of(&self, section: &str) -> Option<SectionPlace> {
        section_place(
            self.session.doc(),
            section,
            &self.projections,
            &self.resolutions,
            self.deriver.last_good(),
        )
    }

    /// Every body path a section or a local cut can leave whole, as JSON, in
    /// source order: an assembly's instance paths, else the part's body ids.
    /// Null while the parent has no picture to read them from.
    pub fn section_bodies(&mut self, section: &str) -> String {
        let paths = self.section_parent(section).and_then(|parent| {
            let projection = self.drawn_projection(&parent)?;
            let mut paths: Vec<&str> = Vec::new();
            for body in &projection.bodies {
                let path = body_path(projection, body);
                if let Some(path) = path.filter(|path| !paths.contains(path)) {
                    paths.push(path);
                }
            }
            Some(paths.into_iter().map(str::to_string).collect::<Vec<_>>())
        });
        serde_json::to_string(&paths).expect("the paths serialise")
    }

    /// The body path behind a pick in a section or in its parent, or in the view
    /// of a local cut; empty for any other pick.
    pub fn section_body_at(&mut self, section: &str, pick: &str) -> String {
        self.update_deriver();
        self.body_of_pick(section, pick).unwrap_or_default()
    }

    fn body_of_pick(&self, section: &str, pick: &str) -> Option<String> {
        let parent = self.section_parent(section)?;
        let target = self.deriver.model().picks.get(pick)?;
        let view = match target {
            PickTarget::Edge { view, .. }
            | PickTarget::Outline { view, .. }
            | PickTarget::SectionEdge { view, .. }
            | PickTarget::Thread { view, .. } => view,
            _ => return None,
        };
        if view != section && *view != parent {
            return None;
        }
        let projection = self.drawn_projection(view)?;
        let index = match target {
            PickTarget::Edge {
                minted, instance, ..
            } => projection.edges.iter().find_map(|edge| {
                (projection.edge_query(edge) == Some(minted)
                    && projection.body_matches_instance(edge.body, instance.as_deref()))
                .then_some(edge.body)
            }),
            PickTarget::Outline { face, instance, .. }
            | PickTarget::SectionEdge { face, instance, .. }
            | PickTarget::Thread { face, instance, .. } => {
                projection.faces.iter().find_map(|row| {
                    (projection.face_query(row) == Some(face)
                        && projection.body_matches_instance(row.body, instance.as_deref()))
                    .then_some(row.body)
                })
            }
            _ => None,
        }?;
        let body = projection.bodies.get(index as usize)?;
        body_path(projection, body).map(str::to_string)
    }

    /// What a view shows now, its last picture while a new one is on its way.
    fn drawn_projection(&self, view: &str) -> Option<&Projection> {
        let requests = drawing_core::render::projection_requests_recalling(
            self.session.doc(),
            &self.projections,
            &self.resolutions,
            self.deriver.last_good(),
        );
        let request = requests.iter().find(|request| request.view == view)?;
        let slot = self.projections.for_view(view, &request.key)?;
        Some(&slot.projection)
    }

    /// The view a section or a local cut was made in.
    fn section_parent(&self, section: &str) -> Option<String> {
        match self.session.doc().feature(section)? {
            DrawingFeature::SectionView { section_view, .. } => {
                Some(section_view.parent.target().to_string())
            }
            DrawingFeature::LocalCut { local_cut, .. } => Some(local_cut.view.target().to_string()),
            _ => None,
        }
    }

    pub(super) fn placed_view(&self, view: &str) -> Option<&ViewModel> {
        self.deriver
            .model()
            .views
            .iter()
            .find(|model| model.id == view)
    }

    pub(super) fn seed_minted(&mut self, source: &str, generation: &str, anchor: &Anchor) {
        self.resolutions
            .merge(source, generation, [super::resolved_row(anchor)]);
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::super::DrawingEngine;

    fn engine() -> DrawingEngine {
        let mut engine = DrawingEngine::new_default(11);
        execute(
            &mut engine,
            json!({
                "type": "add_base_view", "id": "v1", "sheet": "@s1",
                "source": {"doc_id": "part-demo", "kind": "part"},
                "orientation": {"named": "front"}, "at": [150, 150]
            }),
        );
        set_fixture(&mut engine, "v1");
        engine
    }

    fn execute(engine: &mut DrawingEngine, mutation: Value) {
        let result = engine.execute(&mutation.to_string());
        assert!(result.contains("\"ok\":true"), "{result}");
    }

    fn requests(engine: &mut DrawingEngine) -> Vec<Value> {
        serde_json::from_str(&engine.projection_requests()).expect("the requests are JSON")
    }

    fn set_fixture(engine: &mut DrawingEngine, view: &str) {
        set_fixture_file(engine, view, "box-hole-front.dvp");
    }

    fn set_fixture_file(engine: &mut DrawingEngine, view: &str, file: &str) {
        let key = requests(engine)
            .iter()
            .find(|request| request["view"] == view)
            .and_then(|request| request["key"].as_str())
            .expect("the view asks for a projection")
            .to_string();
        let path = format!(
            "{}/../drawing-core/tests/fixtures/{file}",
            env!("CARGO_MANIFEST_DIR")
        );
        let bytes = std::fs::read(path).expect("the fixture");
        engine.set_projection(&key, "g1", &bytes);
    }

    /// The sheet centre of the fixture's hole.
    fn hole(engine: &mut DrawingEngine) -> [f64; 2] {
        engine.update_deriver();
        let view = engine.placed_view("v1").expect("placed").placement.clone();
        let (_, _, projection) = engine.current_projection("v1").expect("current");
        projection
            .edges
            .iter()
            .find_map(|edge| match &edge.geom {
                drawing_core::projection::EdgeGeom::Circle { center, .. } => {
                    Some(view.model_to_sheet([center[0], center[1]]))
                }
                _ => None,
            })
            .expect("a circle")
    }

    fn line_at(engine: &mut DrawingEngine, view: &str, at: [f64; 2], free: bool) -> Value {
        serde_json::from_str(&engine.section_line_at(view, at[0], at[1], 0.1, free)).expect("JSON")
    }

    #[test]
    fn a_snapped_line_can_be_stored_and_cuts_at_once() {
        let mut engine = engine();
        let [x, y] = hole(&mut engine);
        let answer = line_at(&mut engine, "v1", [x + 0.5, y + 5.0], false);
        assert_eq!(answer["vertical"]["line"]["type"], "through", "{answer}");
        assert_eq!(answer["horizontal"]["line"]["type"], "at");
        execute(
            &mut engine,
            json!({
                "type": "add_section_view", "id": "v2", "parent": "@v1",
                "line": answer["vertical"]["line"], "from": "right", "offset": 80
            }),
        );
        // The fresh anchor needs no Worker answer: the cut is asked for now.
        assert!(requests(&mut engine)
            .iter()
            .any(|request| request["view"] == "v2" && request["section"].is_object()));
    }

    #[test]
    fn alt_leaves_the_line_where_the_pointer_is() {
        let mut engine = engine();
        let at = hole(&mut engine);
        let answer = line_at(&mut engine, "v1", at, true);
        for orientation in ["vertical", "horizontal"] {
            assert_eq!(answer[orientation]["line"]["type"], "at");
            assert!(answer[orientation].get("snapped").is_none());
        }
    }

    #[test]
    fn a_section_a_detail_and_an_unknown_view_cannot_be_cut() {
        let mut engine = engine();
        execute(
            &mut engine,
            json!({
                "type": "add_section_view", "id": "v2", "parent": "@v1",
                "line": {"type": "at", "orientation": "vertical", "position": 0},
                "from": "right", "offset": 80
            }),
        );
        execute(
            &mut engine,
            json!({
                "type": "add_detail_view", "id": "v3", "parent": "@v1", "center": [0, 0],
                "radius": 10, "scale": [2, 1], "sheet": "@s1", "at": [300, 100]
            }),
        );
        set_fixture(&mut engine, "v2");
        for view in ["v2", "v3", "missing"] {
            assert_eq!(
                line_at(&mut engine, view, [150.0, 150.0], false),
                Value::Null
            );
        }
    }

    #[test]
    fn a_part_is_named_by_a_pick_in_the_section_or_its_parent_only() {
        let mut engine = engine();
        for (id, offset) in [("v2", 80), ("v3", 160)] {
            execute(
                &mut engine,
                json!({
                    "type": "add_section_view", "id": id, "parent": "@v1",
                    "line": {"type": "at", "orientation": "vertical", "position": 0},
                    "from": "right", "offset": offset
                }),
            );
        }
        for view in ["v2", "v3"] {
            set_fixture(&mut engine, view);
        }
        let bodies: Vec<String> =
            serde_json::from_str(&engine.section_bodies("v2")).expect("a list");
        assert_eq!(bodies.len(), 1);
        engine.update_deriver();
        let edge_of = |engine: &DrawingEngine, wanted: &str| {
            let picks = &engine.deriver.model().picks;
            picks
                .iter()
                .find(|(_, target)| {
                    matches!(target, super::PickTarget::Edge { view, .. } if view == wanted)
                })
                .map(|(pick, _)| pick.clone())
                .expect("an edge pick")
        };
        for (view, found) in [("v1", true), ("v2", true), ("v3", false)] {
            let pick = edge_of(&engine, view);
            let answer = engine.section_body_at("v2", &pick);
            assert_eq!(
                answer,
                if found { bodies[0].as_str() } else { "" },
                "{view}"
            );
        }
        assert_eq!(engine.section_body_at("v2", "cl:v2"), "");
        assert_eq!(engine.section_bodies("v1"), "null", "not a section");
    }

    #[test]
    fn a_thread_pick_names_its_bore_body_for_uncut() {
        let mut engine = DrawingEngine::new_default(11);
        execute(
            &mut engine,
            json!({
                "type": "add_base_view", "id": "v1", "sheet": "@s1",
                "source": {"doc_id": "part-demo", "kind": "part"},
                "orientation": {"named": "front"}, "at": [150, 150]
            }),
        );
        set_fixture_file(&mut engine, "v1", "threaded-plate-front.dvp");
        execute(
            &mut engine,
            json!({
                "type": "add_section_view", "id": "v2", "parent": "@v1",
                "line": {"type": "at", "orientation": "vertical", "position": 0},
                "from": "right", "offset": 80
            }),
        );
        engine.update_deriver();
        let pick = engine
            .deriver
            .model()
            .picks
            .iter()
            .find_map(|(pick, target)| {
                matches!(target, super::PickTarget::Thread { view, .. } if view == "v1")
                    .then(|| pick.clone())
            })
            .expect("a thread pick");
        let bodies: Vec<String> =
            serde_json::from_str(&engine.section_bodies("v2")).expect("a list");
        assert_eq!(engine.section_body_at("v2", &pick), bodies[0]);
    }

    fn answer(json: String) -> Value {
        serde_json::from_str(&json).expect("JSON")
    }

    fn with_section(engine: &mut DrawingEngine) {
        execute(
            engine,
            json!({
                "type": "add_section_view", "id": "v2", "parent": "@v1",
                "line": {"type": "at", "orientation": "vertical", "position": 0},
                "from": "right", "offset": 80
            }),
        );
    }

    #[test]
    fn a_dragged_end_holds_on_to_the_hole_and_can_be_stored() {
        let mut engine = engine();
        with_section(&mut engine);
        let [x, y] = hole(&mut engine);
        let version = engine.version();
        let drag = |engine: &mut DrawingEngine, free: bool| {
            answer(engine.section_end_drag("v2", "start", x + 3.0, y + 0.5, 0.1, free))
        };
        let snapped = drag(&mut engine, false);
        assert_eq!(snapped["snapped"][1], json!(y), "{snapped}");
        assert!(snapped["svg"].as_str().expect("svg").contains(">A<"));
        let free = drag(&mut engine, true);
        assert!(free.get("snapped").is_none());
        assert!((free["grips"][0][1].as_f64().expect("y") - y - 0.5).abs() < 1e-9);
        assert_eq!(engine.version(), version, "a drag is no edit");

        execute(
            &mut engine,
            json!({
                "type": "set_section_field", "target": "v2", "field": "ends",
                "value": {"ends": snapped["ends"]}
            }),
        );
        let grips = answer(engine.section_grips("v2"));
        assert_eq!(grips, snapped["grips"]);
        assert!(requests(&mut engine)
            .iter()
            .any(|request| request["section"]["ends"].is_object()));
        assert_eq!(answer(engine.section_grips("v1")), Value::Null);
        assert_eq!(
            answer(engine.section_end_drag("v2", "middle", x, y, 0.1, false)),
            Value::Null
        );
    }

    #[test]
    fn a_section_moves_out_of_line_and_back_with_the_edit_it_is_given() {
        let mut engine = engine();
        with_section(&mut engine);
        set_fixture(&mut engine, "v2");
        let place = answer(engine.section_place("v2"));
        let at = |place: &Value| [0, 1].map(|axis| place["at"][axis].as_f64().expect("mm"));
        let [x, y] = at(&place);
        for (to, lands) in [
            ([x, y + 40.0], [x, y + 40.0]),
            ([x - 5.0, y + 2.0], [x - 5.0, y]),
        ] {
            let step = answer(engine.section_move("v2", to[0], to[1]));
            assert_eq!(at(&step), lands);
            execute(&mut engine, step["mutation"].clone());
            let now = answer(engine.section_place("v2"));
            for axis in [0, 1] {
                assert!((at(&now)[axis] - lands[axis]).abs() < 1e-9, "{now}");
            }
        }
        assert_eq!(answer(engine.section_place("v1")), Value::Null);
    }

    #[test]
    fn the_preview_draws_the_next_letter_or_the_sections_own() {
        let mut engine = engine();
        let before = engine.version();
        let new = engine.section_line_preview("v1", "", "vertical", 0.0, "right");
        assert!(new.contains(">A<"), "{new}");
        execute(
            &mut engine,
            json!({
                "type": "add_section_view", "id": "v2", "parent": "@v1",
                "line": {"type": "at", "orientation": "vertical", "position": 0},
                "from": "right", "offset": 80
            }),
        );
        let version = engine.version();
        assert!(version > before);
        let own = engine.section_line_preview("v1", "v2", "vertical", 3.0, "right");
        assert!(own.contains(">A<"), "{own}");
        assert!(own.contains(">A&apos;<"), "{own}");
        let next = engine.section_line_preview("v1", "", "vertical", 3.0, "right");
        assert!(next.contains(">B<"), "{next}");
        assert_eq!(engine.version(), version, "a preview is no edit");

        // A dragged label stays where the document has it in the preview.
        let baseline = |svg: &str, text: &str| -> [f64; 2] {
            let (head, _) = svg
                .split_once(&format!(">{text}</text>"))
                .unwrap_or_else(|| panic!("{text} is in {svg}"));
            let (_, place) = head.rsplit_once("translate(").expect("a place");
            let numbers: Vec<f64> = place
                .split(')')
                .next()
                .expect("a place")
                .split(' ')
                .map(|number| number.parse().expect("a number"))
                .collect();
            [numbers[0], numbers[1]]
        };
        execute(
            &mut engine,
            json!({
                "type": "set_section_field", "target": "v2", "field": "line_labels",
                "value": {"line_labels": {"start": {"out": 20.0, "ahead": 3.0}}}
            }),
        );
        let moved = engine.section_line_preview("v1", "v2", "vertical", 3.0, "right");
        let before = baseline(&own, "A&apos;");
        let after = baseline(&moved, "A&apos;");
        assert!(after[0] > before[0] + 5.0, "{before:?} {after:?}");
        assert!(
            (after[1] - before[1] + 13.5).abs() < 1e-6,
            "{before:?} {after:?}"
        );
        assert_eq!(
            engine.section_line_preview("v1", "", "slanted", 0.0, "right"),
            ""
        );
    }
}
