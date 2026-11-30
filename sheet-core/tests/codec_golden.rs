//! The SHT1 golden bytes: the TS codec writes the fixture and the Rust codec
//! reads it, so a layout change on either side fails both suites.

use sheet_core::codec::{decode_input, encode_input, CodecError};
use sheet_core::model::SheetFacts;

fn facts() -> SheetFacts {
    let text = std::fs::read_to_string("tests/fixtures/codec_golden.json").expect("golden json");
    serde_json::from_str(&text).expect("golden facts")
}

fn golden() -> Vec<u8> {
    std::fs::read("tests/fixtures/codec_golden.bin").expect("golden bin")
}

#[test]
fn the_ts_golden_bytes_are_the_rust_encoding() {
    assert_eq!(encode_input(&facts()), golden());
}

#[test]
fn the_golden_bytes_decode_to_the_same_facts() {
    assert_eq!(decode_input(&golden()).unwrap(), facts());
}

#[test]
fn a_magic_or_version_change_is_a_codec_error() {
    let mut bytes = golden();
    bytes[0] = b'X';
    assert_eq!(decode_input(&bytes), Err(CodecError::BadMagic));
    let mut bytes = golden();
    bytes[4] = 7;
    assert_eq!(decode_input(&bytes), Err(CodecError::BadVersion(7)));
    let mut bytes = golden();
    bytes.truncate(9);
    assert_eq!(decode_input(&bytes), Err(CodecError::Eof));
}
