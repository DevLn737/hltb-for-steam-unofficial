from __future__ import annotations

from html.parser import HTMLParser
import json
from typing import Any

from .model import GameRecord, extract_record


class NextDataParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] | None = None
        self.is_next_data = False
        self.next_data: list[str] = []
        self.candidates: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "script":
            self.parts = []
            self.is_next_data = ("id", "__NEXT_DATA__") in attrs

    def handle_endtag(self, tag: str) -> None:
        if tag == "script" and self.parts is not None:
            body = "".join(self.parts).lstrip()
            if body.startswith("{"):
                (self.next_data if self.is_next_data else self.candidates).append(body)
            self.parts = None

    def handle_data(self, data: str) -> None:
        if self.parts is not None:
            self.parts.append(data)


def parse_game_page(html: str) -> GameRecord:
    parser = NextDataParser()
    parser.feed(html)
    parser.close()
    for candidate in (*parser.next_data, *parser.candidates):
        try:
            payload: Any = json.loads(candidate)
            source = payload["props"]["pageProps"]["game"]["data"]
            record = extract_record(source)
            if record is not None:
                return record
        except (KeyError, TypeError, ValueError):
            continue
    raise ValueError("HLTB page did not contain a valid game payload")

