//! The rank pass and per-body freedom: how many independent ways each body
//! can still move.
//!
//! The assembly-wide `dof` is the null-space dimension of the reduced
//! Jacobian. A body's own freedom is the rank of that null space restricted to
//! the body's six reduced columns: the number of independent null directions
//! that move it at all. A coupled motion counts for every body it carries, so
//! a link hinged to a link hinged to ground reads its own hinge plus the
//! carried one.

use nalgebra::DMatrix;

use super::singular_value_cutoff;

/// Wire value for a body whose freedom was not measured: a live drag tick, a
/// poisoned, conflicting, stalled or refused solve, a component too large to
/// decompose, or a body with no block in the seed buffer.
pub const FREE_DOF_UNKNOWN: u8 = 0xFF;

/// Rank cutoff on a body's block of the orthonormal null basis.
///
/// The block's singular values are cosines between the null space and the
/// body's coordinate subspace, so they live in [0, 1]; the basis comes from
/// the column-equilibrated Jacobian (see `body_freedom`), so they do not move
/// with the drawing unit and the cutoff is absolute. It must clear the SVD's
/// error in the null vectors (near machine epsilon times the equilibrated
/// condition number) and stay below a genuine coupling, which is an O(1) share
/// for every mate kind and a gear ratio's share for CopyRotation. 1e-6 sits
/// between the two.
const BLOCK_TOL: f64 = 1e-6;

/// The Jacobian's rank and the cutoff it was counted at.
///
/// The rank cutoff must scale with the drawing unit: an assembly laid out at
/// 1e-9 m has exactly the same DOF as the same assembly at 1 m, but its
/// geometry-proportional singular values shrink linearly with the unit and a
/// fixed absolute cutoff misreads them as rank loss (measured: three spherical
/// mates at 1e-9 reported 3 phantom DOF). See `singular_value_cutoff` for why
/// the factor is what it is.
pub(crate) fn jacobian_rank(jac: &DMatrix<f64>) -> (usize, f64) {
    let singular = jac.clone().svd(false, false).singular_values;
    let smax = singular.iter().copied().fold(0.0_f64, f64::max);
    let tol = singular_value_cutoff(smax);
    (singular.iter().filter(|&&s| s > tol).count(), tol)
}

/// One freedom byte per body of the input.
///
/// The rows split the free bodies into connected components (two bodies meet
/// when one row has a nonzero entry in both), and the Jacobian is block
/// diagonal over them, so each component is decomposed on its own: the cost
/// follows the largest mated cluster, not the whole assembly, and a body no
/// row touches reads 6 without any decomposition. Rows flagged in `drop_rows`
/// (the authored limit rows) are left out: a joint resting on its stop can
/// still move back off it.
///
/// Per component, the rank is counted on the raw rows at `tol`, the caller's
/// cutoff from the whole Jacobian, so the components agree with the
/// assembly-wide `dof` on which directions are free. The null space is read
/// off a column-equilibrated copy instead (every column scaled to unit norm).
/// Raw translation columns are dimensionless while rotation columns grow with
/// the lever, so in the raw null vectors a body's translation share shrinks
/// with the drawing: at a 1e-9 drawing a chain link's own hinge and the hinge
/// it hangs on differ by a 1e-8 translation and would read as one direction.
/// Equilibrated, both shares are O(1) at any unit. Column scaling maps the null
/// space one-to-one and keeps each body's block invertible, so its rank is
/// unchanged in exact arithmetic. The basis is the `n - rank` smallest
/// directions of that copy.
///
/// Accepted limitation: nothing checks that the equilibrated spectrum has a
/// gap where the raw count put it. A raw near-singular direction miscounted at
/// `tol` is already a wrong assembly `dof`; the per-body count inherits it.
///
/// `body_col` maps a body to its first reduced column (`None`: grounded or
/// missing from the seed buffer, told apart by `grounded`). A component whose
/// padded square would exceed `budget` cells reads `FREE_DOF_UNKNOWN`, the
/// same ceiling that refuses the solve itself.
pub(crate) fn body_freedom(
    jac: &DMatrix<f64>,
    body_col: &[Option<usize>],
    grounded: &[bool],
    drop_rows: &[bool],
    tol: f64,
    budget: usize,
) -> Vec<u8> {
    let (m, n) = jac.shape();
    let mut free: Vec<u8> = body_col
        .iter()
        .enumerate()
        .map(|(b, col)| match col {
            None => unplaced(grounded, b),
            Some(c) if c + 6 > n => FREE_DOF_UNKNOWN,
            Some(_) => 6,
        })
        .collect();
    let placed: Vec<usize> = (0..body_col.len())
        .filter(|&b| body_col[b].is_some_and(|c| c + 6 <= n))
        .collect();

    // Union the bodies each kept row touches, and remember which rows touch
    // anything at all (an inactive limit row or a dropped mate is all zero).
    let mut parent: Vec<usize> = (0..body_col.len()).collect();
    let mut row_bodies: Vec<Vec<usize>> = vec![Vec::new(); m];
    for (r, bodies) in row_bodies.iter_mut().enumerate() {
        if drop_rows.get(r).copied().unwrap_or(false) {
            continue;
        }
        for &b in &placed {
            let c = body_col[b].expect("placed bodies have columns");
            if (c..c + 6).any(|j| jac[(r, j)] != 0.0) {
                bodies.push(b);
            }
        }
        for pair in bodies.windows(2) {
            union(&mut parent, pair[0], pair[1]);
        }
    }

    let mut components: Vec<(usize, Vec<usize>)> = Vec::new();
    let mut touched = vec![false; body_col.len()];
    for bodies in &row_bodies {
        for &b in bodies {
            touched[b] = true;
        }
    }
    for &b in &placed {
        if !touched[b] {
            continue;
        }
        let root = find(&mut parent, b);
        match components.iter_mut().find(|(r, _)| *r == root) {
            Some((_, members)) => members.push(b),
            None => components.push((root, vec![b])),
        }
    }

    for (root, members) in components {
        let rows: Vec<usize> = (0..m)
            .filter(|&r| {
                row_bodies[r]
                    .first()
                    .is_some_and(|&b| find(&mut parent, b) == root)
            })
            .collect();
        let cols = members.len() * 6;
        if cols * cols > budget || rows.len() * cols > budget {
            for &b in &members {
                free[b] = FREE_DOF_UNKNOWN;
            }
            continue;
        }
        let mut sub = DMatrix::zeros(rows.len(), cols);
        for (i, &r) in rows.iter().enumerate() {
            for (k, &b) in members.iter().enumerate() {
                let c = body_col[b].expect("placed bodies have columns");
                for j in 0..6 {
                    sub[(i, k * 6 + j)] = jac[(r, c + j)];
                }
            }
        }
        let rank = sub
            .clone()
            .svd(false, false)
            .singular_values
            .iter()
            .filter(|&&s| s > tol)
            .count();
        let null = null_basis(sub, cols.saturating_sub(rank));
        for (k, &b) in members.iter().enumerate() {
            free[b] = block_rank(&null, k * 6);
        }
    }
    free
}

fn find(parent: &mut [usize], mut b: usize) -> usize {
    while parent[b] != b {
        parent[b] = parent[parent[b]];
        b = parent[b];
    }
    b
}

fn union(parent: &mut [usize], a: usize, b: usize) {
    let (ra, rb) = (find(parent, a), find(parent, b));
    if ra != rb {
        parent[ra] = rb;
    }
}

/// An orthonormal basis of the `k` directions the column-equilibrated matrix
/// maps closest to zero, one column per direction.
///
/// A wide matrix (fewer rows than columns) is padded with zero rows first:
/// nalgebra's thin SVD returns only `min(m, n)` right singular vectors, and
/// the `n - m` it leaves out are exactly null directions. Zero rows add only
/// zero singular values.
fn null_basis(mut jac: DMatrix<f64>, k: usize) -> DMatrix<f64> {
    let (m, n) = jac.shape();
    if k == 0 {
        return DMatrix::zeros(n, 0);
    }
    for mut col in jac.column_iter_mut() {
        let norm = col.norm();
        if norm > 0.0 {
            col /= norm;
        }
    }
    let square = if m < n {
        let mut padded = DMatrix::zeros(n, n);
        padded.view_mut((0, 0), (m, n)).copy_from(&jac);
        padded
    } else {
        jac
    };
    let svd = square.svd(false, true);
    let v_t = svd.v_t.expect("svd computed with V");
    // nalgebra leaves the singular values unsorted, so the smallest are
    // picked by index rather than taken as a trailing block.
    let mut order: Vec<usize> = (0..svd.singular_values.len()).collect();
    order.sort_by(|&a, &b| svd.singular_values[a].total_cmp(&svd.singular_values[b]));
    let mut basis = DMatrix::zeros(n, k);
    for (j, &row) in order.iter().take(k).enumerate() {
        basis.set_column(j, &v_t.row(row).transpose());
    }
    basis
}

/// Per-body freedom for a problem with no Jacobian to read: no mate rows, or no
/// free body. Every free body keeps all six of its directions.
pub(crate) fn body_freedom_unmated(body_col: &[Option<usize>], grounded: &[bool]) -> Vec<u8> {
    body_col
        .iter()
        .enumerate()
        .map(|(b, col)| match col {
            Some(_) => 6,
            None => unplaced(grounded, b),
        })
        .collect()
}

/// A body with no reduced columns: grounded reads 0, one missing from the seed
/// buffer was never measured.
fn unplaced(grounded: &[bool], b: usize) -> u8 {
    if grounded.get(b).copied().unwrap_or(false) {
        0
    } else {
        FREE_DOF_UNKNOWN
    }
}

/// The rank of the null basis's six rows for the body whose block starts at
/// column `col`.
fn block_rank(null: &DMatrix<f64>, col: usize) -> u8 {
    if null.ncols() == 0 {
        return 0;
    }
    let block = null.rows(col, 6).clone_owned();
    let rank = block
        .svd(false, false)
        .singular_values
        .iter()
        .filter(|&&s| s > BLOCK_TOL)
        .count();
    rank as u8
}
