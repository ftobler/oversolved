//! Little-endian cursor for the `DVP1` decoder.
//!
//! The discipline is `solver-core`'s `bytes.rs`: a read off the end is one
//! typed `Eof`, never a panic, and `capacity_for` keeps an untrusted header
//! count from asking the allocator for more than the buffer could carry (a
//! corrupt count then fails as `Eof` instead of aborting the process).

/// A read that ran past the end of the buffer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Eof {
    /// Byte offset the read started at.
    pub at: usize,
    /// Bytes the read needed.
    pub need: usize,
}

/// Cursor over a byte slice with little-endian primitive reads.
pub struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    pub fn new(buf: &'a [u8]) -> Self {
        Reader { buf, pos: 0 }
    }

    pub fn take(&mut self, n: usize) -> Result<&'a [u8], Eof> {
        let end = self.pos.checked_add(n).ok_or(Eof {
            at: self.pos,
            need: n,
        })?;
        if end > self.buf.len() {
            return Err(Eof {
                at: self.pos,
                need: n,
            });
        }
        let s = &self.buf[self.pos..end];
        self.pos = end;
        Ok(s)
    }

    pub fn remaining(&self) -> usize {
        self.buf.len().saturating_sub(self.pos)
    }

    /// Byte offset of the next read, for a named refusal.
    pub fn pos(&self) -> usize {
        self.pos
    }

    /// How many records of `record_bytes` the rest of the buffer could hold.
    pub fn capacity_for(&self, n: usize, record_bytes: usize) -> usize {
        n.min(self.remaining() / record_bytes.max(1))
    }

    pub fn u8(&mut self) -> Result<u8, Eof> {
        Ok(self.take(1)?[0])
    }

    pub fn u32(&mut self) -> Result<u32, Eof> {
        let b = self.take(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    pub fn f64(&mut self) -> Result<f64, Eof> {
        let b = self.take(8)?;
        Ok(f64::from_le_bytes([
            b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
        ]))
    }
}
