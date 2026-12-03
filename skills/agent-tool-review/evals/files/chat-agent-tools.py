# Fixture for the agent-tool-review evals: the tool list a chat app hands its
# own agent inside the app. No MCP server is involved. Every name and value is
# invented.

TOOLS = [
    {
        "name": "lookup",
        "description": "Look things up.",
        "input_schema": {
            "type": "object",
            "properties": {
                "what": {"type": "string"},
                "options": {"type": "object", "description": "Extra options."},
            },
            "required": ["what"],
        },
    },
    {
        "name": "get_learner",
        "description": "Get the learner's record. mode is profile, cv or scores. fields is a comma list of fields and only works with mode=profile.",
        "input_schema": {
            "type": "object",
            "properties": {
                "mode": {"type": "string"},
                "fields": {"type": "string"},
            },
            "required": ["mode"],
        },
    },
    {
        "name": "web_search",
        "description": "Search the web.",
        "input_schema": {
            "type": "object",
            "properties": {"query": {"type": "string"}},
            "required": ["query"],
        },
    },
    {
        "name": "report_feedback",
        "description": "Send feedback to the team.",
        "input_schema": {
            "type": "object",
            "properties": {"text": {"type": "string"}},
            "required": ["text"],
        },
    },
]


def run_tool(name, args):
    try:
        if name == "get_learner":
            if args["mode"] not in ("profile", "cv", "scores"):
                raise ValueError()
            if args.get("fields") and args["mode"] != "profile":
                raise ValueError()
            return learners.get(args)
        if name == "lookup":
            return lookup(args["what"], **args.get("options", {}))
        if name == "web_search":
            return search(args["query"])
        if name == "report_feedback":
            return feedback.send(args["text"])
    except Exception as error:
        return {"error": str(error)}
