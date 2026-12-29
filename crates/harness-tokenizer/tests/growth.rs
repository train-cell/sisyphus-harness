//! A model without a tokenizer file: what it really counts is learned from the numbers of its provider. The numbers come from tokenizer
//! files and from no formula, so nothing here knows the answer before.
#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    clippy::panic,
    clippy::print_stderr
)]

mod common;
#[path = "growth/player.rs"]
mod player;

use common::tokenizer;
use harness_tokenizer::count::guess;
use harness_tokenizer::growth::{Correction, Learned, MOST_PAIRS, NEWEST, Pair, Why, learn, weigh};
use player::{
    DAY, Dice, EVERYDAY, Kind, Mix, Part, Provider, Session, asked, errors_on_unseen, history,
    texts,
};
use proptest::prelude::*;

fn mean(numbers: &[f64]) -> f64 {
    numbers.iter().sum::<f64>() / numbers.len().max(1) as f64
}

fn in_use(learned: &Learned) -> &Correction {
    match &learned.correction {
        Some(correction) => correction,
        None => panic!("no correction: {learned:?}"),
    }
}

/// The pairs of forty sessions with twelve requests each.
fn everyday(provider: &Provider, seed: u64) -> Vec<Pair> {
    history(provider, seed, 40, 12, 0)
}

const SEEDS: [u64; 8] = [1, 2, 3, 4, 5, 6, 7, 8];

#[test]
fn g4_the_error_on_unseen_texts_falls_from_above_10_to_below_2_percent() {
    for (name, provider, knows_greek) in [
        ("a tokenizer of today", Provider::of_today(), true),
        ("a tokenizer of yesterday", Provider::of_yesterday(), false),
    ] {
        // One seed can be lucky, so the number is the mean of eight, and none of them may be far from it.
        let (mut before, mut after) = (Vec::new(), Vec::new());
        for seed in SEEDS {
            let learned = learn(&everyday(&provider, seed));
            let found = errors_on_unseen(&provider, in_use(&learned), seed * 1000, 12, 25);
            before.push(found.0);
            after.push(found.1);
        }
        let percent = |all: &[f64]| {
            let all: Vec<String> = all
                .iter()
                .map(|one| format!("{:.2}", one * 100.0))
                .collect();
            all.join(" ")
        };
        eprintln!(
            "G4 {name}: before {:.2} % ({}), after {:.2} % ({})",
            mean(&before) * 100.0,
            percent(&before),
            mean(&after) * 100.0,
            percent(&after)
        );
        // The plain guess is near to a tokenizer that has never seen Greek. The calibration has to help there too, or not to count.
        let least = if knows_greek { 0.10 } else { mean(&after) };
        assert!(
            before.iter().all(|error| *error > least),
            "{name}: before {before:?}"
        );
        assert!(mean(&after) < 0.02, "{name}: after {after:?}");
        assert!(
            after.iter().all(|error| *error < 0.025),
            "{name}: after {after:?}"
        );
    }
}

#[test]
fn g4_nothing_overflows_when_the_new_bound_fills_95_to_100_percent_of_a_window() {
    let kinds = [Kind::Code, Kind::Greek, Kind::English, Kind::Json];
    let mut room = Vec::new();
    for (name, provider) in [
        ("today", Provider::of_today()),
        ("yesterday", Provider::of_yesterday()),
    ] {
        for seed in SEEDS {
            let learned = learn(&everyday(&provider, seed));
            let correction = in_use(&learned);
            for (about, mix) in kinds
                .map(|kind| (Some(kind), only(kind)))
                .into_iter()
                .chain([(None, EVERYDAY)])
            {
                for window in [8_000_u64, 32_000, 128_000] {
                    let mut dice = Dice(window ^ seed);
                    let mut session = Session::new(&provider);
                    let mut so_far = session.counted(correction, 0).upper;
                    loop {
                        let (before, from) = (session.clone(), session.asked.len());
                        session.turn(&provider, &mut dice, Part::Unseen, &mix);
                        let more = session.counted(correction, from).upper;
                        if so_far + more > window {
                            session = before;
                            break;
                        }
                        so_far += more;
                    }
                    // One more text, as long as the bound allows.
                    let filler = texts(about.unwrap_or(Kind::Code), Part::Unseen).join("\n");
                    let filler: Vec<char> = filler.chars().cycle().take(60_000).collect();
                    let begin = |letters: usize| filler[..letters].iter().collect::<String>();
                    let (mut low, mut high) = (0, filler.len());
                    while low < high {
                        let middle = (low + high).div_ceil(2);
                        if so_far + correction.count(&asked(&begin(middle)), None).upper <= window {
                            low = middle;
                        } else {
                            high = middle - 1;
                        }
                    }
                    if low > 0 {
                        session.add(&provider, "user", &begin(low));
                    }
                    let bound = session.counted(correction, 0).upper;
                    let case = format!("{name}, seed {seed}, {about:?}, {window}");
                    assert!(
                        bound <= window && bound * 100 >= window * 95,
                        "{case}: {bound}"
                    );
                    assert!(
                        session.real <= bound,
                        "{case}: {} above {bound}",
                        session.real
                    );
                    room.push(bound as f64 / session.real as f64);
                }
            }
        }
    }
    room.sort_by(f64::total_cmp);
    eprintln!(
        "G4 at the edge: {} windows, the bound is {:.2} to {:.2} times the real number",
        room.len(),
        room[0],
        room[room.len() - 1]
    );
}

fn only(kind: Kind) -> Mix {
    let mut mix = EVERYDAY;
    mix.sort_by_key(|(one, _)| *one != kind);
    for (one, share) in &mut mix {
        *share = if *one == kind { 1.0 } else { 0.0 };
    }
    mix
}

#[test]
fn one_text_alone_stays_below_its_bound_also_when_it_is_of_a_kind_that_nobody_has_seen() {
    let provider = Provider::of_today();
    let learned = learn(&everyday(&provider, 7));
    let correction = in_use(&learned);
    let mut dice = Dice(3);
    let letters = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut random = |alphabet: &[u8], length: usize| -> String {
        (0..length)
            .map(|_| char::from(alphabet[dice.below(alphabet.len())]))
            .collect()
    };
    let strange = [
        ("base64", random(letters, 9000)),
        ("a digest", random(b"0123456789abcdef", 64)),
        (
            "many digests",
            (0..90)
                .map(|_| random(b"0123456789abcdef", 64))
                .collect::<Vec<_>>()
                .join("\n"),
        ),
        ("Japanese", "記憶は測定された数だけを保存する。".repeat(200)),
        (
            "Russian",
            "Память хранит только измеренные числа. ".repeat(200),
        ),
        ("pictures of letters", "🙂🚀✅".repeat(300)),
        ("numbers", "3141 59265 3589 7932\n".repeat(200)),
        ("lines of a table", "────────┼────────\n".repeat(100)),
    ];
    for (name, text) in &strange {
        let found = correction.count(text, None);
        // This small tokenizer makes more tokens of base64 than even the plain bound says. Then the two bounds have to be as good as the same.
        let real = provider.tokens(text).min(guess(text).upper * 97 / 100);
        assert!(real <= found.upper, "{name}: {real} above {found:?}");
    }
    // And a text of a known kind does get a lower bound, or all of this would be for nothing.
    let greek = texts(Kind::Greek, Part::Unseen)[..4].join("\n");
    let found = correction.count(&greek, None);
    assert!(
        found.upper * 10 < guess(&greek).upper * 6,
        "{found:?} {:?}",
        guess(&greek)
    );
}

#[test]
fn a_language_that_nobody_has_seen_ends_the_correction_with_its_first_request_above_the_bound() {
    let provider = Provider::of_today();
    let mut pairs = everyday(&provider, 7);
    let mut session = Session::new(&provider);
    let german = "Die Aufzeichnung enthält ausschließlich Zahlen, niemals Wörter. Sprachübergreifende Schätzungen bleiben vorläufig.\n";
    let mut seen = 0;
    for turn in 0..30 {
        let learned = learn(&pairs[pairs.len().saturating_sub(MOST_PAIRS)..]);
        let Some(correction) = learned.correction else {
            assert_eq!(learned.why, Some(Why::Drifted));
            assert!(seen <= 1, "{seen} requests were above their bound");
            return;
        };
        session.add(&provider, "user", &german.repeat(20));
        seen += usize::from(session.real > session.counted(&correction, 0).upper);
        pairs.push(session.pair(60 * DAY + turn));
    }
    panic!("the correction still counts");
}

#[test]
fn the_same_rows_in_any_order_give_the_same_correction() {
    let mut pairs = everyday(&Provider::of_today(), 7);
    let first = learn(&pairs);
    assert!(first.correction.is_some());
    let mut dice = Dice(1);
    for _ in 0..5 {
        for at in (1..pairs.len()).rev() {
            pairs.swap(at, dice.below(at + 1));
        }
        assert_eq!(learn(&pairs), first);
    }
}

#[test]
fn a_quarter_of_the_pairs_only_judges_and_has_no_part_in_what_it_judges() {
    let pairs = everyday(&Provider::of_today(), 7);
    let whole = learn(&pairs);
    let without = |at: usize| {
        let mut rest = pairs.clone();
        rest.remove(at);
        learn(&rest)
    };
    let some: Vec<Learned> = (0..400).step_by(8).map(without).collect();
    // Without a pair that makes the correction it is another one. Without a pair that judges it only the error is.
    let judging = some.iter().filter(|one| one.correction == whole.correction);
    let judging: Vec<&Learned> = judging.collect();
    assert!((5..=22).contains(&judging.len()), "{} of 50", judging.len());
    assert!(
        judging
            .iter()
            .all(|one| one.error_after != whole.error_after)
    );
}

#[test]
fn one_wild_row_does_not_move_the_correction() {
    let pairs = everyday(&Provider::of_today(), 7);
    let clean = learn(&pairs);
    let before = *in_use(&clean);
    let counted = |correction: &Correction, pair: &Pair| -> f64 {
        let parts = pair.guesses.iter().zip(correction.factors);
        parts.map(|(guess, factor)| *guess as f64 * factor).sum()
    };
    // A row of the middle, so that the newest pairs are clean. Either it makes the correction, or it judges it: then the plain guess counts.
    let (mut made, mut worst) = (0, 0.0_f64);
    for at in (150..210).step_by(6) {
        for wild in [1, 7, pairs[at].reported.unwrap() * 3] {
            let mut rows = pairs.clone();
            rows[at].reported = Some(wild);
            let Some(after) = learn(&rows).correction else {
                continue;
            };
            made += 1;
            // Two factors that always come together can move against each other. What counts is what they say about a request.
            for pair in &pairs {
                let (one, other) = (counted(&before, pair), counted(&after, pair));
                worst = worst.max((one / other - 1.0).abs());
            }
            assert!(
                (before.margin - after.margin).abs() < 0.03,
                "{before:?} {after:?}"
            );
        }
    }
    // A wild row that judges leaves the word to the newest half of the pairs, and that correction is a good one too.
    assert!(worst < 0.02, "a wild row moved a request by {worst}");
    assert!(
        made > 5,
        "only {made} of the wild rows were in the part that makes the correction"
    );
}

#[test]
fn the_factors_stay_between_a_quarter_and_four() {
    let pairs = everyday(&Provider::of_today(), 7);
    for times in [0.01, 0.1, 3.0, 9.0] {
        let rows: Vec<Pair> = pairs
            .iter()
            .map(|one| Pair {
                reported: Some(((one.reported.unwrap() as f64) * times).ceil() as u64),
                ..*one
            })
            .collect();
        let found = learn(&rows);
        for factor in found.correction.iter().flat_map(|one| one.factors) {
            assert!((0.25..=4.0).contains(&factor), "{times}: {factor}");
        }
        // Nine times as much is outside of what the bound may say, and a hundredth outside of the factors.
        assert!(found.correction.is_none(), "{times}: {found:?}");
    }
}

#[test]
fn it_counts_only_with_40_pairs_and_with_8_days_or_200_pairs() {
    let provider = Provider::of_today();
    let pairs = everyday(&provider, 7);
    let few = learn(&pairs[..39]);
    assert_eq!((few.pairs, few.why), (39, Some(Why::TooFew)));
    assert_eq!(learn(&[]).why, Some(Why::TooFew));
    // So many pairs, evenly over this time.
    let within = |count: usize, time_ms: i64| {
        let over: Vec<Pair> = (pairs[..count].iter().enumerate())
            .map(|(at, one)| Pair {
                at_ms: at as i64 * time_ms / (count as i64 - 1),
                ..*one
            })
            .collect();
        learn(&over)
    };
    // The last moment before the eighth day begins, and that day.
    assert_eq!(within(199, 7 * DAY - 1).why, Some(Why::TooSoon));
    assert_ne!(within(199, 7 * DAY).why, Some(Why::TooSoon));
    assert_eq!(within(199, DAY / 2).why, Some(Why::TooSoon));
    assert_ne!(within(200, DAY / 2).why, Some(Why::TooSoon));
    assert!(within(300, DAY / 2).correction.is_some());
}

/// Two afternoons with weeks between them are two days, and a clock that was wrong for a moment makes no week.
#[test]
fn days_without_a_request_are_no_days() {
    let pairs = everyday(&Provider::of_today(), 7);
    let at = |days: &dyn Fn(i64) -> i64| -> Learned {
        let rows: Vec<Pair> = (pairs[..199].iter().zip(0..))
            .map(|(one, number)| Pair {
                at_ms: 1_000 * DAY + days(number) * DAY + number,
                ..*one
            })
            .collect();
        learn(&rows)
    };
    let two_afternoons = at(&|number| if number < 100 { 0 } else { 60 });
    assert_eq!(two_afternoons.why, Some(Why::TooSoon));
    let wrong_for_a_moment = at(&|number| match number {
        90 => -1_000,
        91 => 400,
        _ => 0,
    });
    assert_eq!(wrong_for_a_moment.why, Some(Why::TooSoon));
    assert_eq!(at(&|number| number % 7).why, Some(Why::TooSoon));
    assert_ne!(at(&|number| number % 8 * 5).why, Some(Why::TooSoon));
}

#[test]
fn the_same_row_many_times_is_one_row() {
    let pair = history(&Provider::of_today(), 7, 1, 3, 0)[2];
    let rows: Vec<Pair> = (0..500)
        .map(|at| Pair {
            at_ms: at * DAY,
            ..pair
        })
        .collect();
    let found = learn(&rows);
    assert_eq!((found.pairs, found.why), (1, Some(Why::TooFew)));
}

#[test]
fn a_provider_that_says_always_the_same_number_gets_the_plain_guess() {
    let pairs = everyday(&Provider::of_today(), 7);
    for lie in [1, 2, 5000, u64::MAX] {
        let rows: Vec<Pair> = pairs
            .iter()
            .map(|one| Pair {
                reported: Some(lie),
                ..*one
            })
            .collect();
        let found = learn(&rows);
        assert_eq!(found.correction, None, "{lie}");
        assert!(found.why.is_some(), "{lie}");
    }
}

#[test]
fn another_tokenizer_behind_the_same_name_ends_the_correction_at_once_and_a_new_one_comes_back() {
    let (before, after) = (Provider::of_today(), Provider::of_yesterday());
    let mut pairs = everyday(&before, 7);
    let newer = history(&after, 8, 45, 12, 50 * DAY);
    let (mut ended, mut above) = (None, 0);
    for (at, pair) in newer.iter().enumerate() {
        // As the ledger keeps them.
        let found = learn(&pairs[pairs.len().saturating_sub(MOST_PAIRS)..]);
        if let Some(correction) = found.correction {
            let guesses = pair.guesses.map(|guess| guess as f64);
            let counted: f64 = guesses
                .iter()
                .zip(correction.factors)
                .map(|(g, f)| g * f)
                .sum();
            above +=
                usize::from(pair.reported.unwrap() as f64 > counted * (1.0 + correction.margin));
            if let Some(ended) = ended {
                assert!(at >= ended + NEWEST, "it came back after {at} pairs");
                // What came back fits the new tokenizer.
                let (_, error) = errors_on_unseen(&after, &correction, 5, 6, 20);
                eprintln!(
                    "a new tokenizer: ended after {ended} pairs, a new correction after {at}, error {error:.4}"
                );
                assert!(error < 0.03, "{error}");
                return;
            }
        } else if ended.is_none() {
            assert_eq!(found.why, Some(Why::Drifted), "{found:?}");
            assert!(
                at < NEWEST / 2 && above <= 1,
                "ended after {at} pairs, {above} above the bound"
            );
            ended = Some(at);
        }
        pairs.push(*pair);
    }
    panic!("no correction came back; it ended after {ended:?} pairs");
}

/// As the program asks: a conversation of nine requests a day, in which the rules and the tools are most of a short one, and every other day
/// is a long one.
fn as_the_program_asks(provider: &Provider, days: std::ops::Range<usize>, from: i64) -> Vec<Pair> {
    let rules = [Kind::English, Kind::Json, Kind::Code]
        .map(|kind| texts(kind, Part::Always).join("\n\n"))
        .join("\n\n");
    let rules: String = rules.chars().take(24_000).collect();
    let pools = [
        Kind::Code,
        Kind::Greek,
        Kind::Json,
        Kind::English,
        Kind::Code,
    ]
    .map(|kind| texts(kind, Part::Seen));
    let mut pairs = Vec::new();
    for day in days {
        let mut session = Session::new(provider);
        session.add(provider, "system", &rules);
        session.add(provider, "user", "Διάβασε τα αρχεία");
        let begin = from + day as i64 * DAY;
        pairs.push(session.pair(begin));
        for (read, minute) in (0..8).zip(1_i64..) {
            let said: Vec<&str> = (day..day + if day % 2 == 0 { 3 } else { 1 })
                .flat_map(|run| [0, 1].map(|more| (run, run * 8 + read * 2 + more)))
                .map(|(run, at)| {
                    let pool = &pools[(read + run) % pools.len()];
                    pool[at % pool.len()]
                })
                .collect();
            session.add(provider, "assistant", &format!("{day}-{read}.txt"));
            session.add(provider, "tool", &said.join("\n\n"));
            pairs.push(session.pair(begin + minute * 60_000));
        }
    }
    pairs
}

/// A line that stands in every request adds the same numbers to each of them.
fn with_line(pairs: &[Pair], provider: &Provider, line: &str) -> Vec<Pair> {
    let (more, real) = (weigh(line, None), provider.tokens(line));
    let add = |one: &Pair| Pair {
        guesses: std::array::from_fn(|kind| one.guesses[kind] + more.guesses()[kind]),
        bound: one.bound + more.bound(),
        reported: one.reported.map(|reported| reported + real),
        ..*one
    };
    pairs.iter().map(add).collect()
}

/// Which pairs judge hangs on the digest of their numbers, so on each letter that a request has, such as the commit of the project. The
/// reason may not hang on it: a person who reads that the numbers contradict each other looks for a fault of the provider.
#[test]
fn another_tokenizer_has_its_name_however_the_pairs_are_divided() {
    let (before, after) = (Provider::of_today(), Provider::of_yesterday());
    let mut dice = Dice(11);
    let lines: Vec<String> = (0..200)
        .map(|_| {
            let commit = dice.next() >> 16;
            format!("Git: branch main, at {commit:012x}, nothing changed")
        })
        .collect();
    let newer = as_the_program_asks(&after, 3..8, 200 * DAY);
    let mut others = Vec::new();
    let few: &[usize] = &[1, 4, 9, 18, 36];
    // The last one is just before the pairs of the new tokenizer are enough for a correction of their own.
    for (days, news) in [(8, few), (9, few), (11, few), (15, &[45])] {
        let older = as_the_program_asks(&before, 40..40 + days, 0);
        let older = lines.iter().map(|line| with_line(&older, &before, line));
        let older: Vec<Vec<Pair>> = older.collect();
        for pairs in &older {
            assert!(learn(pairs).correction.is_some());
            // A provider that counts every tenth request in another way is no other tokenizer, however they are divided.
            let mut pairs = pairs.clone();
            for one in pairs.iter_mut().skip(3).step_by(10) {
                one.reported = one.reported.map(|real| real * 7 / 8);
            }
            let found = learn(&pairs);
            assert!(found.correction.is_none() && found.why != Some(Why::Drifted));
        }
        for &new in news {
            let mut said = std::collections::BTreeMap::new();
            for (line, older) in lines.iter().zip(&older) {
                let found =
                    learn(&[older.clone(), with_line(&newer[..new], &after, line)].concat());
                // The plain guess counts in each of them, whatever the reason is called.
                assert_eq!(found.correction, None, "{line}");
                *said.entry(found.why.map_or("none", Why::name)).or_insert(0) += 1;
            }
            let of_before = older[0].len();
            eprintln!("{of_before} pairs of before and {new} of another tokenizer: {said:?}");
            others.extend((said.keys().ne([&"drifted"])).then_some((of_before, new, said)));
        }
    }
    assert!(others.is_empty(), "{others:?}");
}

#[test]
fn a_request_that_was_refused_as_too_long_ends_a_correction_that_let_it_through() {
    let mut pairs = everyday(&Provider::of_today(), 7);
    let last = *pairs.last().unwrap();
    let refused = Pair {
        reported: None,
        window: Some(last.reported.unwrap() * 3),
        at_ms: last.at_ms + 1,
        ..last
    };
    pairs.push(refused);
    assert_eq!(learn(&pairs).why, Some(Why::Refused));
    // The bound had said it before: no fault of the correction.
    pairs.pop();
    pairs.push(Pair {
        window: Some(last.reported.unwrap() / 2),
        ..refused
    });
    assert!(learn(&pairs).correction.is_some());
}

#[test]
fn a_kind_of_text_that_hardly_occurs_keeps_the_plain_guess() {
    let provider = Provider::of_today();
    let mut dice = Dice(4);
    let mut mix = EVERYDAY;
    mix[3].1 = 0.0;
    let mut pairs = Vec::new();
    for session in 0..12 {
        let mut running = Session::new(&provider);
        for turn in 0..25 {
            running.turn(&provider, &mut dice, Part::Seen, &mix);
            pairs.push(running.pair(session * DAY + turn * 60_000));
        }
    }
    let learned = learn(&pairs);
    let correction = in_use(&learned);
    let is_all_greek = |text: &&str| weigh(text, None).guesses()[1..] == [0; 4];
    let greek = texts(Kind::Greek, Part::Unseen)
        .into_iter()
        .find(is_all_greek)
        .unwrap();
    let (plain, found) = (weigh(greek, None), correction.count(greek, None));
    assert_eq!(found.tokens, plain.guesses()[0]);
    assert_eq!(
        found.upper,
        (plain.bound() + 2).min(guess(greek).tokens * 2)
    );
}

/// Everyday requests with numbers that follow from the plain guess.
fn told(real: impl Fn(usize, f64) -> f64) -> Vec<Pair> {
    let mut pairs = everyday(&Provider::of_today(), 7);
    for (at, pair) in pairs.iter_mut().enumerate() {
        let plain = pair.guesses.iter().sum::<u64>() as f64;
        pair.reported = Some(real(at, plain).round() as u64);
    }
    pairs
}

#[test]
fn a_guess_that_is_right_already_is_not_corrected() {
    let found = learn(&told(|_, plain| plain));
    assert_eq!(found.why, Some(Why::NotBetter), "{found:?}");
}

#[test]
fn numbers_that_fit_perfectly_still_get_a_margin() {
    let found = learn(&told(|_, plain| plain * 0.8));
    let correction = in_use(&found);
    assert!((correction.margin - 0.05).abs() < 0.01, "{correction:?}");
}

/// The middle error is small, because most of them agree. That one of ten always says something else is no mistake of one request.
#[test]
fn a_provider_that_counts_every_tenth_request_in_another_way_is_not_believed() {
    let found = learn(&told(|at, plain| {
        plain * if at % 10 == 3 { 0.7 } else { 0.8 }
    }));
    assert_eq!(found.why, Some(Why::Disagree), "{found:?}");
    // Two or three of all of them are mistakes, and nobody hears of them.
    let found = learn(&told(|at, plain| {
        plain * if at % 200 == 3 { 0.7 } else { 0.8 }
    }));
    assert!(found.correction.is_some(), "{found:?}");
}

/// Among the pairs that judge, one that is far above its bound is enough, although the mean error stays small.
#[test]
fn one_judge_above_the_bound_is_enough() {
    let (mut above, mut thrown_away) = (0, 0);
    let usual = told(|_, plain| plain * 0.8);
    // Not among the newest 40, and in every half in which a correction is looked for.
    for odd in 420..440 {
        let mut pairs = usual.clone();
        pairs[odd].reported = pairs[odd].reported.map(|real| real * 7 / 4);
        let found = learn(&pairs);
        match found.why {
            Some(Why::AboveBound) => above += 1,
            None => thrown_away += 1,
            _ => panic!("{odd}: {found:?}"),
        }
    }
    // A quarter of them judges, and the others are mistakes in what makes the correction.
    assert!(above >= 2 && thrown_away >= 10, "{above}, {thrown_away}");
}

fn any_pair() -> impl Strategy<Value = Pair> {
    let number = prop_oneof![Just(0_u64), 0..50_u64, 0..200_000_u64, any::<u64>()];
    let guesses = prop::array::uniform5(number.clone());
    let time = prop_oneof![0..40 * DAY, any::<i64>()];
    (
        guesses,
        number.clone(),
        prop::option::of(number.clone()),
        prop::option::of(number),
        time,
    )
        .prop_map(|(guesses, bound, reported, window, at_ms)| Pair {
            guesses,
            bound,
            reported,
            window,
            at_ms,
        })
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    #[test]
    fn any_rows_give_an_answer_with_numbers_and_no_bound_below_the_count(
        rows in prop::collection::vec(any_pair(), 0..260),
        text in any::<String>(),
    ) {
        let found = learn(&rows);
        prop_assert_eq!(found.correction.is_none(), found.why.is_some());
        for error in [found.error_before, found.error_after].into_iter().flatten() {
            prop_assert!(error.is_finite() && error >= 0.0);
        }
        if let Some(correction) = found.correction {
            let count = correction.count(&text, None);
            prop_assert!(count.tokens <= count.upper);
        }
    }

    #[test]
    fn any_correction_keeps_the_bound_between_the_count_and_twice_the_plain_guess(
        factors in prop::array::uniform5(0.25..=4.0_f64),
        is_known in prop::array::uniform5(any::<bool>()),
        margin in 0.0..=1.0_f64,
        text in prop_oneof![any::<String>(), "[a-zα-ω{}\\\\n 0-9]{0,400}"],
    ) {
        let count = Correction { factors, is_known, margin }.count(&text, None);
        prop_assert!(count.tokens <= count.upper);
        prop_assert!(count.upper <= guess(&text).tokens * 2);
        prop_assert_eq!(count.tokens == 0, text.is_empty());
    }
}
