//! The load gate's expression evaluator: the part of `kernel/evalExpr.ts` a
//! count or a positive thickness can use.
//!
//! mathjs is a full expression engine (units, matrices, complexes, functions).
//! The loader only asks two questions of a string value: is it a positive
//! integer count, and is it a positive thickness? Unknown constructs answer
//! `NaN`, which the callers read as "not resolvable yet, the solve checks it".
//!
//! The grammar follows mathjs's own parser for the shapes a stored expression
//! takes, including its implicit-multiplication "rule 2" (`10/2(3)` is
//! `(10/2) * 3`), `%` as `mod`, `log(x)` as the natural log and the
//! hex/binary/octal literals `0x10`, `0b101`, `0o17`. Units, matrices,
//! comparisons and user functions are out of scope and answer `NaN`; the solve
//! owns those, the same as mathjs's non-number results. `eval_expr.ts` and this
//! parser are pinned to one fixture (`tests/fixtures/eval_expr.json`).

/// Evaluate an expression string; `NaN` on any failure, a non-number, an
/// unknown name or a non-finite result.
pub(crate) fn eval_expr(expr: &str) -> f64 {
    let trimmed = expr.trim();
    if trimmed.is_empty() {
        return f64::NAN;
    }
    let mut parser = Parser {
        text: trimmed,
        pos: 0,
    };
    let value = match parser.expression() {
        Some(value) => value,
        None => return f64::NAN,
    };
    parser.skip_space();
    if parser.pos != parser.text.len() || !value.is_finite() {
        return f64::NAN;
    }
    value
}

/// What the last parsed factor was, for mathjs's one number-start rule: a
/// number may begin an implicit factor only after a non-constant (or `!`).
#[derive(Clone, Copy, PartialEq, Eq)]
enum Last {
    Constant,
    Factorial,
    Other,
}

struct Parser<'a> {
    text: &'a str,
    pos: usize,
}

impl<'a> Parser<'a> {
    fn bytes(&self) -> &'a [u8] {
        self.text.as_bytes()
    }

    fn peek(&self) -> Option<u8> {
        self.bytes().get(self.pos).copied()
    }

    fn bump(&mut self) -> Option<u8> {
        let byte = self.peek()?;
        self.pos += 1;
        Some(byte)
    }

    fn skip_space(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.pos += 1;
        }
    }

    /// `+` and `-` at the lowest precedence.
    fn expression(&mut self) -> Option<f64> {
        let mut value = self.term()?;
        loop {
            self.skip_space();
            match self.peek() {
                Some(b'+') => {
                    self.pos += 1;
                    value += self.term()?;
                }
                Some(b'-') => {
                    self.pos += 1;
                    value -= self.term()?;
                }
                _ => return Some(value),
            }
        }
    }

    /// `*`, `/` and `%`. Each operand is an implicit-multiplication chain, so
    /// mathjs's rule 2 (see `rule2`) applies before the explicit operator.
    fn term(&mut self) -> Option<f64> {
        let mut value = self.implicit()?;
        loop {
            self.skip_space();
            match self.peek() {
                Some(b'*') => {
                    self.pos += 1;
                    value *= self.implicit()?;
                }
                Some(b'/') => {
                    self.pos += 1;
                    value /= self.implicit()?;
                }
                Some(b'%') => {
                    self.pos += 1;
                    let right = self.implicit()?;
                    value = mathjs_mod(value, right);
                }
                _ => return Some(value),
            }
        }
    }

    /// A chain of juxtaposed factors: `2 pi`, `2(3)`, `(2+3)2`.
    fn implicit(&mut self) -> Option<f64> {
        let (mut value, mut last) = self.rule2()?;
        loop {
            self.skip_space();
            let starts = match self.peek() {
                Some(b'(') => true,
                Some(byte) if byte.is_ascii_alphabetic() || byte == b'_' => true,
                Some(byte) if byte.is_ascii_digit() || byte == b'.' => last != Last::Constant,
                _ => false,
            };
            if !starts {
                return Some(value);
            }
            let (factor, factor_last) = self.rule2()?;
            value *= factor;
            last = factor_last;
        }
    }

    /// mathjs's "rule 2": `[unaryPrefixOp]?[number] / [number] [symbol|(]`
    /// gives the explicit division higher precedence than the implicit
    /// multiplication, so `10/2(3)` is `(10/2) * 3` and `10/2*3` stays `15`.
    fn rule2(&mut self) -> Option<(f64, Last)> {
        let (value, last) = self.unary()?;
        self.skip_space();
        if self.peek() != Some(b'/') || last != Last::Constant {
            return Some((value, last));
        }
        let save = self.pos;
        self.pos += 1;
        self.skip_space();
        let Some(rhs) = self.number() else {
            self.pos = save;
            return Some((value, last));
        };
        self.skip_space();
        let symbol_follows = match self.peek() {
            Some(b'(') => true,
            Some(byte) => byte.is_ascii_alphabetic() || byte == b'_',
            None => false,
        };
        if symbol_follows {
            // The factor after the division stays for the caller's implicit loop.
            return Some((value / rhs, Last::Other));
        }
        self.pos = save;
        Some((value, last))
    }

    /// A leading sign, then a power.
    fn unary(&mut self) -> Option<(f64, Last)> {
        self.skip_space();
        match self.peek() {
            Some(b'+') => {
                self.pos += 1;
                self.unary()
            }
            Some(b'-') => {
                self.pos += 1;
                let (value, last) = self.unary()?;
                // A negated literal is still `[unaryPrefixOp]?[number]` for rule 2.
                let last = if last == Last::Constant {
                    Last::Constant
                } else {
                    Last::Other
                };
                Some((-value, last))
            }
            _ => self.power(),
        }
    }

    /// `^` binds to the right; the exponent is a full unary chain, so `2^-1`
    /// and `2^3!` read as mathjs does.
    fn power(&mut self) -> Option<(f64, Last)> {
        let (base, last) = self.postfix()?;
        self.skip_space();
        if self.peek() == Some(b'^') {
            self.pos += 1;
            let (exponent, _) = self.unary()?;
            return Some((base.powf(exponent), Last::Other));
        }
        Some((base, last))
    }

    /// A primary with any factorial postfixes (`5!`, `3!!`).
    fn postfix(&mut self) -> Option<(f64, Last)> {
        let (mut value, mut last) = self.primary()?;
        loop {
            self.skip_space();
            if self.peek() != Some(b'!') {
                return Some((value, last));
            }
            self.pos += 1;
            value = factorial(value)?;
            last = Last::Factorial;
        }
    }

    fn primary(&mut self) -> Option<(f64, Last)> {
        self.skip_space();
        match self.peek()? {
            b'(' => {
                self.pos += 1;
                let inner = self.expression()?;
                self.skip_space();
                if self.bump() != Some(b')') {
                    return None;
                }
                Some((inner, Last::Other))
            }
            byte if byte.is_ascii_digit() || byte == b'.' => Some((self.number()?, Last::Constant)),
            byte if byte.is_ascii_alphabetic() || byte == b'_' => Some((self.name()?, Last::Other)),
            _ => None,
        }
    }

    /// A decimal number, or the `0x`/`0b`/`0o` literal spelling mathjs accepts.
    fn number(&mut self) -> Option<f64> {
        if self.peek() == Some(b'0') {
            if let Some(base @ (b'x' | b'X' | b'b' | b'B' | b'o' | b'O')) =
                self.bytes().get(self.pos + 1).copied()
            {
                let radix = match base {
                    b'x' | b'X' => 16,
                    b'b' | b'B' => 2,
                    _ => 8,
                };
                let start = self.pos + 2;
                let mut end = start;
                while let Some(byte) = self.bytes().get(end) {
                    if byte.is_ascii_hexdigit() && (*byte as char).is_digit(radix) {
                        end += 1;
                    } else {
                        break;
                    }
                }
                if end == start {
                    return None;
                }
                let text = &self.text[start..end];
                let value = u64::from_str_radix(text, radix).ok()?;
                self.pos = end;
                return Some(value as f64);
            }
        }
        let start = self.pos;
        while matches!(self.peek(), Some(b'0'..=b'9')) {
            self.pos += 1;
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            let exponent = self.pos;
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            let digits = self.pos;
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
            if self.pos == digits {
                self.pos = exponent;
            }
        }
        self.text[start..self.pos].parse::<f64>().ok()
    }

    /// A name: a constant, a function call, or an unknown variable (NaN). A
    /// space before `(` keeps mathjs's "not a call" reading, so `sqrt 16` is
    /// `sqrt * 16` (NaN), not a function call.
    fn name(&mut self) -> Option<f64> {
        let start = self.pos;
        while matches!(self.peek(), Some(byte) if byte.is_ascii_alphanumeric() || byte == b'_') {
            self.pos += 1;
        }
        let name = &self.text[start..self.pos];
        if self.peek() != Some(b'(') {
            return Some(match name {
                "pi" | "PI" => std::f64::consts::PI,
                "e" | "E" => std::f64::consts::E,
                _ => f64::NAN,
            });
        }
        self.pos += 1;
        let mut args = vec![self.expression()?];
        self.skip_space();
        while self.peek() == Some(b',') {
            self.pos += 1;
            args.push(self.expression()?);
            self.skip_space();
        }
        if self.bump() != Some(b')') {
            return None;
        }
        Some(call(name, &args))
    }
}

/// mathjs `mod`: the remainder takes the divisor's sign
/// (`mod(-5, 3)` is `1`, `mod(5, -3)` is `-1`), unlike JS `%`.
fn mathjs_mod(value: f64, divisor: f64) -> f64 {
    value - divisor * (value / divisor).floor()
}

/// mathjs factorial: a non-negative integer, via gamma for the general value.
fn factorial(value: f64) -> Option<f64> {
    if !value.is_finite() || value < 0.0 || value.fract() != 0.0 || value > 170.0 {
        return None;
    }
    let mut result = 1.0;
    let count = value as u32;
    for number in 1..=count {
        result *= f64::from(number);
    }
    Some(result)
}

fn call(name: &str, args: &[f64]) -> f64 {
    let first = args.first().copied().unwrap_or(f64::NAN);
    match name {
        "sqrt" => first.sqrt(),
        "cbrt" => first.cbrt(),
        "abs" => first.abs(),
        "sign" => first.signum(),
        "sin" => first.sin(),
        "cos" => first.cos(),
        "tan" => first.tan(),
        "asin" => first.asin(),
        "acos" => first.acos(),
        "atan" => first.atan(),
        "exp" => first.exp(),
        // mathjs's `log` is the natural log; the base overload is `log(x, b)`.
        "log" if args.len() == 2 => first.log(args[1]),
        "log" => first.ln(),
        "log10" => first.log10(),
        "log2" => first.log2(),
        "round" => first.round(),
        "floor" => first.floor(),
        "ceil" => first.ceil(),
        "min" => args.iter().copied().fold(f64::INFINITY, f64::min),
        "max" => args.iter().copied().fold(f64::NEG_INFINITY, f64::max),
        "pow" if args.len() == 2 => first.powf(args[1]),
        "mod" if args.len() == 2 => mathjs_mod(first, args[1]),
        "atan2" if args.len() == 2 => first.atan2(args[1]),
        _ => f64::NAN,
    }
}

#[cfg(test)]
mod tests {
    use super::eval_expr;
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct Fixture {
        cases: Vec<Case>,
    }

    #[derive(Deserialize)]
    struct Case {
        expr: String,
        value: Option<f64>,
    }

    #[test]
    fn the_shared_fixture_matches_mathjs() {
        // `tests/fixtures/eval_expr.json` is generated from mathjs
        // (`kernel/evalExpr.ts`) and read by that module's parity test too, so the
        // loader and the editor judge a count/thickness expression alike.
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/eval_expr.json");
        let text = std::fs::read_to_string(path).expect("the eval fixture");
        let fixture: Fixture = serde_json::from_str(&text).expect("the eval fixture parses");
        assert!(fixture.cases.len() >= 30);
        for case in fixture.cases {
            let actual = eval_expr(&case.expr);
            match case.value {
                Some(expected) => assert!(
                    (actual - expected).abs() <= 1e-9 * expected.abs().max(1.0),
                    "{} = {actual}, mathjs {expected}",
                    case.expr
                ),
                None => assert!(actual.is_nan(), "{} = {actual}, mathjs NaN", case.expr),
            }
        }
    }

    #[test]
    fn plain_arithmetic_matches_the_editor() {
        assert_eq!(eval_expr("2+2"), 4.0);
        assert_eq!(eval_expr("10 / 4"), 2.5);
        assert_eq!(eval_expr("2^3"), 8.0);
        assert_eq!(eval_expr("(1 + 2) * 3"), 9.0);
        assert_eq!(eval_expr("154"), 154.0);
        assert_eq!(eval_expr("1.5e2"), 150.0);
        assert_eq!(eval_expr(".5"), 0.5);
        assert_eq!(eval_expr("5."), 5.0);
    }

    #[test]
    fn an_unknown_name_or_bad_syntax_is_not_a_number() {
        assert!(eval_expr("width * 2").is_nan());
        assert!(eval_expr("1/0").is_nan());
        assert!(eval_expr("2 +").is_nan());
        assert!(eval_expr("").is_nan());
        assert!(eval_expr("sqrt 16").is_nan());
        assert_eq!(eval_expr("sqrt(16)"), 4.0);
    }

    #[test]
    fn implicit_multiplication_follows_mathjs_rule_two() {
        assert_eq!(eval_expr("2 pi"), 2.0 * std::f64::consts::PI);
        assert_eq!(eval_expr("2(3)"), 6.0);
        assert_eq!(eval_expr("2(3+4)"), 14.0);
        assert_eq!(eval_expr("(2+3)2"), 10.0);
        assert_eq!(eval_expr("10/2(3)"), 15.0);
        assert_eq!(eval_expr("10/2*3"), 15.0);
        assert_eq!(eval_expr("2(3)^2"), 18.0);
        assert_eq!(eval_expr("-10/2(3)"), -15.0);
        // Two adjacent number literals are not an implicit product in mathjs.
        assert!(eval_expr("2 3").is_nan());
    }

    #[test]
    fn percent_is_mathjs_mod_and_log_is_natural() {
        assert_eq!(eval_expr("-5%3"), 1.0);
        assert_eq!(eval_expr("5%-3"), -1.0);
        assert_eq!(eval_expr("mod(-5,3)"), 1.0);
        assert!((eval_expr("log(8)") - 8.0_f64.ln()).abs() < 1e-12);
        assert_eq!(eval_expr("log(8,2)"), 3.0);
        assert_eq!(eval_expr("log10(100)"), 2.0);
        assert_eq!(eval_expr("log2(8)"), 3.0);
    }

    #[test]
    fn literals_and_factorials_match_mathjs() {
        assert_eq!(eval_expr("0x10"), 16.0);
        assert_eq!(eval_expr("0b101"), 5.0);
        assert_eq!(eval_expr("0o17"), 15.0);
        assert_eq!(eval_expr("5!"), 120.0);
        assert_eq!(eval_expr("3!!"), 720.0);
        assert_eq!(eval_expr("2^3!"), 64.0);
        assert!(eval_expr("(-1)!").is_nan());
        assert!(eval_expr("2.5!").is_nan());
    }
}
