#[path = "../src/lib.rs"]
mod app;

#[test]
fn square_matrix() {
    assert_eq!(app::transpose(&[vec![1, 2], vec![3, 4]]), vec![vec![1, 3], vec![2, 4]]);
}
