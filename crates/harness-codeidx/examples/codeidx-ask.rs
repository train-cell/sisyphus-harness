//! Asks the index of a folder: `codeidx-ask FOLDER impact NAME_OR_FILE [HOPS]` or `codeidx-ask FOLDER search TEXT`.
#![allow(clippy::unwrap_used)]

use harness_codeidx::{Asked, Graph, Index, files_of};
use std::path::Path;

fn main() {
    let words: Vec<String> = std::env::args().skip(1).collect();
    let root = Path::new(&words[0]).canonicalize().unwrap();
    let mut index = Index::new();
    index.update(&root, &files_of(&root).unwrap());
    let graph = Graph::of(&index);
    if words[1] == "search" {
        println!("{:#?}", graph.search(&words[2], 20));
        return;
    }
    let is_file = root.join(&words[2]).is_file();
    let asked = if is_file {
        Asked::File(words[2].clone())
    } else {
        Asked::Symbol(words[2].clone())
    };
    let hops = words.get(3).map_or(1, |hops| hops.parse().unwrap());
    let impact = graph.impact(&[asked], hops).expect("nothing has this name");
    for (what, hits) in [("callers", &impact.callers), ("tests", &impact.tests)] {
        println!("{what}: {}", hits.len());
        for hit in hits {
            let sign = if hit.is_sure { ' ' } else { '?' };
            println!(
                "  {}{sign} {}:{} {}",
                hit.hop, hit.path, hit.line, hit.symbol
            );
        }
    }
    println!(
        "more test files: {:?}\ncomplete: {} ({} gaps)",
        impact.more_test_files, impact.is_complete, impact.gap_count
    );
}
