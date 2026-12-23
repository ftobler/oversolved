//! A PDF read back with a deliberately small reader: xref offsets point at
//! object lines, every referenced object exists, the content stream
//! re-tokenises and the stroke count matches the model.

use export_2d::pdf::{write_pdf, Page, PT_PER_MM};
use export_2d::style::{Fill, StyleDef, StyleTable};
use export_2d::{Primitive, Style};

fn styles() -> StyleTable {
    StyleTable::new([
        StyleDef::new(1, 0.5, "VISIBLE"),
        StyleDef::new(2, 0.25, "HIDDEN").with_dash([3.0, 0.75]),
        StyleDef::new(6, 0.25, "DIM").with_fill(Fill::Ink),
        StyleDef::new(9, 0.0, "TITLE").with_fill(Fill::None),
    ])
}

fn line(a: [f64; 2], b: [f64; 2], id: u32, layer: &str) -> Primitive {
    Primitive::Line {
        a,
        b,
        style: Style::new(id, layer),
    }
}

fn a3_page(label: &str, text: &str) -> Page {
    Page {
        label: label.to_string(),
        size_mm: [420.0, 297.0],
        primitives: vec![
            line([10.0, 10.0], [100.0, 40.0], 1, "VISIBLE"),
            Primitive::Arc {
                centre: [50.0, 50.0],
                radius: 10.0,
                start_angle: 0.0,
                end_angle: std::f64::consts::PI,
                ccw: true,
                style: Style::new(1, "VISIBLE"),
            },
            Primitive::Circle {
                centre: [80.0, 50.0],
                radius: 5.0,
                style: Style::new(1, "VISIBLE"),
            },
            Primitive::EllipseArc {
                centre: [120.0, 50.0],
                a: 20.0,
                b: 8.0,
                rotation: 0.3,
                start_angle: 0.0,
                end_angle: std::f64::consts::TAU,
                style: Style::new(1, "VISIBLE"),
            },
            Primitive::LwPolyline {
                points: vec![[150.0, 10.0], [180.0, 10.0], [180.0, 20.0]],
                closed: false,
                style: Style::new(1, "VISIBLE"),
            },
            Primitive::LwPolyline {
                points: vec![[200.0, 10.0], [210.0, 30.0], [190.0, 30.0]],
                closed: true,
                style: Style::new(6, "DIM"),
            },
            Primitive::Text {
                at: [10.0, 80.0],
                height: 3.5,
                text: text.to_string(),
                angle: 0.0,
                style: Style::new(5, "TEXT"),
            },
            // The title block's invisible hit area: present in the model, never
            // painted and never counted as a stroke.
            Primitive::LwPolyline {
                points: vec![[0.0, 0.0], [420.0, 0.0], [420.0, 297.0]],
                closed: true,
                style: Style::new(9, "TITLE"),
            },
        ],
    }
}

struct Reader {
    text: String,
    objects: Vec<String>,
}

impl Reader {
    fn open(bytes: &[u8]) -> Reader {
        let text = String::from_utf8(bytes.to_vec()).expect("the PDF is ASCII");
        assert!(text.starts_with("%PDF-1.4\n"));
        let marker = text.rfind("startxref\n").expect("a startxref");
        let start = marker + "startxref\n".len();
        let end = text[start..].find('\n').expect("the startxref offset");
        let offset: usize = text[start..start + end].parse().expect("a byte offset");
        let xref = &text[offset..];
        assert!(
            xref.starts_with("xref\n"),
            "startxref does not point at xref"
        );
        let mut lines = xref["xref\n".len()..].split('\n');
        let header = lines.next().expect("the xref header");
        let count: usize = header
            .split_whitespace()
            .nth(1)
            .expect("the xref count")
            .parse()
            .expect("a numeric xref count");
        let entries: Vec<&str> = lines.take(count).collect();
        assert_eq!(entries.len(), count);
        assert!(entries[0].ends_with(" f "), "object 0 is the free entry");
        let mut objects = Vec::new();
        for (index, entry) in entries.iter().enumerate().skip(1) {
            let object_offset: usize = entry[..10].parse().expect("an object offset");
            let tail = &text[object_offset..];
            let wanted = format!("{index} 0 obj");
            assert!(
                tail.starts_with(&wanted),
                "xref entry {index} points at {:?}",
                &tail[..wanted.len().min(tail.len())]
            );
            let end = tail.find("endobj\n").expect("an endobj");
            objects.push(tail[wanted.len()..end].to_string());
        }
        Reader { text, objects }
    }

    fn object(&self, number: usize) -> &str {
        &self.objects[number - 1]
    }

    fn pages(&self) -> Vec<usize> {
        self.objects
            .iter()
            .enumerate()
            .filter(|(_, object)| object.contains("/Type /Page "))
            .map(|(index, _)| index + 1)
            .collect()
    }

    fn content(&self, page: usize) -> String {
        let body = self.object(page);
        let target = body
            .split("/Contents ")
            .nth(1)
            .expect("a page content reference")
            .split(' ')
            .next()
            .expect("a content object number");
        let number: usize = target.parse().expect("a numeric content reference");
        let stream = self.object(number);
        let start = stream.find("stream\n").expect("a stream") + "stream\n".len();
        let end = stream.find("endstream").expect("an endstream");
        stream[start..end].to_string()
    }
}

#[test]
fn the_a3_page_parses_and_its_strokes_match_the_model() {
    let export = write_pdf(&[a3_page("s1", "A3 golden")], &styles(), "A&B Bracket");
    assert!(export.notes.is_empty());
    let reader = Reader::open(&export.bytes);

    // Every object reference exists, in every object and in the trailer.
    for (index, object) in reader.objects.iter().enumerate() {
        let tokens: Vec<&str> = object.split_whitespace().collect();
        for window in tokens.windows(3) {
            if window[1] != "0" || window[2] != "R" {
                continue;
            }
            let target: usize = window[0].parse().unwrap_or_else(|_| {
                panic!(
                    "object {} has a non-numeric reference {:?}",
                    index + 1,
                    window[0]
                )
            });
            assert!(
                (1..=reader.objects.len()).contains(&target),
                "object {} references missing object {target}",
                index + 1
            );
        }
    }
    let pages = reader.pages();
    assert_eq!(pages.len(), 1);
    let media = reader.object(pages[0]);
    let width = 420.0 * PT_PER_MM;
    let height = 297.0 * PT_PER_MM;
    let media_box = media
        .split("/MediaBox [0 0 ")
        .nth(1)
        .expect("a MediaBox")
        .split(']')
        .next()
        .expect("a closed MediaBox");
    let values: Vec<f64> = media_box
        .split_whitespace()
        .map(|value| value.parse().expect("a MediaBox number"))
        .collect();
    assert_eq!(values.len(), 2);
    assert!((values[0] - width).abs() < 0.01, "MediaBox width");
    assert!((values[1] - height).abs() < 0.01, "MediaBox height");

    let content = reader.content(pages[0]);
    let ops = tokenise(&content);
    assert_eq!(ops.iter().filter(|op| **op == "S").count(), 5);
    assert_eq!(ops.iter().filter(|op| **op == "f").count(), 1);
    assert_eq!(ops.iter().filter(|op| **op == "BT").count(), 1);
    assert_eq!(ops.iter().filter(|op| **op == "ET").count(), 1);
    assert!(content.contains("(A3 golden) Tj"));
}

#[test]
fn a_filled_circle_is_filled_not_stroked() {
    let page = Page {
        label: "s1".to_string(),
        size_mm: [420.0, 297.0],
        primitives: vec![Primitive::Circle {
            centre: [20.0, 30.0],
            radius: 0.5,
            style: Style::new(6, "DIM"),
        }],
    };
    let export = write_pdf(&[page], &styles(), "");
    let reader = Reader::open(&export.bytes);
    let pages = reader.pages();
    let content = reader.content(pages[0]);
    let ops = tokenise(&content);
    assert_eq!(ops.iter().filter(|op| **op == "f").count(), 1);
    assert_eq!(ops.iter().filter(|op| **op == "S").count(), 0);
    assert!(content.contains("0 0 0 rg"), "{content}");
    assert!(content.contains(" c\n"), "{content}");
}

#[test]
fn an_ink_filled_style_fills_a_closed_polyline_and_strokes_an_open_one() {
    for (closed, filled, stroked) in [(true, 1, 0), (false, 0, 1)] {
        let page = Page {
            label: "s1".to_string(),
            size_mm: [420.0, 297.0],
            primitives: vec![Primitive::LwPolyline {
                points: vec![[0.0, 0.0], [3.0, 0.0], [1.5, 1.0]],
                closed,
                style: Style::new(6, "DIM"),
            }],
        };
        let export = write_pdf(&[page], &styles(), "");
        let reader = Reader::open(&export.bytes);
        let content = reader.content(reader.pages()[0]);
        let ops = tokenise(&content);
        assert_eq!(ops.iter().filter(|op| **op == "f").count(), filled);
        assert_eq!(ops.iter().filter(|op| **op == "S").count(), stroked);
    }
}

#[test]
fn the_title_and_producer_reach_the_info_dictionary() {
    let export = write_pdf(&[a3_page("s1", "hello")], &styles(), "A(B) C");
    let reader = Reader::open(&export.bytes);
    let info = reader.object(4);
    assert!(info.contains("/Title (A\\(B\\) C)"), "{info}");
    assert!(info.contains("/Producer (Oversolved)"), "{info}");
}

#[test]
fn every_sheet_is_its_own_page_in_sheet_order() {
    let export = write_pdf(
        &[
            a3_page("s1", "FIRST"),
            Page {
                label: "s2".to_string(),
                size_mm: [297.0, 210.0],
                primitives: vec![Primitive::Text {
                    at: [10.0, 10.0],
                    height: 3.5,
                    text: "SECOND".to_string(),
                    angle: 0.0,
                    style: Style::new(5, "TEXT"),
                }],
            },
        ],
        &styles(),
        "multi",
    );
    let reader = Reader::open(&export.bytes);
    let pages = reader.pages();
    assert_eq!(pages.len(), 2);
    assert!(reader.object(pages[0]).contains("/MediaBox [0 0 "));
    assert!(reader.content(pages[0]).contains("(FIRST) Tj"));
    assert!(reader.content(pages[1]).contains("(SECOND) Tj"));
    let kids = reader
        .object(2)
        .split("/Kids [")
        .nth(1)
        .expect("the page tree kids")
        .split(']')
        .next()
        .expect("a closed kid list");
    let order: Vec<usize> = kids
        .split_whitespace()
        .filter(|token| *token != "0" && *token != "R")
        .map(|token| token.parse().expect("a kid object number"))
        .collect();
    assert_eq!(order, pages);
    let _ = &reader.text;
}

/// Split a content stream into operators, checking each operator's operand
/// count. A string operand is recognised by its closing `) Tj`.
fn tokenise(content: &str) -> Vec<&'static str> {
    let mut ops = Vec::new();
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if line.ends_with(") Tj") {
            assert!(line.starts_with('('), "a Tj needs a literal string");
            ops.push("Tj");
            continue;
        }
        let mut tokens: Vec<&str> = line.split_whitespace().collect();
        let op = tokens.pop().expect("an operator");
        let op: &'static str = match op {
            "m" | "l" => "m",
            "c" => "c",
            "S" => "S",
            "f" => "f",
            "h" => "h",
            "w" => "w",
            "J" => "J",
            "j" => "j",
            "d" => "d",
            "Tm" => "Tm",
            "Tf" => "Tf",
            "BT" => "BT",
            "ET" => "ET",
            "q" => "q",
            "Q" => "Q",
            "g" => "g",
            "rg" => "rg",
            "RG" => "RG",
            other => panic!("unknown PDF operator {other:?}"),
        };
        match op {
            "m" | "l" => assert_eq!(tokens.len(), 2, "path point operands"),
            "c" => assert_eq!(tokens.len(), 6, "curve operands"),
            "w" | "J" | "j" | "g" => assert_eq!(tokens.len(), 1),
            "rg" | "RG" => assert_eq!(tokens.len(), 3),
            "Tm" => assert_eq!(tokens.len(), 6),
            "Tf" => {
                assert_eq!(tokens.len(), 2);
                assert!(tokens[0].starts_with('/'));
            }
            "d" => {
                // `[a b] 0 d`: the array, then the dash phase.
                assert!(line.starts_with('[') && line.ends_with(" d"));
                assert!(line.contains(']'));
            }
            _ => assert!(tokens.is_empty(), "{op} carries operands"),
        }
        ops.push(op);
    }
    ops
}
