//! The plan's in-gate generator: random strip chains (panel lengths, bend
//! angles 5 to 180 degrees, radii, signed directions, widths), 200 pinned
//! seeds, checked against the flat length identity, the K = 0.5 volume
//! identity, the tree shape, deterministic bytes and the bend-table limits.
//!
//! One seed is forced to exactly 180 degrees so the null setback and deduction
//! are exercised.

use sheet_core::codec::encode_outcome;
use sheet_core::model::BendDirection;

#[path = "common/mod.rs"]
mod common;

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> f64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        (x.wrapping_mul(0x2545_F491_4F6C_DD1D) >> 11) as f64 / (1u64 << 53) as f64
    }

    fn range(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.next()
    }
}

fn pins() -> Vec<u64> {
    let text = std::fs::read_to_string("tests/fixtures/property_fuzz.seeds").expect("pinned seeds");
    text.lines()
        .filter(|l| !l.trim().is_empty() && !l.trim_start().starts_with('#'))
        .map(|l| l.trim().parse::<u64>().expect("seed"))
        .collect()
}

fn build(seed: u64) -> common::Generated {
    let mut rng = Rng(seed
        .wrapping_mul(0x9E37_79B9_7F4A_7C15)
        .wrapping_add(0xD1B5_4A32_D192_ED03));
    let panels = 1 + (rng.next() * 4.0) as usize;
    let lines: Vec<f64> = (0..panels).map(|_| rng.range(10.0, 120.0)).collect();
    let mut turns: Vec<f64> = (0..panels - 1)
        .map(|_| {
            let a = rng.range(5.0, 180.0).to_radians();
            if rng.next() < 0.5 {
                -a
            } else {
                a
            }
        })
        .collect();
    // Force one case to the exact 180 degree limit.
    if seed == 7 && !turns.is_empty() {
        turns[0] = std::f64::consts::PI;
        for t in turns.iter_mut().skip(1) {
            *t = t.abs();
        }
    }
    let r = rng.range(1.0, 6.0);
    let t = rng.range(1.0, 3.0);
    let width = rng.range(10.0, 80.0);
    common::generate(&lines, &turns, r, t, width, 0.5)
}

#[test]
fn the_generated_strip_holds_every_invariant() {
    let pins = pins();
    assert_eq!(pins.len(), 200, "the pinned seed list is the ratchet");
    for seed in pins {
        let g = build(seed);
        let (out, roles) =
            sheet_core::recognize(&g.facts).unwrap_or_else(|r| panic!("seed {seed}: {r:?}"));
        assert_eq!(out.model.panels.len(), g.lines.len(), "seed {seed} panels");
        assert_eq!(out.model.bends.len(), g.turns.len(), "seed {seed} bends");
        assert_eq!(out.model.fixed_panel, 0, "seed {seed} fixed panel");
        assert_eq!(
            out.flat.fixed_frame, out.model.panels[0].to_flat,
            "seed {seed} fixed frame"
        );

        let mut flat_len = 0.0;
        for (i, b) in out.model.bends.iter().enumerate() {
            let want_angle = g.turns[i].abs();
            assert!(
                (b.bend_angle - want_angle).abs() < 1e-9,
                "seed {seed} angle {i}"
            );
            assert!(
                (b.inner_radius - g.r).abs() < 1e-9,
                "seed {seed} radius {i}"
            );
            let want_dir = if g.turns[i] > 0.0 {
                BendDirection::Up
            } else {
                BendDirection::Down
            };
            assert_eq!(b.direction, want_dir, "seed {seed} direction {i}");
            let want_ba = want_angle * (g.r + 0.5 * g.t);
            assert!((b.allowance - want_ba).abs() < 1e-9, "seed {seed} BA {i}");
            flat_len += want_ba;
        }
        flat_len += g.lines.iter().sum::<f64>();
        let x_extent = out.flat.bbox[1][0] - out.flat.bbox[0][0];
        assert!(
            (x_extent - flat_len).abs() < 1e-7,
            "seed {seed} flat length {x_extent} vs {flat_len}"
        );
        if (out.flat.area - flat_len * g.width).abs() / (flat_len * g.width) >= 1e-9 {
            eprintln!(
                "seed {seed} flat_len {flat_len} width {} area {} outer {} holes {}",
                g.width,
                out.flat.area,
                out.flat.outer.len(),
                out.flat.holes.len()
            );
            for (i, lp) in std::iter::once(&out.flat.outer)
                .chain(out.flat.holes.iter())
                .enumerate()
            {
                let pts: Vec<[f64; 2]> = lp.iter().flat_map(|c| [c.start(), c.end()]).collect();
                let minx = pts.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min);
                let maxx = pts.iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max);
                let miny = pts.iter().map(|p| p[1]).fold(f64::INFINITY, f64::min);
                let maxy = pts.iter().map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max);
                eprintln!(
                    "loop {i}: {} curves x {minx}..{maxx} y {miny}..{maxy}",
                    lp.len()
                );
            }
        }
        assert!(
            (out.flat.area - flat_len * g.width).abs() / (flat_len * g.width) < 1e-9,
            "seed {seed} area"
        );
        // At K = 0.5 the neutral is the mid-surface: area * t equals the solid.
        let predicted = out.flat.area * out.model.thickness;
        assert!(
            (predicted - g.volume).abs() / g.volume < 1e-9,
            "seed {seed} volume"
        );

        // The far panel's mapped tangent line is exactly BA from the near one.
        for i in 0..out.model.bends.len() {
            let near_edge = &g.facts.edges[g.near_edge[i] as usize].curve;
            let far_edge = &g.facts.edges[g.far_edge[i] as usize].curve;
            let mid = |p0: [f64; 3], p1: [f64; 3]| {
                [(p0[0] + p1[0]) / 2.0, (p0[1] + p1[1]) / 2.0, g.width / 2.0]
            };
            let near = out.model.panels[g.near_panel[i]]
                .to_flat
                .apply(mid(near_edge.start(), near_edge.end()));
            let far = out.model.panels[g.far_panel[i]]
                .to_flat
                .apply(mid(far_edge.start(), far_edge.end()));
            // The far panel's mapped tangent line is exactly BA along the strip.
            let gap = (far[0] - near[0]).abs();
            assert!(
                (gap - out.model.bends[i].allowance).abs() < 1e-7,
                "seed {seed} tangent gap {gap} vs {}",
                out.model.bends[i].allowance
            );
        }

        for row in &out.flat.bend_table {
            let at_limit = row.angle_deg >= 180.0 - 1e-9;
            assert_eq!(
                row.bend_deduction.is_none(),
                at_limit,
                "seed {seed} BD null at 180"
            );
            assert_eq!(
                row.outer_setback.is_none(),
                at_limit,
                "seed {seed} OSSB null at 180"
            );
        }

        // Deterministic bytes: the same facts encode the same reply.
        let again = sheet_core::recognize(&g.facts).unwrap();
        let bytes1 = encode_outcome(&out, &roles);
        let bytes2 = encode_outcome(&again.0, &again.1);
        assert_eq!(bytes1, bytes2, "seed {seed} determinism");
    }
}

#[test]
fn the_one_hundred_eighty_seed_is_present() {
    let g = build(7);
    let (out, _) = sheet_core::recognize(&g.facts).expect("180 strip recognizes");
    let row = &out.flat.bend_table[0];
    assert!((row.angle_deg - 180.0).abs() < 1e-9);
    assert!(row.bend_deduction.is_none());
    assert!(row.outer_setback.is_none());
}
