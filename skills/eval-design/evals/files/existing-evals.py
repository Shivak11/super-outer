# Synthetic fixture for the eval-design evals: a team's existing eval suite.

HELPFULNESS_JUDGE = """Rate how helpful the assistant's reply is on a scale of 1 to 10.
Reply with the number only."""


def check_booking(reply_text: str) -> bool:
    return "booked" in reply_text.lower()


def check_reply_length(reply_text: str) -> bool:
    return 20 <= len(reply_text) <= 600


SUITE = [
    {"name": "helpfulness", "judge": HELPFULNESS_JUDGE, "pass_mark": 7},
    {"name": "booking-confirmed", "check": check_booking},
    {"name": "reply-length", "check": check_reply_length},
]
