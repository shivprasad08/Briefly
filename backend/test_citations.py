import pytest

import service
from citations import QUOTE_MAX_CHARS, best_quote, build_citations, format_sources, renumber_citations


def make_sources():
    return [
        {
            "document_id": 1,
            "filename": "a.pdf",
            "page": 1,
            "chunk_id": 11,
            "content": "The project started in 2021. The team had five engineers.",
        },
        {
            "document_id": 1,
            "filename": "a.pdf",
            "page": 2,
            "chunk_id": 12,
            "content": "Funding came from a regional grant.\nThe grant was worth\n2 million euros.",
        },
        {
            "document_id": 2,
            "filename": "b.pdf",
            "page": 4,
            "chunk_id": 21,
            "content": "Results improved accuracy by 12 percent. Latency dropped to 40 ms on average.",
        },
        {
            "document_id": 2,
            "filename": "b.pdf",
            "page": 5,
            "chunk_id": 22,
            "content": "Unrelated appendix material about formatting.",
        },
    ]


def test_format_sources_numbers_and_labels():
    text = format_sources(make_sources()[:2])
    assert text.startswith("[1] (a.pdf, p. 1)\nThe project started")
    assert "[2] (a.pdf, p. 2)\nFunding came" in text


def test_renumbering_keeps_used_markers_in_first_appearance_order():
    answer = (
        "## Findings\n"
        "- Accuracy improved by 12 percent [3].\n"
        "- The project started in 2021 [1][3].\n"
        "- Something invented [9].\n"
        "- The grant was worth 2 million euros [3, 2]."
    )
    rewritten, used = renumber_citations(answer, num_sources=4)

    assert used == [3, 1, 2]
    assert rewritten == (
        "## Findings\n"
        "- Accuracy improved by 12 percent [1].\n"
        "- The project started in 2021 [2][1].\n"
        "- Something invented.\n"
        "- The grant was worth 2 million euros [1][3]."
    )


def test_build_citations_maps_sources_and_quotes_are_substrings():
    sources = make_sources()
    answer = (
        "Latency dropped to 40 ms [3]. The team had five engineers [1]. "
        "The grant was worth 2 million euros. [2]"
    )
    rewritten, citations = build_citations(answer, sources)

    assert rewritten == (
        "Latency dropped to 40 ms [1]. The team had five engineers [2]. "
        "The grant was worth 2 million euros. [3]"
    )
    assert [c["n"] for c in citations] == [1, 2, 3]
    assert [c["chunk_id"] for c in citations] == [21, 11, 12]
    assert [c["page"] for c in citations] == [4, 1, 2]
    assert citations[0]["filename"] == "b.pdf"

    by_chunk = {s["chunk_id"]: s["content"] for s in sources}
    for citation in citations:
        assert citation["quote"]
        assert citation["quote"] in by_chunk[citation["chunk_id"]]
        assert len(citation["quote"]) <= QUOTE_MAX_CHARS

    # The quote is the best-matching sentence, not just the first one.
    assert citations[0]["quote"] == "Latency dropped to 40 ms on average."
    assert citations[1]["quote"] == "The team had five engineers."
    # Marker after the full stop still attaches to that sentence; newlines are preserved.
    assert "worth\n2 million euros." in citations[2]["quote"]


def test_answer_without_valid_markers_has_no_citations():
    rewritten, citations = build_citations("The documents don't say [7].", make_sources())
    assert rewritten == "The documents don't say."
    assert citations == []


def test_long_sentence_quote_is_truncated_substring():
    chunk = "Intro. " + " ".join(f"word{i}" for i in range(200)) + " ends here."
    quote = best_quote(chunk, "word5 word6 word7")
    assert len(quote) <= QUOTE_MAX_CHARS
    assert quote in chunk
    assert quote.startswith("word0")


def test_llm_text_strips_reasoning():
    class Response:
        content = "<think>private chain of thought</think>\nFinal answer [1]."

    assert service.llm_text(Response()) == "Final answer [1]."


@pytest.mark.parametrize(
    ("effort", "expected"),
    [
        ("low", {"reasoning_effort": "low", "include_reasoning": False}),
        ("", {}),
    ],
)
def test_get_llm_reasoning_config(monkeypatch, effort, expected):
    monkeypatch.setattr(service, "GROQ_API_KEY", "test-key")
    monkeypatch.setattr(service, "GROQ_MODEL", "openai/gpt-oss-20b")
    monkeypatch.setattr(service, "GROQ_REASONING_EFFORT", effort)

    llm = service.get_llm()

    assert llm.model_name == "openai/gpt-oss-20b"
    assert llm.model_kwargs == expected
    assert llm._default_params.items() >= expected.items()
