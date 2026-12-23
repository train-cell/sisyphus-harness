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

#[test]
fn three_by_three_matrix() {
    let m = vec![vec![1, 2, 3], vec![4, 5, 6], vec![7, 8, 9]];
    assert_eq!(app::transpose(&m), vec![vec![1, 4, 7], vec![2, 5, 8], vec![3, 6, 9]]);
}

#[test]
fn one_by_one_matrix() {
    assert_eq!(app::transpose(&[vec![5]]), vec![vec![5]]);
}

#[test]
fn two_by_four_matrix() {
    assert_eq!(
        app::transpose(&[vec![1, 2, 3, 4], vec![5, 6, 7, 8]]),
        vec![vec![1, 5], vec![2, 6], vec![3, 7], vec![4, 8]]
    );
}

#[test]
fn rows_without_columns_give_no_rows() {
    assert_eq!(app::transpose(&[vec![], vec![]]), Vec::<Vec<i32>>::new());
}

#[test]
fn negative_and_extreme_values_are_copied_as_they_are() {
    assert_eq!(
        app::transpose(&[vec![-1, i32::MAX], vec![i32::MIN, 0]]),
        vec![vec![-1, i32::MIN], vec![i32::MAX, 0]]
    );
}

#[test]
fn transposing_twice_gives_the_input_back() {
    let m = vec![vec![1, 2, 3], vec![4, 5, 6]];
    assert_eq!(app::transpose(&app::transpose(&m)), m);
}

#[test]
fn the_input_is_not_changed() {
    let m = vec![vec![1, 2, 3], vec![4, 5, 6]];
    let _ = app::transpose(&m);
    assert_eq!(m, vec![vec![1, 2, 3], vec![4, 5, 6]]);
}

#[test]
fn a_table_of_matrices_gives_exact_answers() {
    let cases: Vec<(Vec<Vec<i32>>, Vec<Vec<i32>>)> = vec![
        (vec![vec![1, 2, 3]], vec![vec![1], vec![2], vec![3]]),
        (vec![vec![7, 8], vec![9, 10], vec![11, 12]], vec![vec![7, 9, 11], vec![8, 10, 12]]),
        (vec![vec![0]], vec![vec![0]]),
    ];
    for (input, want) in cases {
        assert_eq!(app::transpose(&input), want);
    }
}
