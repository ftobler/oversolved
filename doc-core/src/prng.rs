//! mulberry32, byte-for-byte the stream `utils/core/prng.ts` `makePrng` draws.
//!
//! Every seeded fuzz and every journal generation depends on this exact
//! arithmetic, so the port is frozen by the shared `ids_golden.json` fixture and
//! checked against the TypeScript implementation, never re-derived by hand.

/// A deterministic 32-bit-seed generator. One draw advances exactly one step,
/// matching a call to the TS closure.
#[derive(Clone, Debug)]
pub struct Prng {
    state: u32,
}

impl Prng {
    pub fn new(seed: u32) -> Self {
        Self { state: seed }
    }

    /// One draw in `[0, 1)`.
    pub fn next_f64(&mut self) -> f64 {
        self.state = self.state.wrapping_add(0x6d2b79f5);
        let mut t = self.state;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        f64::from(t ^ (t >> 14)) / 4_294_967_296.0
    }

    /// A draw as a 32-bit integer. `next_f64` is `n / 2^32` for an integer n, so
    /// multiplying back is exact; callers that need a small range still modulo.
    pub fn next_u32(&mut self) -> u32 {
        (self.next_f64() * 4_294_967_296.0) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::Prng;

    #[test]
    fn draws_the_frozen_prng_test_stream() {
        // The same pinned first draws `utils/core/__tests__/prng.test.ts` holds.
        let pinned = [
            (0u32, [0.26642920868471265, 0.0003297457005828619]),
            (1, [0.6270739405881613, 0.002735721180215478]),
            (990, [0.8008275981992483, 0.6351146074011922]),
        ];
        for (seed, expected) in pinned {
            let mut rng = Prng::new(seed);
            for value in expected {
                assert_eq!(rng.next_f64(), value, "seed {seed}");
            }
        }
    }

    #[test]
    fn draws_in_the_unit_interval() {
        let mut rng = Prng::new(7);
        for _ in 0..10_000 {
            let value = rng.next_f64();
            assert!((0.0..1.0).contains(&value));
        }
    }
}
