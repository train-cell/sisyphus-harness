"""Why something about a voice did not work, with a text for the person in Greek and English."""

from __future__ import annotations

from typing import Final

TEXTS: Final[dict[str, tuple[str, str]]] = {
    "ERR_VOICE_NONE": (
        "Δεν υπάρχει πρόγραμμα αναγνώρισης ομιλίας σε αυτόν τον υπολογιστή. Γράψε το μήνυμα.",
        "There is no program for speech recognition on this computer. Please write the message.",
    ),
    "ERR_VOICE_FILE": (
        "Το αρχείο ήχου δεν διαβάζεται. Στείλε το ξανά ή γράψε το μήνυμα.",
        "The sound file cannot be read. Send it again or write the message.",
    ),
    "ERR_VOICE_LONG": (
        "Το ηχητικό μήνυμα είναι πολύ μεγάλο. Στείλε ένα μικρότερο ή γράψε το μήνυμα.",
        "The voice message is too long. Send a shorter one or write the message.",
    ),
    "ERR_VOICE_SILENT": (
        "Δεν άκουσα λόγια στο μήνυμα. Στείλε το ξανά ή γράψε το.",
        "I heard no words in the message. Send it again or write it.",
    ),
    "ERR_VOICE_FAILED": (
        "Η αναγνώριση ομιλίας απέτυχε. Γράψε το μήνυμα.",
        "The speech recognition failed. Please write the message.",
    ),
    "ERR_VOICE_OPEN": (
        "Αυτός ο υπολογιστής δεν μπορεί να κρατήσει ένα πρόγραμμα ομιλίας μακριά από το δίκτυο, άρα"
        " δεν ξεκινά κανένα. Μένουμε στο κείμενο.",
        "This computer cannot keep a speech program away from the network, so none starts."
        " We stay with text.",
    ),
    "ERR_VOICE_MODEL": (
        "Το μοντέλο ομιλίας δεν είναι αυτό που δηλώθηκε στο config/voice.json, άρα δεν"
        " χρησιμοποιείται. Μένουμε στο κείμενο.",
        "The speech model is not the one that config/voice.json names, so it is not used."
        " We stay with text.",
    ),
    "ERR_VOICE_SETTINGS": (
        "Το αρχείο config/voice.json της εφαρμογής έχει λάθος, άρα η φωνή δεν δουλεύει. Μένουμε στο"
        " κείμενο.",
        "The file config/voice.json of the app is not right, so the voice does not work."
        " We stay with text.",
    ),
    "ERR_VOICE_KEPT": (
        "Ο ήχος δεν μπόρεσε να σβηστεί. Είναι ακόμα στον φάκελο plugins/voice/tmp της εφαρμογής.",
        "The sound could not be removed. It is still in the folder plugins/voice/tmp of the app.",
    ),
    "ERR_SPEECH_NONE": (
        "Δεν υπάρχει φωνή για αυτή τη γλώσσα σε αυτόν τον υπολογιστή. Η απάντηση μένει κείμενο.",
        "There is no voice for this language on this computer. The answer stays text.",
    ),
    "ERR_SPEECH_FAILED": (
        "Η απάντηση δεν έγινε ήχος. Μένει κείμενο.",
        "The answer was not turned into sound. It stays text.",
    ),
    "ERR_VOICE_REQUEST": ("Το αίτημα δεν είναι σωστό.", "The request is not right."),
}


class VoiceFailure(Exception):
    """`detail` is for a log. It has no words of a message and no name of a file."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(f"{code}: {detail}")
        self.code = code
        self.detail = detail

    @property
    def text_el(self) -> str:
        return TEXTS[self.code][0]

    @property
    def text_en(self) -> str:
        return TEXTS[self.code][1]
