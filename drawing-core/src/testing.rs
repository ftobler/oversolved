//! The seeded fuzz driver for the drawing document.
//!
//! The generic harness lives in `doc-core::testing`; this module supplies the
//! drawing seed, its context and a generator over every mutation type, mixing
//! valid payloads with deliberately invalid ones so refusals, no-ops and
//! accepted edits are all exercised. Fifty pinned seeds of two hundred steps
//! run in `just rust-test`.

use doc_core::prng::Prng;
use doc_core::testing::{run_document_fuzz, FuzzDocument, FUZZ_SEEDS, FUZZ_STEPS};

use crate::context::DrawingContext;
use crate::doc::features::{
    Anchor, AnchorRole, DimKind, DrawingFeature, Extreme, HlrAlgo, LeaderStyle, NamedView,
    NoteAttach, NoteLeader, Orientation, ProjectedSide, Ratio, SheetSize, SourceKind, SourceRef,
    TangentEdges, ThreadPart, Tolerance, ViewOrientation,
};
use crate::doc::refs::Ref;
use crate::doc::DrawingDoc;
use crate::mutations::{
    AlongInput, AlongName, AnchorSlot, Clear, DimensionField, DimensionFieldValue, DrawingField,
    DrawingMutation, NoteField, NoteFieldValue, NotePlacement, SheetField, SheetFieldValue,
    TextField, TextFieldValue, TitleBlockField, ViewField, ViewFieldValue,
};

impl FuzzDocument for DrawingDoc {
    type FuzzMutation = DrawingMutation;

    fn seed_doc() -> Self {
        DrawingDoc::new_default()
    }

    fn context() -> Self::Context {
        DrawingContext::standard()
    }

    fn random_mutation(doc: &Self, rng: &mut Prng) -> Self::FuzzMutation {
        match rng.next_u32() % 23 {
            0 => random_drawing_field(rng),
            1 => random_add_sheet(rng),
            2 => random_sheet_field(doc, rng),
            3 => random_title_block_field(doc, rng),
            4 => random_add_base_view(doc, rng),
            5 => random_add_projected_view(doc, rng),
            6 => random_move_view(doc, rng),
            7 => random_view_field(doc, rng),
            8 => random_add_note(doc, rng),
            9 => random_note_field(doc, rng),
            10 => DrawingMutation::RenameFeature {
                target: pick(doc, rng, |feature| feature.is_view()),
                label: random_label(rng),
            },
            11 => DrawingMutation::SetFeatureVisible {
                target: pick(doc, rng, |_| true),
                visible: rng.next_u32() % 2 == 0,
            },
            12 => random_move_feature(doc, rng),
            13 => random_add_dimension(doc, rng),
            14 => random_move_dimension_text(doc, rng),
            15 => random_set_dimension_field(doc, rng),
            16 => random_reattach_anchor(doc, rng),
            17 => random_add_centre_mark(doc, rng),
            18 => random_duplicate_feature(doc, rng),
            19 => random_add_text(doc, rng),
            20 => random_text_field(doc, rng),
            21 => DrawingMutation::MoveViewLabel {
                target: maybe_missing(rng.next_u32(), pick(doc, rng, |feature| feature.is_view())),
                to: [(rng.next_u32() % 200) as f64, (rng.next_u32() % 100) as f64],
            },
            _ => DrawingMutation::DeleteFeature {
                target: pick(doc, rng, |_| true),
                cascade: rng.next_u32() % 2 == 0,
            },
        }
    }
}

fn random_drawing_field(rng: &mut Prng) -> DrawingMutation {
    let (field, value) = match rng.next_u32() % 2 {
        0 => (
            DrawingField::Projection,
            ["first_angle", "third_angle", "sideways"][(rng.next_u32() % 3) as usize],
        ),
        _ => (
            DrawingField::LengthUnit,
            ["mm", "inch", "furlong"][(rng.next_u32() % 3) as usize],
        ),
    };
    DrawingMutation::SetDrawingField {
        field,
        value: value.to_string(),
    }
}

fn random_add_sheet(rng: &mut Prng) -> DrawingMutation {
    let size = match rng.next_u32() % 12 {
        0 => SheetSize::A0,
        1 => SheetSize::A1,
        2 => SheetSize::A2,
        3 => SheetSize::A3,
        4 => SheetSize::A4,
        5 => SheetSize::AnsiA,
        6 => SheetSize::AnsiB,
        7 => SheetSize::AnsiC,
        8 => SheetSize::AnsiD,
        9 => SheetSize::AnsiE,
        10 => SheetSize::Custom {
            width: 300.0,
            height: 400.0,
        },
        _ => SheetSize::Custom {
            width: 0.0,
            height: 400.0,
        },
    };
    let scale = if rng.next_u32() % 6 == 0 {
        Ratio(0, 1)
    } else {
        Ratio(1 + rng.next_u32() % 4, 1)
    };
    DrawingMutation::AddSheet {
        id: explicit_or_minted(rng),
        size,
        orientation: if rng.next_u32() % 2 == 0 {
            Orientation::Landscape
        } else {
            Orientation::Portrait
        },
        scale,
    }
}

fn random_sheet_field(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    let field = match rng.next_u32() % 3 {
        0 => SheetField::Size,
        1 => SheetField::Orientation,
        _ => SheetField::Scale,
    };
    let value = match rng.next_u32() % 8 {
        0 => SheetFieldValue::Size(SheetSize::A4),
        1 => SheetFieldValue::Size(SheetSize::Custom {
            width: -1.0,
            height: 10.0,
        }),
        2 => SheetFieldValue::Orientation(Orientation::Portrait),
        3 => SheetFieldValue::Scale(Ratio(2, 1)),
        4 => SheetFieldValue::Scale(Ratio(0, 1)),
        // Wrong shapes for the named field: the reducer must refuse them.
        5 => SheetFieldValue::Orientation(Orientation::Landscape),
        6 => SheetFieldValue::Scale(Ratio(1, 2)),
        _ => SheetFieldValue::Size(SheetSize::A3),
    };
    DrawingMutation::SetSheetField {
        target: maybe_missing(rng.next_u32(), pick(doc, rng, |feature| feature.is_sheet())),
        field,
        value,
    }
}

fn random_title_block_field(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    let field = [
        TitleBlockField::Title,
        TitleBlockField::Subtitle,
        TitleBlockField::Number,
        TitleBlockField::Revision,
        TitleBlockField::Material,
        TitleBlockField::Tolerances,
        TitleBlockField::SurfaceFinish,
        TitleBlockField::DrawnBy,
        TitleBlockField::CheckedBy,
        TitleBlockField::ApprovedBy,
    ][(rng.next_u32() % 10) as usize];
    let value = if rng.next_u32() % 4 == 0 {
        None
    } else {
        Some(random_label(rng))
    };
    DrawingMutation::SetTitleBlockField {
        target: maybe_missing(rng.next_u32(), pick(doc, rng, |feature| feature.is_sheet())),
        field,
        value,
    }
}

fn random_add_base_view(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    let orientation = match rng.next_u32() % 4 {
        0 => ViewOrientation::Dir {
            dir: [0.0, 0.0, 1.0],
            up: [0.0, 1.0, 0.0],
        },
        1 => ViewOrientation::Dir {
            dir: [0.0, 0.0, 1.0],
            up: [0.0, 0.0, 2.0],
        },
        _ => ViewOrientation::Named {
            named: match rng.next_u32() % 7 {
                0 => NamedView::Front,
                1 => NamedView::Back,
                2 => NamedView::Top,
                3 => NamedView::Bottom,
                4 => NamedView::Left,
                5 => NamedView::Right,
                _ => NamedView::Iso,
            },
        },
    };
    let scale = match rng.next_u32() % 4 {
        0 => None,
        1 => Some(Ratio(0, 2)),
        _ => Some(Ratio(1, 2)),
    };
    DrawingMutation::AddBaseView {
        id: explicit_or_minted(rng),
        sheet: maybe_missing(rng.next_u32(), pick(doc, rng, |feature| feature.is_sheet())),
        source: SourceRef {
            doc_id: if rng.next_u32() % 8 == 0 {
                String::new()
            } else {
                "part-demo".to_string()
            },
            kind: if rng.next_u32() % 2 == 0 {
                SourceKind::Part
            } else {
                SourceKind::Assembly
            },
        },
        label: match rng.next_u32() % 4 {
            0 => Some(random_label(rng)),
            1 => Some(String::new()),
            _ => None,
        },
        orientation,
        scale,
        at: [(rng.next_u32() % 400) as f64, (rng.next_u32() % 300) as f64],
        instances: None,
    }
}

fn random_add_projected_view(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    let from = match rng.next_u32() % 8 {
        0 => ProjectedSide::Left,
        1 => ProjectedSide::Right,
        2 => ProjectedSide::Above,
        3 => ProjectedSide::Below,
        4 => ProjectedSide::AboveLeft,
        5 => ProjectedSide::AboveRight,
        6 => ProjectedSide::BelowLeft,
        _ => ProjectedSide::BelowRight,
    };
    let offset = match rng.next_u32() % 6 {
        0 => 0.0,
        1 => -10.0,
        _ => 20.0 + (rng.next_u32() % 100) as f64,
    };
    // Now and then the wrong placement kind for the side, so both refusals run.
    let shifted = from.axis().is_none() != (rng.next_u32() % 8 == 0);
    DrawingMutation::AddProjectedView {
        id: explicit_or_minted(rng),
        // Mostly a base view, the only parent the reducer accepts; any view now
        // and then keeps the not-a-base-view refusal exercised.
        parent: maybe_missing(
            rng.next_u32(),
            if rng.next_u32() % 4 == 0 {
                pick(doc, rng, |feature| feature.is_view())
            } else {
                pick(doc, rng, |feature| feature.is_base_view())
            },
        ),
        from,
        offset: (!shifted).then_some(offset),
        shift: shifted.then(|| [offset, (rng.next_u32() % 200) as f64 - 100.0]),
    }
}

fn random_move_view(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    DrawingMutation::MoveView {
        target: maybe_missing(rng.next_u32(), pick(doc, rng, |feature| feature.is_view())),
        to: [(rng.next_u32() % 400) as f64, (rng.next_u32() % 300) as f64],
    }
}

fn random_view_field(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    let field = [
        ViewField::Scale,
        ViewField::Orientation,
        ViewField::HiddenLines,
        ViewField::TangentEdges,
        ViewField::Algo,
        ViewField::Bodies,
    ][(rng.next_u32() % 6) as usize];
    let value = match rng.next_u32() % 10 {
        0 => ViewFieldValue::Scale(Ratio(1, 3)),
        1 => ViewFieldValue::Scale(Ratio(0, 3)),
        2 => ViewFieldValue::Toggle(rng.next_u32() % 2 == 0),
        3 => ViewFieldValue::Orientation(ViewOrientation::Named {
            named: NamedView::Top,
        }),
        4 => ViewFieldValue::Tangent(TangentEdges::Visible),
        5 => ViewFieldValue::Algo(HlrAlgo::Poly),
        6 => ViewFieldValue::Bodies(vec!["body-1".to_string()]),
        7 => ViewFieldValue::Clear(Clear),
        8 => ViewFieldValue::Toggle(true),
        _ => ViewFieldValue::Toggle(true),
    };
    DrawingMutation::SetViewField {
        target: maybe_missing(rng.next_u32(), pick(doc, rng, |feature| feature.is_view())),
        field,
        value,
    }
}

fn random_add_note(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    DrawingMutation::AddNote {
        id: explicit_or_minted(rng),
        attach: random_attach(doc, rng),
        at: [(rng.next_u32() % 200) as f64, (rng.next_u32() % 100) as f64],
        text: Some(if rng.next_u32() % 8 == 0 {
            String::new()
        } else {
            random_label(rng)
        }),
        leader: random_leader(rng),
        leader_style: [
            None,
            Some(LeaderStyle::None),
            Some(LeaderStyle::Arrow),
            Some(LeaderStyle::Dot),
        ][(rng.next_u32() % 4) as usize],
    }
}

fn random_attach(doc: &DrawingDoc, rng: &mut Prng) -> NoteAttach {
    if rng.next_u32() % 2 == 0 {
        NoteAttach::Sheet(Ref::new(&pick(doc, rng, |feature| feature.is_sheet())))
    } else {
        NoteAttach::View(Ref::new(&pick(doc, rng, |feature| feature.is_view())))
    }
}

fn random_leader(rng: &mut Prng) -> NoteLeader {
    NoteLeader {
        anchor: (rng.next_u32() % 3 == 0).then(|| random_anchor(rng)),
        at: [(rng.next_u32() % 200) as f64, (rng.next_u32() % 100) as f64],
    }
}

fn random_add_text(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    DrawingMutation::AddText {
        id: explicit_or_minted(rng),
        attach: random_attach(doc, rng),
        at: [(rng.next_u32() % 200) as f64, (rng.next_u32() % 100) as f64],
        text: random_label(rng),
    }
}

fn random_text_field(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    DrawingMutation::SetTextField {
        target: maybe_missing(rng.next_u32(), pick(doc, rng, |feature| feature.is_text())),
        field: if rng.next_u32() % 2 == 0 {
            TextField::Text
        } else {
            TextField::At
        },
        value: match rng.next_u32() % 3 {
            0 => TextFieldValue::Text(random_label(rng)),
            1 => TextFieldValue::Text(String::new()),
            _ => TextFieldValue::At([3.0, 4.0]),
        },
    }
}

fn random_note_field(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    let field = match rng.next_u32() % 5 {
        0 => NoteField::Text,
        1 => NoteField::At,
        2 => NoteField::Attach,
        3 => NoteField::LeaderStyle,
        _ => NoteField::Leader,
    };
    let value = match rng.next_u32() % 7 {
        0 => NoteFieldValue::Text(random_label(rng)),
        1 => NoteFieldValue::Text(String::new()),
        2 => NoteFieldValue::At([1.0, 2.0]),
        3 => NoteFieldValue::Leader(random_leader(rng)),
        4 => NoteFieldValue::Text("dot".to_string()),
        5 => NoteFieldValue::Clear(Clear),
        _ => NoteFieldValue::Attach(NotePlacement {
            attach: random_attach(doc, rng),
            at: [5.0, 6.0],
            leader: random_leader(rng),
        }),
    };
    DrawingMutation::SetNoteField {
        target: maybe_missing(rng.next_u32(), pick(doc, rng, |feature| feature.is_note())),
        field,
        value,
    }
}

fn random_move_feature(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    DrawingMutation::MoveFeature {
        target: maybe_missing(rng.next_u32(), pick(doc, rng, |_| true)),
        index: rng.next_u32() % 6,
    }
}

fn pick(doc: &DrawingDoc, rng: &mut Prng, predicate: impl Fn(&DrawingFeature) -> bool) -> String {
    let ids: Vec<&DrawingFeature> = doc
        .features
        .iter()
        .filter(|feature| predicate(feature))
        .collect();
    if ids.is_empty() {
        return "missing".to_string();
    }
    ids[(rng.next_u32() as usize) % ids.len()].id().to_string()
}

fn maybe_missing(roll: u32, id: String) -> String {
    if roll % 10 == 0 {
        "missing".to_string()
    } else {
        id
    }
}

fn explicit_or_minted(rng: &mut Prng) -> Option<String> {
    match rng.next_u32() % 3 {
        0 => None,
        1 => Some(format!("f{:08x}", rng.next_u32())),
        _ => None,
    }
}

fn random_label(rng: &mut Prng) -> String {
    format!("label {}", rng.next_u32() % 10)
}

#[test]
fn drawing_fuzz_pinned_seeds() {
    for seed in FUZZ_SEEDS {
        run_document_fuzz::<DrawingDoc>(seed, FUZZ_STEPS);
    }
}

fn random_anchor(rng: &mut Prng) -> Anchor {
    let role = match rng.next_u32() % 9 {
        0 => AnchorRole::Whole,
        1 => AnchorRole::Start,
        2 => AnchorRole::End,
        3 => AnchorRole::Mid,
        4 => AnchorRole::Center,
        5 => AnchorRole::Vertex,
        6 => AnchorRole::Outline {
            extreme: if rng.next_u32() % 2 == 0 {
                Extreme::XMin
            } else {
                Extreme::YMax
            },
        },
        7 => AnchorRole::Thread {
            part: [ThreadPart::Major, ThreadPart::MajorB, ThreadPart::End]
                [(rng.next_u32() % 3) as usize],
        },
        _ => AnchorRole::Axis,
    };
    Anchor {
        r#ref: if rng.next_u32() % 8 == 0 {
            String::new()
        } else {
            format!("q{}", rng.next_u32() % 4)
        },
        role,
        instance: None,
    }
}

fn random_add_dimension(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    let kind = match rng.next_u32() % 5 {
        0 => DimKind::Linear,
        1 => DimKind::Aligned,
        2 => DimKind::Radius,
        3 => DimKind::Diameter,
        _ => DimKind::Angle,
    };
    // Mostly the direction its kind needs, sometimes a refused one: missing on
    // a linear, present on another kind, or a zero vector.
    let along = match rng.next_u32() % 8 {
        0 => None,
        1 => Some(AlongInput::Vector([0.0, 0.0, 0.0])),
        2 => Some(AlongInput::Name(AlongName::ViewY)),
        3 => Some(AlongInput::Vector([1.0, 1.0, 0.0])),
        _ if kind == DimKind::Linear => Some(AlongInput::Name(AlongName::ViewX)),
        _ => None,
    };
    let has_b = rng.next_u32() % 4 != 0;
    DrawingMutation::AddDimension {
        id: explicit_or_minted(rng),
        view: maybe_missing(rng.next_u32(), pick(doc, rng, |feature| feature.is_view())),
        kind,
        along,
        a: random_anchor(rng),
        b: has_b.then(|| random_anchor(rng)),
        text_at: [(rng.next_u32() % 200) as f64, (rng.next_u32() % 100) as f64],
    }
}

fn random_move_dimension_text(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    DrawingMutation::MoveDimensionText {
        target: maybe_missing(
            rng.next_u32(),
            pick(doc, rng, |feature| feature.is_dimension()),
        ),
        to: [(rng.next_u32() % 200) as f64, (rng.next_u32() % 100) as f64],
    }
}

fn random_set_dimension_field(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    let field = match rng.next_u32() % 6 {
        0 => DimensionField::Text,
        1 => DimensionField::Precision,
        2 => DimensionField::Space,
        3 => DimensionField::Along,
        4 => DimensionField::Rays,
        _ => DimensionField::Tolerance,
    };
    let value = match rng.next_u32() % 12 {
        0 => DimensionFieldValue::Text(random_label(rng)),
        1 => DimensionFieldValue::Text(String::new()),
        2 => DimensionFieldValue::Precision(2),
        3 => DimensionFieldValue::Tolerance(Tolerance::Symmetric { value: 0.1 }),
        4 => DimensionFieldValue::Tolerance(Tolerance::Limits {
            upper: 0.1,
            lower: f64::NAN,
        }),
        5 => DimensionFieldValue::Text("3d".to_string()),
        6 => DimensionFieldValue::Text("2d".to_string()),
        7 => DimensionFieldValue::Text("z".to_string()),
        8 => DimensionFieldValue::Vector([0.0, 1.0, 1.0]),
        9 => DimensionFieldValue::Rays([[2.0, 0.0, 0.0], [0.0, 1.0, 1.0]]),
        10 => DimensionFieldValue::Rays([[1.0, 0.0, 0.0], [0.0, 0.0, 0.0]]),
        _ => DimensionFieldValue::Clear(Clear),
    };
    DrawingMutation::SetDimensionField {
        target: maybe_missing(
            rng.next_u32(),
            pick(doc, rng, |feature| feature.is_dimension()),
        ),
        field,
        value,
    }
}

fn random_reattach_anchor(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    DrawingMutation::ReattachAnchor {
        target: maybe_missing(
            rng.next_u32(),
            pick(doc, rng, |feature| {
                feature.is_dimension() || feature.is_note() || feature.is_centre_mark()
            }),
        ),
        which: Some(if rng.next_u32() % 2 == 0 {
            AnchorSlot::A
        } else {
            AnchorSlot::B
        }),
        anchor: random_anchor(rng),
    }
}

/// Any feature kind, so the refusal of a kind that cannot be duplicated is
/// exercised beside the base view and note copies, with an offset large
/// enough to reach the frame clamp now and then.
fn random_duplicate_feature(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    let step = |roll: u32| (roll % 900) as f64 - 450.0;
    DrawingMutation::DuplicateFeature {
        target: maybe_missing(rng.next_u32(), pick(doc, rng, |_| true)),
        id: explicit_or_minted(rng),
        offset: [step(rng.next_u32()), step(rng.next_u32())],
    }
}

fn random_add_centre_mark(doc: &DrawingDoc, rng: &mut Prng) -> DrawingMutation {
    let mut anchor = random_anchor(rng);
    anchor.role = if rng.next_u32() % 2 == 0 {
        AnchorRole::Center
    } else {
        AnchorRole::Axis
    };
    DrawingMutation::AddCentreMark {
        id: explicit_or_minted(rng),
        view: maybe_missing(rng.next_u32(), pick(doc, rng, |feature| feature.is_view())),
        anchor,
    }
}
