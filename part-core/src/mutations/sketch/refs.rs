//! The references features store to a sketch's own geometry.
//!
//! The solve reads three spellings: the wire form `@<sketch>/<entity>[/<key>]`
//! and the two selection ids the pick chips store unchanged,
//! `entity:<sketch>:<entity>` and `vertex:<sketch>:<entity>:<key>`. The
//! TypeScript reader is `parseSketchLocationRef` in
//! `app/src/kernel/features/shared/partRef.ts`.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Spelling {
    Wire,
    Entity,
    Vertex,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct SketchRef<'a> {
    pub spelling: Spelling,
    pub sketch: &'a str,
    pub entity: &'a str,
    pub key: Option<&'a str>,
}

/// The sketch geometry a stored reference names, or None for every other form.
pub(crate) fn parse_sketch_ref(text: &str) -> Option<SketchRef<'_>> {
    let (spelling, rest, separator) = if let Some(rest) = text.strip_prefix('@') {
        (Spelling::Wire, rest, '/')
    } else if let Some(rest) = text.strip_prefix("entity:") {
        (Spelling::Entity, rest, ':')
    } else {
        (Spelling::Vertex, text.strip_prefix("vertex:")?, ':')
    };
    let mut parts = rest.split(separator);
    let (sketch, entity, key) = (parts.next()?, parts.next()?, parts.next());
    let extra = parts.next().is_some() || (spelling == Spelling::Entity && key.is_some());
    if extra || sketch.is_empty() || entity.is_empty() || key == Some("") {
        return None;
    }
    Some(SketchRef {
        spelling,
        sketch,
        entity,
        key,
    })
}

impl SketchRef<'_> {
    /// The same spelling for another element of the sketch.
    pub(crate) fn renamed(&self, entity: &str, key: Option<&str>) -> String {
        let (prefix, separator) = match self.spelling {
            Spelling::Wire => ("@", '/'),
            Spelling::Entity => ("entity:", ':'),
            Spelling::Vertex => ("vertex:", ':'),
        };
        let mut text = format!("{prefix}{}{separator}{entity}", self.sketch);
        if let Some(key) = key {
            text.push(separator);
            text.push_str(key);
        }
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_spelling_reads_and_writes_back() {
        for text in [
            "@sk/a",
            "@sk/a/start",
            "entity:sk:f.a",
            "vertex:sk:a:fit2",
            "vertex:sk:a",
        ] {
            let read = parse_sketch_ref(text).expect(text);
            assert_eq!(read.sketch, "sk");
            assert_eq!(read.renamed(read.entity, read.key), text);
        }
        for text in [
            "@sk",
            "$a",
            "?4;@sk/a",
            "entity:sk",
            "entity:sk:a:start",
            "@sk/a/b/c",
            "@sk//a",
        ] {
            assert_eq!(parse_sketch_ref(text), None, "{text}");
        }
    }
}
