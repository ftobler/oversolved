//! The live part document behind `doc_core::Session`.
//!
//! The reducer writes `serde_json::Value` because a stored row may be a legacy
//! shape the loader heals before it reaches an editor, and an editor fixture
//! may carry a partial one. `PartDocument` is that same value behind the
//! `Document` trait, so the generic session can own it without a second typed
//! copy that would refuse what the reducer accepts.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use doc_core::document::{Applied, Diagnostic, Document, Mutation, PlacementGesture, Rung};
use doc_core::ids::IdSource;
use doc_core::refusal::Refusal;

use crate::load::CURRENT_DOC_VERSION;
use crate::mutations::{PartContext, PartMutation};

/// One live part document, held as the JSON value the reducer writes.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PartDocument(pub Value);

impl PartDocument {
    pub fn new(value: Value) -> Self {
        Self(value)
    }

    pub fn as_value(&self) -> &Value {
        &self.0
    }

    pub fn into_value(self) -> Value {
        self.0
    }
}

impl Document for PartDocument {
    const KIND: &'static str = "part";
    const FORMAT: u32 = CURRENT_DOC_VERSION;

    type Context = PartContext;

    fn rungs() -> &'static [Rung] {
        // The part ladder runs over JSON in `part_core::load`; this trait only
        // exists so a generic caller can name the format.
        &[]
    }

    fn validate(&self, _ctx: &Self::Context) -> Vec<Diagnostic> {
        // The load gate is the validator; the session never re-validates a
        // document the editor already holds.
        Vec::new()
    }

    fn differs_for_session(&self, other: &Self) -> bool {
        strip_solve_written(&self.0) != strip_solve_written(&other.0)
    }
}

/// The authored projection of a part document: the fields a user edit writes,
/// without the solver's `initial` bake, its `part_style` reconciliation or the
/// rollback mirror. This is `session/sessionDiff.ts`'s `docDiffersForSession`.
fn strip_solve_written(value: &Value) -> Value {
    let mut stripped = value.clone();
    let Some(object) = stripped.as_object_mut() else {
        return stripped;
    };
    object.shift_remove("part_style");
    object.shift_remove("rollback");
    if let Some(features) = object.get_mut("features").and_then(Value::as_array_mut) {
        for feature in features {
            if feature.get("kind").and_then(Value::as_str) == Some("sketch") {
                if let Some(feature) = feature.as_object_mut() {
                    feature.shift_remove("initial");
                }
            }
        }
    }
    stripped
}

impl Mutation<PartDocument> for PartMutation {
    fn label(&self) -> String {
        PartMutation::label(self)
    }

    fn idempotent(&self) -> bool {
        PartMutation::idempotent(self)
    }

    fn apply(
        &self,
        doc: &mut PartDocument,
        ctx: &PartContext,
        ids: &mut IdSource,
    ) -> Result<Applied, Refusal> {
        let before = doc.0.clone();
        // A fillet reports one arc id per corner in corners order, repeating a
        // merged arc's id; the diff cannot know that order or the repeats, so
        // keep the layout plan from before the write to map corners to arcs.
        let fillet_plan = match self {
            PartMutation::FilletCorners {
                feature_id,
                radius,
                corners,
            } => before
                .get("features")
                .and_then(Value::as_array)
                .and_then(|features| {
                    features.iter().find(|feature| {
                        feature.get("id").and_then(Value::as_str) == Some(feature_id.as_str())
                            && feature.get("kind").and_then(Value::as_str) == Some("sketch")
                    })
                })
                .and_then(Value::as_object)
                .and_then(|feature| {
                    crate::mutations::sketch::fillet::plan_fillet_corners(
                        &crate::mutations::sketch::pieces::SketchView::of(feature),
                        *radius,
                        corners,
                    )
                    .ok()
                }),
            _ => None,
        };
        // The host's id scope, in Rust: a source whose sequence restarts must
        // draw past an id the document already carries, exactly as
        // `randomId`'s scope does on the TypeScript side.
        let mut scope = content_ids(&before);
        let report = self.apply_with_ids(&mut doc.0, ctx, &mut |bytes| {
            let mut id = ids.mint(bytes);
            let mut redraws = 0;
            while scope.contains(&id) && redraws < 64 {
                id = ids.mint(bytes);
                redraws += 1;
            }
            scope.insert(id.clone());
            id
        })?;
        let mut applied = Applied::created(created_ids_between(&before, &doc.0));
        if let Some(plan) = fillet_plan {
            let before_entities: HashSet<String> = before
                .get("features")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter(|feature| feature.get("kind").and_then(Value::as_str) == Some("sketch"))
                .flat_map(|feature| {
                    feature
                        .get("entities")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter_map(|row| row.get("id").and_then(Value::as_str))
                        .map(str::to_string)
                })
                .collect();
            let new_ids: Vec<String> = doc
                .0
                .get("features")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter(|feature| feature.get("kind").and_then(Value::as_str) == Some("sketch"))
                .flat_map(|feature| {
                    feature
                        .get("entities")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter_map(|row| row.get("id").and_then(Value::as_str))
                        .filter(|id| !before_entities.contains(*id))
                        .map(str::to_string)
                })
                .collect();
            let mut new_iter = new_ids.into_iter();
            let mut final_ids: Vec<String> = Vec::new();
            for arc in &plan.final_arcs {
                if let Some(id) = &arc.existing_id {
                    final_ids.push(id.clone());
                } else if let Some(id) = new_iter.next() {
                    final_ids.push(id);
                }
            }
            if final_ids.len() == plan.final_arcs.len()
                && plan
                    .corner_arcs
                    .iter()
                    .all(|&index| index < final_ids.len())
            {
                applied.created = plan
                    .corner_arcs
                    .iter()
                    .map(|&index| final_ids[index].clone())
                    .collect();
            }
        }
        // The one report a reducer can hand the view beside its ids: the factor
        // a first length dimension scaled the sketch by.
        applied.scaled = report.get("scaled").and_then(Value::as_f64);
        Ok(applied)
    }

    fn dead_step(
        &self,
        before: &PartDocument,
        after: &PartDocument,
        group: bool,
        all_idempotent: bool,
    ) -> bool {
        if group {
            // A group funnel always compares the whole document: it can mix
            // kinds the O(touched) slice does not cover.
            return before == after;
        }
        if self.idempotent() || no_op_on_equal(self) {
            return before == after;
        }
        let _ = all_idempotent;
        false
    }

    fn after_apply(&self, before: &PartDocument, after: &mut PartDocument) -> Option<String> {
        // The reducer appends like every add; the flat-log shape stays
        // independent of where the row goes. Moving it here, after this one
        // mutation, is what lets a later group member see the final order. The
        // returned id is the one this apply really inserted, so a refused add
        // (which returns no id) never moves the rollback bar.
        let payload = self.payload();
        let insert_at = payload.get("insertAt").and_then(Value::as_f64)?;
        let feature_id = payload.get("featureId").and_then(Value::as_str)?;
        if feature_ids(before.as_value()).contains(feature_id) {
            return None;
        }
        if feature_exists(after.as_value(), feature_id) {
            insert_feature_at(after.as_value_mut(), feature_id, insert_at);
            return Some(feature_id.to_string());
        }
        None
    }

    fn finish_set(
        before: &PartDocument,
        after: &mut PartDocument,
        inserted: &[String],
        mutations: &[PartMutation],
        ctx: &PartContext,
    ) {
        // `inserted` names the rows this set really added, including one a
        // later group member deleted. A payload that carried `insertAt` but
        // never added a row (a refused add, an edit of an existing feature) is
        // not an insertion, so the parked bar stays where it is.
        let attempted = mutations.iter().any(|mutation| {
            mutation
                .payload()
                .get("insertAt")
                .and_then(Value::as_f64)
                .is_some()
        });
        // The rollback mirror: document content, but only a user-parked position
        // is. During an edit the bar is pinned just after the edited feature, so
        // the mirror stays out of the way.
        if ctx.editing_feature_id.is_some() {
            return;
        }
        if !inserted.is_empty() {
            let write = rollback_after_insertions(after.as_value(), inserted)
                .map(RollbackWrite::Set)
                .unwrap_or_else(|| rollback_write(ctx.rollback_position));
            set_rollback(after.as_value_mut(), write);
        } else if attempted {
            // A refused add added no row; keep the bar the document already had
            // rather than moving it to a position the store staged for nothing.
            let current = before.as_value().get("rollback").and_then(Value::as_f64);
            set_rollback(after.as_value_mut(), rollback_write(current));
        } else {
            set_rollback(after.as_value_mut(), rollback_write(ctx.rollback_position));
        }
    }

    fn placement_swallows(gesture: &PlacementGesture<Self>, mutations: &[Self]) -> bool {
        let mut projections: BTreeSet<String> = gesture.projection_targets.clone();
        let mut constraint_ids: BTreeSet<String> = gesture.constraint_ids.clone();
        for mutation in mutations {
            match mutation {
                PartMutation::AddProjectedEntity {
                    feature_id,
                    entity_id,
                    ..
                } => {
                    // A face projection has no entity row; it is still part of
                    // the gesture, only a scratch delete cannot name it.
                    if let Some(entity_id) = entity_id {
                        projections.insert(format!("entity:{feature_id}:{entity_id}"));
                    }
                }
                PartMutation::Delete { targets, .. } => {
                    if !targets.iter().all(|target| projections.contains(target)) {
                        return false;
                    }
                }
                PartMutation::AddConstraint { kind, id, .. } => {
                    if !is_dimension_kind(kind) {
                        return false;
                    }
                    let Some(id) = id else {
                        // A value-less or id-less add is a command or a script,
                        // not this gesture's insert.
                        return false;
                    };
                    constraint_ids.insert(id.clone());
                }
                PartMutation::SetConstraintValue { constraint_id, .. }
                | PartMutation::SetConstraintSign { constraint_id, .. }
                | PartMutation::SetConstraintDriven { constraint_id, .. }
                | PartMutation::SetConstraintName { constraint_id, .. } => {
                    if !constraint_ids.contains(constraint_id) {
                        return false;
                    }
                }
                _ => return false,
            }
        }
        true
    }

    fn placement_record(
        gesture: &mut PlacementGesture<Self>,
        mutations: &[Self],
        created: &[String],
    ) {
        for mutation in mutations {
            match mutation {
                PartMutation::AddProjectedEntity {
                    feature_id,
                    entity_id: Some(entity_id),
                    ..
                } => {
                    gesture
                        .projection_targets
                        .insert(format!("entity:{feature_id}:{entity_id}"));
                }
                PartMutation::AddConstraint { id, .. } => {
                    gesture.mutation = Some(mutation.clone());
                    if created.is_empty() {
                        if let Some(id) = id {
                            gesture.constraint_ids.insert(id.clone());
                        }
                    } else {
                        gesture.constraint_ids.extend(created.iter().cloned());
                    }
                }
                // An adopted row (a label edit) has no insert to name the
                // entry, so its latest write does, reading like the single
                // write the dialog banked before it wrote live. A gesture that
                // inserted its row keeps the insert's name.
                PartMutation::SetConstraintValue { .. }
                | PartMutation::SetConstraintSign { .. }
                | PartMutation::SetConstraintDriven { .. }
                | PartMutation::SetConstraintName { .. } => {
                    let inserted =
                        matches!(gesture.mutation, Some(PartMutation::AddConstraint { .. }));
                    if !inserted {
                        gesture.mutation = Some(mutation.clone());
                    }
                }
                _ => {}
            }
        }
    }

    fn placement_rewind(
        opening: &mut Option<PartDocument>,
        live: &PartDocument,
        doc: &mut PartDocument,
        _gesture: &PlacementGesture<Self>,
        mutations: &[Self],
    ) {
        let [PartMutation::SetConstraintValue {
            feature_id,
            constraint_id,
            ..
        }] = mutations
        else {
            return;
        };
        if opening.is_none() {
            *opening = Some(live.clone());
            return;
        }
        let snapshot = opening.as_ref().expect("the opening snapshot was just set");
        restore_opening_value_write(
            doc.as_value_mut(),
            snapshot.as_value(),
            feature_id,
            constraint_id,
        );
    }

    fn placement_label(gesture: &PlacementGesture<Self>) -> String {
        match &gesture.mutation {
            Some(mutation) => mutation.label(),
            // A placement that only materialized a projection labels its commit
            // like the projection it banked before placements existed.
            None => "add projected edge".to_string(),
        }
    }

    fn preview_scope(&self) -> bool {
        matches!(
            self,
            PartMutation::SetPartColor { .. }
                | PartMutation::SetPartTransparency { .. }
                | PartMutation::SetPartMetalness { .. }
                | PartMutation::SetPartRoughness { .. }
                | PartMutation::SetPartTransmission { .. }
                | PartMutation::SetPartFinish { .. }
        )
    }

    fn writes_style(&self) -> bool {
        matches!(
            self,
            PartMutation::RenamePart { .. }
                | PartMutation::SetPartColor { .. }
                | PartMutation::SetPartTransparency { .. }
                | PartMutation::SetPartMetalness { .. }
                | PartMutation::SetPartRoughness { .. }
                | PartMutation::SetPartTransmission { .. }
                | PartMutation::SetPartFinish { .. }
                | PartMutation::SetBodyVisibility { .. }
        )
    }

    fn preview_label(before: &PartDocument, after: &PartDocument) -> Option<String> {
        let before = before
            .as_value()
            .get("part_style")
            .and_then(Value::as_object);
        let after = after
            .as_value()
            .get("part_style")
            .and_then(Value::as_object);
        let empty = serde_json::Map::new();
        let before = before.unwrap_or(&empty);
        let after = after.unwrap_or(&empty);
        let mut part_ids: BTreeSet<&str> = BTreeSet::new();
        part_ids.extend(before.keys().map(String::as_str));
        part_ids.extend(after.keys().map(String::as_str));
        let mut changed: Vec<String> = Vec::new();
        for part_id in part_ids {
            let a = before.get(part_id).and_then(Value::as_object);
            let b = after.get(part_id).and_then(Value::as_object);
            let mut fields: BTreeSet<&str> = BTreeSet::new();
            if let Some(a) = a {
                fields.extend(a.keys().map(String::as_str));
            }
            if let Some(b) = b {
                fields.extend(b.keys().map(String::as_str));
            }
            let different: Vec<&str> = fields
                .into_iter()
                .filter(|field| {
                    let a = a.and_then(|entry| entry.get(*field));
                    let b = b.and_then(|entry| entry.get(*field));
                    a != b
                })
                .collect();
            if !different.is_empty() {
                changed.push(format!("edit {part_id}: {}", different.join(", ")));
            }
        }
        if changed.is_empty() {
            None
        } else {
            Some(changed.join("; "))
        }
    }

    fn preview_meta(label: &str, composed: bool) -> Option<Self> {
        if composed {
            Some(PartMutation::PreviewCommit {
                description: label.to_string(),
            })
        } else {
            None
        }
    }

    fn preview_fallback() -> Option<(String, Self)> {
        const LABEL: &str = "apply previewed color";
        Some((
            LABEL.to_string(),
            PartMutation::PreviewCommit {
                description: LABEL.to_string(),
            },
        ))
    }

    fn edit_label(ctx: &PartContext) -> Option<String> {
        Some(match &ctx.editing_feature_id {
            Some(feature_id) if !feature_id.is_empty() => format!("edit {feature_id}"),
            _ => "edit feature".to_string(),
        })
    }

    fn edit_meta(ctx: &PartContext) -> Option<Self> {
        Some(PartMutation::EditSession {
            feature_id: ctx.editing_feature_id.clone().unwrap_or_default(),
            description: None,
        })
    }
}

impl PartDocument {
    fn as_value_mut(&mut self) -> &mut Value {
        &mut self.0
    }
}

/// The delete and creating families whose handler can leave the document
/// byte-identical: a refused pick writes nothing, so equality is the refusal
/// signal. Every other effectful mutation always records, even when equal.
fn no_op_on_equal(mutation: &PartMutation) -> bool {
    matches!(
        mutation,
        PartMutation::Delete { .. }
            | PartMutation::AddConstraint { .. }
            | PartMutation::FreezeProjection { .. }
            | PartMutation::AddEntity { .. }
            | PartMutation::AddEntityWithConstraint { .. }
            | PartMutation::AddProjectedEntity { .. }
            | PartMutation::ImportDxf { .. }
            | PartMutation::AddText { .. }
            | PartMutation::AddRect { .. }
            | PartMutation::AddCenterRect { .. }
            | PartMutation::AddNgon { .. }
            | PartMutation::AddThreePointArc { .. }
            | PartMutation::ApplyOffset { .. }
            | PartMutation::MirrorEntities { .. }
            | PartMutation::PatternEntities { .. }
            | PartMutation::PasteSketchEntities { .. }
            | PartMutation::FilletCorners { .. }
            | PartMutation::SplitEntity { .. }
            | PartMutation::TrimEntity { .. }
            | PartMutation::ExtendEntity { .. }
            | PartMutation::AddSketch { .. }
            | PartMutation::AddPlane { .. }
            | PartMutation::AddImportStep { .. }
            | PartMutation::AddExtrude { .. }
            | PartMutation::AddRevolve { .. }
            | PartMutation::AddSweep { .. }
            | PartMutation::AddWrap { .. }
            | PartMutation::AddFillet { .. }
            | PartMutation::AddChamfer { .. }
            | PartMutation::AddBoolean { .. }
            | PartMutation::AddShell { .. }
            | PartMutation::AddMoveFace { .. }
            | PartMutation::AddDeleteFace { .. }
            | PartMutation::AddPattern { .. }
            | PartMutation::AddLinearPattern { .. }
            | PartMutation::AddCircularPattern { .. }
            | PartMutation::AddCurvePattern { .. }
            | PartMutation::AddInstancePattern { .. }
            | PartMutation::AddDeleteBody { .. }
            | PartMutation::AddHole { .. }
            | PartMutation::AddSurfaceMark { .. }
            | PartMutation::AddSurfaceMarkFace { .. }
            | PartMutation::AddTransform { .. }
            | PartMutation::AddMirror { .. }
            | PartMutation::AddSplit { .. }
            | PartMutation::AddVariable { .. }
            | PartMutation::AddHelix { .. }
            | PartMutation::AddSheetMetalStart { .. }
            | PartMutation::AddSheetEdgeFlange { .. }
            | PartMutation::AddSheetBend { .. }
            | PartMutation::AddSheetMetalEnd { .. }
    )
}

/// Put a sketch back to the opening snapshot ahead of a later live value write:
/// every entity `initial` block the snapshot carried returns, blocks that
/// arrived later (a projection's first solve) stay, and the edited row's value
/// and label fields return so the scale factor is measured from the opening.
/// The rest of the gesture (name, driven, sign) keeps its latest writes.
fn restore_opening_value_write(
    doc: &mut Value,
    snapshot: &Value,
    feature_id: &str,
    constraint_id: &str,
) {
    let Some(snapshot_feature) = sketch_feature(snapshot, feature_id) else {
        return;
    };
    let snapshot_initial = snapshot_feature
        .get("initial")
        .and_then(Value::as_object)
        .cloned();
    let snapshot_row = snapshot_feature
        .get("constraints")
        .and_then(Value::as_array)
        .and_then(|rows| {
            rows.iter()
                .filter_map(Value::as_object)
                .find(|row| row.get("id").and_then(Value::as_str) == Some(constraint_id))
        })
        .cloned();
    let Some(feature) = doc
        .get_mut("features")
        .and_then(Value::as_array_mut)
        .and_then(|features| {
            features
                .iter_mut()
                .filter_map(Value::as_object_mut)
                .find(|row| {
                    row.get("kind").and_then(Value::as_str) == Some("sketch")
                        && row.get("id").and_then(Value::as_str) == Some(feature_id)
                })
        })
    else {
        return;
    };
    if let Some(snapshot_initial) = snapshot_initial {
        if !snapshot_initial.is_empty() {
            let initial = feature
                .entry("initial")
                .or_insert_with(|| Value::Object(Map::new()));
            if let Some(initial) = initial.as_object_mut() {
                for (id, params) in snapshot_initial {
                    initial.insert(id, params);
                }
            }
        }
    }
    if let Some(snapshot_row) = snapshot_row {
        if let Some(row) = feature
            .get_mut("constraints")
            .and_then(Value::as_array_mut)
            .and_then(|rows| {
                rows.iter_mut()
                    .filter_map(Value::as_object_mut)
                    .find(|row| row.get("id").and_then(Value::as_str) == Some(constraint_id))
            })
        {
            for field in ["value", "pos", "x", "y"] {
                match snapshot_row.get(field) {
                    Some(value) => {
                        row.insert(field.to_string(), value.clone());
                    }
                    None => {
                        row.shift_remove(field);
                    }
                }
            }
        }
    }
}

fn sketch_feature<'a>(doc: &'a Value, feature_id: &str) -> Option<&'a Map<String, Value>> {
    doc.get("features")
        .and_then(Value::as_array)?
        .iter()
        .filter_map(Value::as_object)
        .find(|feature| {
            feature.get("kind").and_then(Value::as_str) == Some("sketch")
                && feature.get("id").and_then(Value::as_str) == Some(feature_id)
        })
}

/// The registry's dimensional category: the kinds a placement's dimension add
/// may name.
fn is_dimension_kind(kind: &str) -> bool {
    matches!(
        kind,
        "length"
            | "radius"
            | "diameter"
            | "point_distance"
            | "point_distance_x"
            | "point_distance_y"
            | "line_distance"
            | "angle"
            | "radius_difference"
    )
}

/// The ids the document already holds: features, entities and constraints.
fn content_ids(doc: &Value) -> HashSet<String> {
    let mut ids = HashSet::new();
    for feature in doc
        .get("features")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        if let Some(id) = feature.get("id").and_then(Value::as_str) {
            ids.insert(id.to_string());
        }
        if feature.get("kind").and_then(Value::as_str) != Some("sketch") {
            continue;
        }
        for row in feature
            .get("entities")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .chain(
                feature
                    .get("constraints")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten(),
            )
        {
            if let Some(id) = row.get("id").and_then(Value::as_str) {
                ids.insert(id.to_string());
            }
        }
    }
    ids
}

fn feature_ids(doc: &Value) -> HashSet<String> {
    doc.get("features")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|feature| feature.get("id").and_then(Value::as_str))
        .map(str::to_string)
        .collect()
}

fn feature_exists(doc: &Value, feature_id: &str) -> bool {
    doc.get("features")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .any(|feature| feature.get("id").and_then(Value::as_str) == Some(feature_id))
}

/// The ids the apply created, the port of `createdIdsBetween`: a new feature,
/// then its entities and constraints, in document order.
fn created_ids_between(before: &Value, after: &Value) -> Vec<String> {
    let before_ids = content_ids(before);
    let mut before_children: BTreeMap<String, HashSet<String>> = BTreeMap::new();
    for feature in before
        .get("features")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(id) = feature.get("id").and_then(Value::as_str) else {
            continue;
        };
        before_children.insert(id.to_string(), child_ids(feature));
    }
    let mut created = Vec::new();
    for feature in after
        .get("features")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let Some(id) = feature.get("id").and_then(Value::as_str) else {
            continue;
        };
        if !before_ids.contains(id) {
            created.push(id.to_string());
        }
        if feature.get("kind").and_then(Value::as_str) != Some("sketch") {
            continue;
        }
        let held = before_children.get(id);
        for row in feature
            .get("entities")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .chain(
                feature
                    .get("constraints")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten(),
            )
        {
            let Some(row_id) = row.get("id").and_then(Value::as_str) else {
                continue;
            };
            if !held.is_some_and(|held| held.contains(row_id)) {
                created.push(row_id.to_string());
            }
        }
    }
    created
}

fn child_ids(feature: &Value) -> HashSet<String> {
    let mut ids = HashSet::new();
    if feature.get("kind").and_then(Value::as_str) != Some("sketch") {
        return ids;
    }
    for row in feature
        .get("entities")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .chain(
            feature
                .get("constraints")
                .and_then(Value::as_array)
                .into_iter()
                .flatten(),
        )
    {
        if let Some(id) = row.get("id").and_then(Value::as_str) {
            ids.insert(id.to_string());
        }
    }
    ids
}

/// The built-in feature ids, below which no user row may be inserted.
const BUILTIN_FEATURE_IDS: [&str; 4] = ["Origin", "Top", "Front", "Right"];

/// Move an already-appended feature into the slot its add named. A non-integer
/// index is ignored rather than truncated; an out-of-range index clamps to the
/// neighbours it could have named. Returns false when the row is absent.
fn insert_feature_at(doc: &mut Value, feature_id: &str, insert_at: f64) -> bool {
    if !insert_at.is_finite() || insert_at.fract() != 0.0 {
        return false;
    }
    let insert_at = insert_at as i64;
    let Some(features) = doc.get_mut("features").and_then(Value::as_array_mut) else {
        return false;
    };
    let Some(from) = features
        .iter()
        .position(|feature| feature.get("id").and_then(Value::as_str) == Some(feature_id))
    else {
        return false;
    };
    let first_user = features
        .iter()
        .position(|feature| {
            let id = feature.get("id").and_then(Value::as_str).unwrap_or("");
            !BUILTIN_FEATURE_IDS.contains(&id)
        })
        .unwrap_or(features.len());
    let to = (first_user as i64)
        .max(insert_at)
        .min(features.len() as i64 - 1) as usize;
    if from != to {
        let feature = features.remove(from);
        features.insert(to, feature);
    }
    true
}

fn rollback_after_insertions(doc: &Value, inserted: &[String]) -> Option<f64> {
    let features = doc.get("features").and_then(Value::as_array)?;
    let mut last: i64 = -1;
    for id in inserted {
        if let Some(index) = features
            .iter()
            .position(|feature| feature.get("id").and_then(Value::as_str) == Some(id))
        {
            last = last.max(index as i64);
        }
    }
    (last >= 0).then(|| (last + 1) as f64)
}

/// One rollback write: park at a position, drop the key (end of stack), or
/// leave the bar alone because the caller's number is not finite.
enum RollbackWrite {
    Set(f64),
    Clear,
    Ignore,
}

fn rollback_write(position: Option<f64>) -> RollbackWrite {
    match position {
        None => RollbackWrite::Clear,
        Some(value) if !value.is_finite() => RollbackWrite::Ignore,
        Some(value) => RollbackWrite::Set(value),
    }
}

/// The port of `applySetRollback`: end-of-stack is the absence of the key.
fn set_rollback(doc: &mut Value, write: RollbackWrite) {
    let position = match write {
        RollbackWrite::Set(position) => position,
        RollbackWrite::Clear => {
            if let Some(object) = doc.as_object_mut() {
                object.shift_remove("rollback");
            }
            return;
        }
        RollbackWrite::Ignore => return,
    };
    let feature_count = doc
        .get("features")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    let Some(object) = doc.as_object_mut() else {
        return;
    };
    if position >= feature_count as f64 {
        object.shift_remove("rollback");
        return;
    }
    let position = position.max(0.0);
    let value = if position.fract() == 0.0 {
        Value::from(position as u64)
    } else {
        Value::from(position)
    };
    object.insert("rollback".to_string(), value);
}

#[cfg(test)]
mod tests;
