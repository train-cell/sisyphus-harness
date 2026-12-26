"""The check of a whole folder: which files it reads, what it reports, and its exit code."""

from pathlib import Path

from doc_check.check import main


def write(root: Path, name: str, text: str) -> None:
    file = root / name
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text, encoding="utf-8")


def run_check(root: Path, tmp_path: Path, capsys) -> tuple[int, str]:
    code = main(["--root", str(root), "--cache", str(tmp_path / "cache")])
    return code, capsys.readouterr().out


def test_a_folder_without_problems_passes(tmp_path, capsys):
    write(tmp_path, "docs/a.md", "<!-- check: run -->\n```sh\necho hi\n```\n")

    code, out = run_check(tmp_path, tmp_path, capsys)

    assert code == 0
    assert "0 problem(s)" in out


def test_each_problem_names_its_place(tmp_path, capsys):
    write(tmp_path, "docs/a.md", "```sh\necho hi\n```\n")

    code, out = run_check(tmp_path, tmp_path, capsys)

    assert code == 1
    assert "docs/a.md:1: " in out
    assert "without an end" in out


def test_only_the_markdown_of_the_repository_is_read(tmp_path, capsys):
    bad = "```sh\necho hi\n```\n"
    for folder in (".cache", "node_modules", "vendor", ".worktrees", ".venv", "target"):
        write(tmp_path, f"{folder}/x.md", bad)
    write(tmp_path, "docs/a.md", "<!-- check: run -->\n```sh\necho hi\n```\n")

    code, out = run_check(tmp_path, tmp_path, capsys)

    assert code == 0
    assert "0 problem(s)" in out


def test_a_broken_link_fails_the_check(tmp_path, capsys):
    write(tmp_path, "docs/a.md", "[x](nope.md)\n")

    code, out = run_check(tmp_path, tmp_path, capsys)

    assert code == 1
    assert "does not exist" in out


def test_the_summary_counts_blocks_links_and_problems(tmp_path, capsys):
    write(tmp_path, "docs/b.md", "# B\n")
    write(
        tmp_path,
        "docs/a.md",
        "[b](b.md) and [bad](nope.md)\n\n<!-- check: run -->\n```sh\necho hi\n```\n",
    )

    _, out = run_check(tmp_path, tmp_path, capsys)

    assert "1 block(s), 2 link(s), 1 problem(s)" in out
