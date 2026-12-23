#[path = "../src/lib.rs"]
mod app;

#[test]
fn wide_matrix() {
    assert_eq!(app::transpose(&[vec![1, 2, 3], vec![4, 5, 6]]), vec![vec![1, 4], vec![2, 5], vec![3, 6]]);
}

#[test]
fn tall_matrix() {
    assert_eq!(app::transpose(&[vec![1], vec![2], vec![3]]), vec![vec![1, 2, 3]]);
}

#[test]
fn empty_matrix() {
    assert_eq!(app::transpose(&[]), Vec::<Vec<i32>>::new());
}
