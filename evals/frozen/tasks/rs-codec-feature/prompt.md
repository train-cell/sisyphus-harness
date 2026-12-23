Add rle_decode(encoded) to src/lib.rs, the inverse of rle_encode: '3a1b' decodes to 'aaab'. It returns None when the input is malformed, such as a count with no character after it. Add no crates.
