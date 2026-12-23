//! Small matrix helpers on rows of i32.

/// Transposes a matrix given as rows. Every row must have the same length.
pub fn transpose(rows: &[Vec<i32>]) -> Vec<Vec<i32>> {
    (0..rows.len())
        .map(|col| rows.iter().map(|row| row[col]).collect())
        .collect()
}
