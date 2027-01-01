//! The `DVP1` projection wire: types, the decoder and its refusals.
//!
//! Projections are produced in the TS kernel inside the OCC Worker and cross
//! into Rust as bytes only (architecture R1). This module decodes them into
//! plain tables; it links no OCC and knows no handle. A segment's identity is
//! the opaque query string its source row carries, never the row index.

mod bytes;
mod decode;
mod types;

#[cfg(test)]
mod tests;

pub use decode::{decode, DecodeError};
pub use types::{
    Body, Curve2d, DepthExtent, EdgeGeom, EdgeRow, FaceRow, Frame, KnurlPattern, Projection,
    Region, RegionCurve, RegionLoop, Segment, SurfaceFacts, ThreadMark, ThreadRow, Vec3, VertexRow,
    DVP_MAGIC, DVP_VERSION,
};
