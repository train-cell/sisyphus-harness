"""What a text costs the model that reads it. The kernel counts, with the tokenizer of that model
when it was found on this machine, and otherwise it estimates."""

from __future__ import annotations

from harness_protocol.client import KernelError

from harness_memory.vault.index import Caller, Json


class Tokens:
    """Counts for one model, or for one that nobody named."""

    def __init__(self, system: Caller, model_id: str = "") -> None:
        self._system = system
        self._profile = _best(system, model_id) if model_id else None
        # The profile of the last count. It says whether the tokenizer of the model was used.
        self.counted_with = ""

    def at_most(self, text: str) -> int:
        """The text has no more tokens than this. What has to fit is measured with it."""
        try:
            count = self._ask(text)
        except KernelError as failure:
            if self._profile is None or failure.code not in (
                "ERR_COUNT_UNAVAILABLE",
                "ERR_NOT_FOUND",
            ):
                raise
            # The file of the tokenizer changed, or the kernel started again and does not know it.
            self._profile = None
            count = self._ask(text)
        self.counted_with = str(count["profile_id"])
        return int(count["upper_bound"])

    def _ask(self, text: str) -> Json:
        named = {} if self._profile is None else {"profile_id": self._profile}
        count: Json = self._system.call("tokenizer.count", {"text": text, **named})
        return count


def _best(system: Caller, model_id: str) -> str | None:
    """The profile that counts for this model, or none when its tokenizer was not found."""
    found = system.call("tokenizer.list_profiles", {"model_id": model_id})["profiles"]
    usable = [
        report["profile"]
        for report in found
        if report["profile"].get("tokenizer_file") is not None
        and report["parity"] != "wrong_tokenizer"
    ]
    exact = [profile for profile in usable if profile["count_method"] == "exact"]
    best = exact[:1] or usable[-1:]
    return str(best[0]["profile_id"]) if best else None
