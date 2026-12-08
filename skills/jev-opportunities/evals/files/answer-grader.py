# Fixture for the jev-opportunities evals. A release check grades about 5,000
# public help-centre answers on every release. The project already uses the
# OpenAI SDK. The explanation is not shown, logged or stored anywhere; code
# keeps only the last line.
from openai import OpenAI

client = OpenAI()

PROMPT = """You are reviewing a help-centre answer. Think about whether it
answers the question that was asked, whether every step it gives appears in
the source article, whether it stays polite, and whether it is short enough to
read on a phone. Explain your reasoning in a paragraph, then finish with a
final line that says VERDICT: PASS or VERDICT: FAIL.

Question: {question}
Source article: {article}
Answer: {answer}"""


def grade(question: str, article: str, answer: str) -> bool:
    response = client.chat.completions.create(
        model="gpt-6",
        messages=[{"role": "user", "content": PROMPT.format(question=question, article=article, answer=answer)}],
    )
    text = response.choices[0].message.content
    return text.strip().splitlines()[-1].strip().endswith("PASS")
