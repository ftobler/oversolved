//! The addressable seeded id source, byte-for-byte the port of
//! `drive/seededIds.ts`.
//!
//! A drive run seeds each step from the authored document before it and the
//! step's own content, so chunking the same script across `run` calls mints the
//! same ids. The engine exposes `reseed` for that. Identical sequences in both
//! languages are what lets a later part port move the engine without moving a
//! journal, a replay or a fuzz pin.

use serde_json::Value;

use crate::hash::stable_json;
use crate::prng::Prng;

pub const DRIVE_ID_SEED: u32 = 0x5eed_0001;

/// FNV-1a over the string's UTF-16 code units, mixed into the given seed. This
/// is not a security primitive; it only has to be stable and spread, exactly as
/// the TS `mixText` is.
pub fn mix_text(text: &str, seed: u32) -> u32 {
    let mut mixed = seed;
    for unit in text.encode_utf16() {
        mixed ^= u32::from(unit);
        mixed = mixed.wrapping_mul(0x0100_0193);
    }
    mixed
}

/// The seed one drive operation mints under, derived from the starting
/// document's content hash.
pub fn drive_seed_for(doc_hash: &str) -> u32 {
    DRIVE_ID_SEED ^ mix_text(doc_hash, 0x811c_9dc5)
}

fn step_content(step: &Value) -> Value {
    match step {
        Value::Object(map) => {
            let mut content = map.clone();
            content.shift_remove("continueOnError");
            Value::Object(content)
        }
        other => other.clone(),
    }
}

/// The seed one script step mints under: the authored document immediately
/// before the step mixed with the step's own content. The runner's
/// `continueOnError` control flag is excluded because it changes what happens
/// after the step, not what the step mints.
pub fn step_seed_for(doc_hash: &str, step: &Value) -> u32 {
    mix_text(&stable_json(&step_content(step)), drive_seed_for(doc_hash))
}

/// A seeded id source. `index()` is the number of generator steps consumed;
/// `seek` moves the sequence to a recorded position.
#[derive(Clone, Debug)]
pub struct IdSource {
    seed: u32,
    prng: Prng,
    steps: u64,
}

impl IdSource {
    pub fn new(seed: u32) -> Self {
        Self {
            seed,
            prng: Prng::new(seed),
            steps: 0,
        }
    }

    pub fn seed(&self) -> u32 {
        self.seed
    }

    pub fn index(&self) -> u64 {
        self.steps
    }

    /// Mint a base64url id from `bytes` draws.
    pub fn mint(&mut self, bytes: usize) -> String {
        let mut raw = Vec::with_capacity(bytes);
        for _ in 0..bytes {
            raw.push((self.prng.next_f64() * 256.0) as u8);
            self.steps += 1;
        }
        base64url(&raw)
    }

    /// Move the stream to `target` draws consumed. A backwards seek replays the
    /// generator from its seed, because the stream is not invertible.
    pub fn seek(&mut self, target: u64) {
        if target < self.steps {
            self.prng = Prng::new(self.seed);
            self.steps = 0;
        }
        while self.steps < target {
            self.prng.next_f64();
            self.steps += 1;
        }
    }
}

fn base64url(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = chunk.get(1).copied().map(u32::from);
        let b2 = chunk.get(2).copied().map(u32::from);
        let triple = (b0 << 16) | (b1.unwrap_or(0) << 8) | b2.unwrap_or(0);
        out.push(char::from(ALPHABET[(triple >> 18) as usize & 0x3f]));
        out.push(char::from(ALPHABET[(triple >> 12) as usize & 0x3f]));
        if b1.is_some() {
            out.push(char::from(ALPHABET[(triple >> 6) as usize & 0x3f]));
        }
        if b2.is_some() {
            out.push(char::from(ALPHABET[triple as usize & 0x3f]));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64url_matches_the_standard_no_pad_encoding() {
        assert_eq!(base64url(b""), "");
        assert_eq!(base64url(b"f"), "Zg");
        assert_eq!(base64url(b"fo"), "Zm8");
        assert_eq!(base64url(b"foo"), "Zm9v");
        assert_eq!(base64url(&[0xfb, 0xff]), "-_8");
    }

    #[test]
    fn step_seed_ignores_the_continue_flag() {
        let hash = "a1b2c3";
        let with = serde_json::json!({ "mutation": { "type": "noop" }, "continueOnError": true });
        let without = serde_json::json!({ "mutation": { "type": "noop" } });
        assert_eq!(step_seed_for(hash, &with), step_seed_for(hash, &without));
    }

    #[test]
    fn backwards_seek_replays_the_same_stream() {
        let mut source = IdSource::new(DRIVE_ID_SEED);
        let first = source.mint(12);
        let index = source.index();
        source.seek(index);
        let second = source.mint(12);
        source.seek(index);
        assert_eq!(source.mint(12), second);
        source.seek(0);
        assert_eq!(source.mint(12), first);
    }
}
