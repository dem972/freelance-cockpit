from typing import Any

from copilot.knowledge import index_knowledge

from .conftest import FakeApi

RATE = {
    "unit": "rate",
    "value": 0.256,
    "source_url": "https://www.urssaf.fr/taux",
    "verified_on": "2026-01-30",
    "note": "Taux global BNC.",
}


class FakeStore:
    def __init__(self) -> None:
        self.texts: dict[tuple[str, str], str] = {}

    def upsert_knowledge(
        self, kind: str, ref: str, content: str, metadata: dict[str, Any], vector: list[float]
    ) -> None:
        self.texts[(kind, ref)] = content

    def knowledge_refs(self, kind: str) -> set[str]:
        return {ref for k, ref in self.texts if k == kind}

    def delete_knowledge(self, kind: str, refs: set[str]) -> None:
        for ref in refs:
            self.texts.pop((kind, ref), None)


class FakeEmbedder:
    def embed_documents(self, texts: list[str]) -> list[list[float]]:
        return [[0.0] for _ in texts]


def index(year: int, table: dict[str, Any]) -> str:
    api = FakeApi({("GET", "/rates"): {"rates": {"a.b": RATE}, **table}, ("POST", "/simulate"): []})
    store = FakeStore()
    index_knowledge(api.client(), store, FakeEmbedder(), year)  # type: ignore[arg-type]
    return store.texts[("rate", f"{year}:a.b")]


def test_provisional_rates_are_labelled() -> None:
    text = index(2027, {"provisional": True, "sourceYear": 2026})
    assert text.startswith("Provisoire : taux 2027 non encore publié, valeur 2026. ")


def test_published_rates_are_not() -> None:
    assert "Provisoire" not in index(2026, {"provisional": False, "sourceYear": 2026})
