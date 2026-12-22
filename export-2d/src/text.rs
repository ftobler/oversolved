//! Helvetica text metrics from the Adobe core-14 AFM, no font file.
//!
//! Text is measured so a leader or a title block field can be laid out before
//! anything is drawn. The widths are the Adobe Helvetica AFM glyph widths for
//! the WinAnsi codes 32..255, in thousandths of an em. The cap height is 718,
//! so a requested text height of `h` is a font size of `h / 0.718`: the glyph
//! capitals then stand exactly `h` millimetres tall. R11: nothing is fetched and
//! no font is embedded; the SVG names metric-compatible families.

/// Helvetica's cap height as a fraction of the em, from the AFM `CapHeight`.
pub const CAP_HEIGHT: f64 = 0.718;

/// The baseline step between the lines of a multi-line text, in text heights.
/// Every writer lays lines out with it, so a caller can place geometry under
/// the last line.
pub const LINE_ADVANCE: f64 = 1.3;

/// The font size that makes capitals stand `height` millimetres tall.
pub fn font_size(height: f64) -> f64 {
    height / CAP_HEIGHT
}

/// Advance width in thousandths of an em for one WinAnsi code. A code outside
/// 32..255, or an unassigned WinAnsi slot, advances as `?`: the fallback keeps
/// a measurement finite instead of refusing a note the author can still see.
pub fn advance_units(character: char) -> u16 {
    let code = character as u32;
    if (32..=255).contains(&code) {
        WIDTHS[(code - 32) as usize]
    } else {
        QUESTION
    }
}

/// The advance width of one character in millimetres at the given text height.
pub fn advance(character: char, height: f64) -> f64 {
    advance_units(character) as f64 / 1000.0 * font_size(height)
}

/// The width of one line of text in millimetres at the given text height. A
/// multi-line string measures its widest line, since exported text is laid out
/// line by line.
pub fn width(text: &str, height: f64) -> f64 {
    text.split('\n')
        .map(|line| line.chars().map(|c| advance(c, height)).sum::<f64>())
        .fold(0.0, f64::max)
}

/// The width of a line in thousandths of an em, the form the AFM test checks.
pub fn width_units(text: &str) -> u32 {
    text.split('\n')
        .map(|line| line.chars().map(|c| advance_units(c) as u32).sum::<u32>())
        .max()
        .unwrap_or(0)
}

const QUESTION: u16 = 556;

// WinAnsi 32..255, 16 per row. Undefined WinAnsi slots (127, 129, 141, 143,
// 144, 157) carry the question mark width.
#[rustfmt::skip]
const WIDTHS: [u16; 224] = [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
    1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
    333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
    556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584, 556,
    556, 556, 222, 556, 333, 1000, 556, 556, 333, 1000, 667, 333, 1000, 556, 611, 556,
    556, 222, 222, 333, 333, 350, 556, 1000, 333, 1000, 500, 333, 944, 556, 500, 667,
    278, 333, 556, 556, 556, 556, 260, 556, 333, 737, 370, 556, 584, 333, 737, 333,
    400, 584, 333, 333, 333, 556, 537, 278, 333, 333, 365, 556, 834, 834, 834, 611,
    667, 667, 667, 667, 667, 667, 1000, 722, 667, 667, 667, 667, 278, 278, 278, 278,
    722, 722, 778, 778, 778, 778, 778, 584, 778, 722, 722, 722, 722, 667, 667, 611,
    556, 556, 556, 556, 556, 556, 889, 500, 556, 556, 556, 556, 278, 278, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500,
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hello_width_is_the_afm_sum_over_the_cap_height() {
        // H 722 + e 556 + l 222 + l 222 + o 556.
        assert_eq!(width_units("Hello"), 2278);
        let expected = 2278.0 * 3.5 / 718.0;
        assert!((width("Hello", 3.5) - expected).abs() < 1e-12);
    }

    #[test]
    fn an_unknown_glyph_advances_as_a_question_mark() {
        assert_eq!(advance_units('\u{2300}'), advance_units('?'));
        assert_eq!(advance_units('Ø'), 778);
    }

    #[test]
    fn a_multiline_string_measures_its_widest_line() {
        assert!(width("ab\nabcdef", 3.5) > width("ab", 3.5));
        assert_eq!(width("ab\nabcdef", 3.5), width("abcdef", 3.5));
    }

    #[test]
    fn font_size_makes_capitals_the_requested_height() {
        assert!((font_size(3.5) * CAP_HEIGHT - 3.5).abs() < 1e-12);
    }
}
