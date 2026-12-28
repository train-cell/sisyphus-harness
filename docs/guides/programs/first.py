"""A program of your own that gives the harness a task. It shows what happens, asks its person what
the run asks, stops the run with Ctrl-C and reads the receipt. From a checkout:

    .venv/bin/python docs/guides/programs/first.py PROJECT "what is to be done"
"""

import json
import os
import signal
import subprocess
import sys
import termios
import time
import unicodedata
import uuid
from pathlib import Path
from typing import Any
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from harness_protocol.brand_generated import HOME_DIR
from harness_protocol.client import KernelClient, KernelError

PROGRAM = Path(__file__).resolve().parents[3] / "packages/cli/src/bin.ts"
APP_HOME = Path(os.environ.get("APP_HOME", Path.home() / HOME_DIR))


class Address:
    """The local address. It is a child of this program and ends with it."""

    def __init__(self, project: str) -> None:
        words = ["web", "-C", project, "--port", "0", "--json", "--print-code"]
        self._web = subprocess.Popen(
            ["node", str(PROGRAM), *words, "--stop-when-stdin-closes"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            start_new_session=True,  # Ctrl-C is for this program, which still needs the address.
        )
        assert self._web.stdout is not None
        # Its first line has the address and a code, which opens one session, once.
        opened = json.loads(self._web.stdout.readline() or b"{}")
        if "code" not in opened:
            why = opened.get("error", {}).get("message", "the local address did not open")
            raise SystemExit(why)
        self._origin = "/".join(opened["url"].split("/")[:3])
        self._headers = {"Origin": self._origin, "Content-Type": "application/json"}
        answer, cookie = self._send("/auth/session", {"code": opened["code"]})
        self._headers |= {"Cookie": cookie, "X-CSRF-Token": answer["csrf_token"]}

    def post(self, path: str, body: dict[str, Any]) -> Any:
        """One change. Its `command_id` makes it one change also when it is sent again after a lost
        answer."""
        return self._send(path, {"command_id": str(uuid.uuid4()), **body})[0]

    def _send(self, path: str, body: dict[str, Any]) -> tuple[Any, str]:
        url = f"{self._origin}/api/v1{path}"
        request = Request(url, json.dumps(body).encode(), self._headers)
        try:
            with urlopen(request) as answer:
                cookie = (answer.headers["Set-Cookie"] or "").split(";")[0]
                return json.load(answer)["data"], cookie
        except HTTPError as refused:
            raise SystemExit(json.load(refused)["error"]["message"]) from None

    def close(self) -> None:
        self._web.communicate()


def shown(text: object) -> str:
    """Foreign words for a terminal, without the signs that would move it or hide something."""
    return "".join(
        sign if sign == "\n" or unicodedata.category(sign)[0] != "C" else "\ufffd"
        for sign in str(text)
    )


def main(project: str, goal: str) -> int:
    address = Address(project)
    # A task. A worker of its own does it, so it goes on when this program ends.
    run_id = address.post("/runs", {"goal": goal, "mode": "ask"})["run_id"]
    print(f"run {run_id}")

    def stop(*_: object) -> None:
        try:
            with KernelClient.connect(APP_HOME, "system") as other:
                other.call("run.cancel", {"run_id": run_id})
        except KernelError as refused:
            print(refused, file=sys.stderr)

    def typed() -> str:
        """What the person types to a question. Ctrl-C stops the run here too, and is no answer."""
        if sys.stdin.isatty():
            termios.tcflush(sys.stdin, termios.TCIFLUSH)  # Typed before anybody saw the question.
        signal.signal(signal.SIGINT, signal.default_int_handler)
        try:
            return sys.stdin.readline().strip()
        finally:
            signal.signal(signal.SIGINT, stop)

    def ask(kernel: KernelClient, approval_id: str) -> None:
        """A question of the run is for a person. This program shows all of it and hands on what
        they type."""
        questions = kernel.call("trust.approval_list")["questions"]
        asked = [one["approval"] for one in questions]
        approval = next((one for one in asked if one["approval_id"] == approval_id), None)
        if approval is None:
            return  # Somebody has answered it already, or its time is over.
        print(f"\nThe run asks: {shown(approval['summary'])}")
        print(shown(json.dumps(approval["payload"], ensure_ascii=False)))
        print("yes or no?")
        try:
            word = "approve" if typed() == "yes" else "deny"
        except KeyboardInterrupt:
            return stop()
        address.post(
            f"/approvals/{approval_id}/{word}",
            {
                "expected_revision": approval["decision_revision"],
                "payload_sha256": approval["payload_sha256"],
            },
        )

    signal.signal(signal.SIGINT, stop)
    # The client of the kernel reads the record and stops the run. As "system" it can answer no
    # question.
    with KernelClient.connect(APP_HOME, "system") as kernel:
        after = 0
        receipt = None
        while receipt is None:
            # The receipt is asked for before the events, so none of them is missed at the end.
            receipt = kernel.call("run.receipt", {"run_id": run_id})["receipt"]
            page = kernel.call("run.events", {"run_id": run_id, "after_seq": after})
            while page["events"]:
                for event in page["events"]:
                    after, payload = event["run_seq"], event["payload"]
                    if event["event_type"] == "token_delta":
                        print(shown(payload["text"]), end="", flush=True)
                    if event["event_type"] == "tool_start":
                        print(f"\n… {shown(payload['summary'])}")
                    if event["event_type"] == "approval_needed":
                        ask(kernel, payload["approval_id"])
                page = kernel.call("run.events", {"run_id": run_id, "after_seq": after})
            # The kernel keeps the pieces of an answer for some time only. It says where it goes on.
            after = page["reset"]["cursor"] if page.get("reset") else after
            time.sleep(0.2)

    # The receipt says how it ended and what proves it. What the model says about its work is no
    # proof.
    print(f"\n{receipt['terminal_state']}")
    for check in receipt["checks"]:
        print(f"  {shown(json.dumps(check, ensure_ascii=False))}")
    address.close()
    return 0 if receipt["terminal_state"] == "succeeded" else 1


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("usage: first.py PROJECT GOAL")
    raise SystemExit(main(sys.argv[1], sys.argv[2]))
