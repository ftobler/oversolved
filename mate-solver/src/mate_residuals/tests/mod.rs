//! Mate residual and Jacobian tests, split by concern: `solve_kinds` and
//! `solve_constraints` drive whole solves per mate kind and edge case,
//! `jacobian_fd` cross-checks the analytic Jacobian against finite
//! differences, `dynamics` covers dropped mates, damping and authored roll,
//! `limits` covers the one-sided joint ranges, `manifold` covers the
//! unit-quaternion and grounded-body guarantees at the output, and `roll_scale`
//! covers wraparound, rank scale and the unsupported-pair backstop, and
//! `start_pose` covers the live solve that begins away from its seeds, and
//! `misaligned_seed` covers convergence from any orientation, and
//! `long_lever_loop` covers it on chains and loops of large parts.

mod common;
mod dynamics;
mod freedom;
mod jacobian_fd;
mod limits;
mod long_lever_loop;
mod manifold;
mod misaligned_seed;
mod parallel_precision;
mod roll_scale;
mod seed_moved;
mod seeding;
mod solve_constraints;
mod solve_kinds;
mod start_pose;
