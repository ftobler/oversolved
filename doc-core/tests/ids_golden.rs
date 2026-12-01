//! The shared prng and id-source golden, run against the Rust port. The
//! reference streams are written by `frontend/src/drive/__tests__/idsGolden.test.ts`.

use serde::Deserialize;
use serde_json::Value;

use doc_core::ids::{drive_seed_for, step_seed_for, IdSource, DRIVE_ID_SEED};
use doc_core::Prng;

#[derive(Deserialize)]
struct Fixture {
    drive_seed: u32,
    prng: Vec<PrngCase>,
    ids: IdsCase,
    lengths: Vec<IdsCase>,
    seek: SeekCase,
    step: StepCase,
}

#[derive(Deserialize)]
struct PrngCase {
    seed: u32,
    draws: Vec<f64>,
}

#[derive(Deserialize)]
struct IdsCase {
    seed: u32,
    bytes: usize,
    minted: Vec<Minted>,
}

#[derive(Deserialize)]
struct SeekCase {
    seed: u32,
    bytes: usize,
    target: u64,
    minted: Minted,
}

#[derive(Deserialize)]
struct Minted {
    id: String,
    index: u64,
}

#[derive(Deserialize)]
struct StepCase {
    doc_hash: String,
    step: Value,
    step_without_flag: Value,
    drive_seed: u32,
    seed: u32,
    bytes: usize,
    minted: Vec<Minted>,
}

fn fixture() -> Fixture {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/ids_golden.json"
    );
    serde_json::from_str(&std::fs::read_to_string(path).expect("ids golden fixture"))
        .expect("ids golden parses")
}

#[test]
fn the_rust_prng_matches_every_golden_draw() {
    let fixture = fixture();
    assert_eq!(fixture.drive_seed, DRIVE_ID_SEED);
    for case in &fixture.prng {
        let mut rng = Prng::new(case.seed);
        for (index, expected) in case.draws.iter().enumerate() {
            assert_eq!(rng.next_f64(), *expected, "seed {} draw {index}", case.seed);
        }
    }
}

#[test]
fn the_rust_id_source_mints_the_same_ids_and_indices() {
    let fixture = fixture();
    let mut source = IdSource::new(fixture.ids.seed);
    for minted in &fixture.ids.minted {
        assert_eq!(source.mint(fixture.ids.bytes), minted.id);
        assert_eq!(source.index(), minted.index);
    }
}

#[test]
fn short_mints_match_the_same_encoder() {
    let fixture = fixture();
    for case in &fixture.lengths {
        let mut source = IdSource::new(case.seed);
        for minted in &case.minted {
            assert_eq!(source.mint(case.bytes), minted.id);
            assert_eq!(source.index(), minted.index);
        }
    }
}

#[test]
fn seek_moves_the_stream_to_the_recorded_position() {
    let fixture = fixture();
    let mut source = IdSource::new(fixture.seek.seed);
    source.seek(fixture.seek.target);
    assert_eq!(source.mint(fixture.seek.bytes), fixture.seek.minted.id);
    assert_eq!(source.index(), fixture.seek.minted.index);
}

#[test]
fn a_drive_step_seed_reproduces_its_ids() {
    let fixture = fixture();
    let step = &fixture.step;
    assert_eq!(drive_seed_for(&step.doc_hash), step.drive_seed);
    assert_eq!(step_seed_for(&step.doc_hash, &step.step), step.seed);
    // The runner's control flag changes the outcome after the step, not what
    // the step mints.
    assert_eq!(
        step_seed_for(&step.doc_hash, &step.step_without_flag),
        step.seed
    );

    let mut source = IdSource::new(step.seed);
    for minted in &step.minted {
        assert_eq!(source.mint(step.bytes), minted.id);
        assert_eq!(source.index(), minted.index);
    }
}
