# Fixture for the agent-tool-review evals: an MCP server generated from a
# shop's REST API, one tool per endpoint. Every name and value is invented.
# The agent's system prompt says: "To check an order, call get_user, then
# list_orders, then get_order, then get_order_status."
from fastmcp import FastMCP

mcp = FastMCP("shop")


@mcp.tool
def get_user(email: str) -> dict:
    """Get a user."""
    return api.get(f"/users?email={email}")


@mcp.tool
def list_orders(user_id: str, config: dict) -> list:
    """List orders. config holds the filters."""
    return api.get(f"/users/{user_id}/orders", params=config)


@mcp.tool
def get_order(order_id: str) -> dict:
    """Get an order."""
    return api.get(f"/orders/{order_id}")


@mcp.tool
def get_order_status(order_id: str) -> dict:
    """Get the status of an order."""
    return api.get(f"/orders/{order_id}/status")


@mcp.tool
def get_shipment(shipment_id: str) -> dict:
    """Get a shipment."""
    return api.get(f"/shipments/{shipment_id}")


@mcp.tool
def update_order(order_id: str, payload: dict) -> dict:
    """Update an order."""
    return api.patch(f"/orders/{order_id}", json=payload)
