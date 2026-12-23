use crate::case_report::report;
use app::transpose;

pub fn cases() {
    report("two rows of three", || transpose(&vec![vec![1, 2, 3], vec![4, 5, 6]]));
    report("one row of three", || transpose(&vec![vec![1, 2, 3]]));
    report("three rows of one", || transpose(&vec![vec![1], vec![2], vec![3]]));
    report("no rows", || transpose(&[]));
    report("three rows of three", || transpose(&vec![vec![1, 2, 3], vec![4, 5, 6], vec![7, 8, 9]]));
    report("one row of one", || transpose(&vec![vec![5]]));
    report("two rows of four", || transpose(&vec![vec![1, 2, 3, 4], vec![5, 6, 7, 8]]));
    report("two empty rows", || transpose(&vec![vec![], vec![]]));
    report("extreme values in two rows", || transpose(&vec![vec![-1, i32::MAX], vec![i32::MIN, 0]]));
    report("the same matrix transposed twice", || transpose(&transpose(&vec![vec![1, 2, 3], vec![4, 5, 6]])));
    report("two rows of three, after a call on them", || { let m = vec![vec![1, 2, 3], vec![4, 5, 6]]; let _ = transpose(&m); m });
    report("three rows of two", || transpose(&vec![vec![7, 8], vec![9, 10], vec![11, 12]]));
    report("one zero", || transpose(&vec![vec![0]]));
}
