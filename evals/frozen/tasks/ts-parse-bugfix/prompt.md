parseList in src/list.ts keeps the spaces around each item and keeps empty items, so 'a, b,' gives ['a', ' b', '']. It should trim each item and drop the empty ones. Fix only src/list.ts.
