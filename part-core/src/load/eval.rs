//! The load gate's expression evaluator: just enough of `kernel/evalExpr.ts` to
//! judge a pattern count or a positive thickness.
//!
//! mathjs is a full expression engine (units, matrices, complexes, functions).
//! The loader only ever asks two questions of a string value: is it a positive
//! integer count, and is it a positive thickness? Unknown constructs answer
//! `NaN`, which the callers read as "not resolvable yet, the solve checks it" --
//! the same answer mathjs gives for a string naming a document variable. Plain
//! arithmetic agrees with mathjs on the corpus the fixture pins.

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

    /// `*`, `/` and `%`.
    fn term(&mut self) -> Option<f64> {
        let mut value = self.unary()?;
        loop {
            self.skip_space();
            match self.peek() {
                Some(b'*') => {
                    self.pos += 1;
                    value *= self.unary()?;
                }
                Some(b'/') => {
                    self.pos += 1;
                    value /= self.unary()?;
                }
                Some(b'%') => {
                    self.pos += 1;
                    let right = self.unary()?;
                    value %= right;
                }
                _ => return Some(value),
            }
        }
    }

    /// A leading sign, then a power.
    fn unary(&mut self) -> Option<f64> {
        self.skip_space();
        match self.peek() {
            Some(b'+') => {
                self.pos += 1;
                self.unary()
            }
            Some(b'-') => {
                self.pos += 1;
                self.unary().map(|value| -value)
            }
            _ => self.power(),
        }
    }

    /// `^` binds to the right, as mathjs's power operator does.
    fn power(&mut self) -> Option<f64> {
        let base = self.primary()?;
        self.skip_space();
        if self.peek() == Some(b'^') {
            self.pos += 1;
            // A negative exponent is legal here (`2^-1`), so parse the sign
            // before the recursive power.
            let exponent = self.unary()?;
            return Some(base.powf(exponent));
        }
        Some(base)
    }

    fn primary(&mut self) -> Option<f64> {
        self.skip_space();
        let mut value = match self.peek()? {
            b'(' => {
                self.pos += 1;
                let inner = self.expression()?;
                self.skip_space();
                if self.bump() != Some(b')') {
                    return None;
                }
                inner
            }
            byte if byte.is_ascii_digit() || byte == b'.' => self.number()?,
            byte if byte.is_ascii_alphabetic() || byte == b'_' => self.name()?,
            _ => return None,
        };
        // mathjs reads `2 pi` and `2(3)` as a product; the loader accepts the
        // same spelling rather than answering NaN for a real count expression.
        loop {
            self.skip_space();
            match self.peek() {
                Some(b'(') => {
                    let next = self.primary()?;
                    value *= next;
                }
                Some(byte) if byte.is_ascii_alphabetic() => {
                    let next = self.name()?;
                    value *= next;
                }
                _ => return Some(value),
            }
        }
    }

    fn number(&mut self) -> Option<f64> {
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

    /// A name: a constant, a function call, or an unknown variable (NaN).
    fn name(&mut self) -> Option<f64> {
        let start = self.pos;
        while matches!(self.peek(), Some(byte) if byte.is_ascii_alphanumeric() || byte == b'_') {
            self.pos += 1;
        }
        let name = &self.text[start..self.pos];
        self.skip_space();
        if self.peek() != Some(b'(') {
            return match name {
                "pi" | "PI" => Some(std::f64::consts::PI),
                "e" | "E" => Some(std::f64::consts::E),
                _ => Some(f64::NAN),
            };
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

fn call(name: &str, args: &[f64]) -> f64 {
    let first = args.first().copied().unwrap_or(f64::NAN);
    match name {
        "sqrt" => first.sqrt(),
        "abs" => first.abs(),
        "sin" => first.sin(),
        "cos" => first.cos(),
        "tan" => first.tan(),
        "asin" => first.asin(),
        "acos" => first.acos(),
        "atan" => first.atan(),
        "exp" => first.exp(),
        "log" if args.len() == 2 => first.log(args[1]),
        "log" | "log10" => first.log10(),
        "round" => first.round(),
        "floor" => first.floor(),
        "ceil" => first.ceil(),
        "min" => args.iter().copied().fold(f64::INFINITY, f64::min),
        "max" => args.iter().copied().fold(f64::NEG_INFINITY, f64::max),
        "pow" if args.len() == 2 => first.powf(args[1]),
        "atan2" if args.len() == 2 => first.atan2(args[1]),
        _ => f64::NAN,
    }
}

#[cfg(test)]
mod tests {
    use super::eval_expr;

    #[test]
    fn plain_arithmetic_matches_the_editor() {
        assert_eq!(eval_expr("2+2"), 4.0);
        assert_eq!(eval_expr("10 / 4"), 2.5);
        assert_eq!(eval_expr("2^3"), 8.0);
        assert_eq!(eval_expr("(1 + 2) * 3"), 9.0);
        assert_eq!(eval_expr("154"), 154.0);
        assert_eq!(eval_expr("1.5e2"), 150.0);
    }

    #[test]
    fn an_unknown_name_or_bad_syntax_is_not_a_number() {
        assert!(eval_expr("width * 2").is_nan());
        assert!(eval_expr("1/0").is_nan());
        assert!(eval_expr("2 +").is_nan());
        assert!(eval_expr("").is_nan());
        assert!(eval_expr("sqrt(16)").is_finite());
    }

    #[test]
    fn implicit_multiplication_reads_like_mathjs() {
        assert_eq!(eval_expr("2 pi"), 2.0 * std::f64::consts::PI);
        assert_eq!(eval_expr("2(3)"), 6.0);
    }
}
