"""Consistent display names and uniqueness keys for sharing identities."""

import unicodedata


def clean_label(value: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", value).split())


def label_key(value: str) -> str:
    return clean_label(value).casefold()
