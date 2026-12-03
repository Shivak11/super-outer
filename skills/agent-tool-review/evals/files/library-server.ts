// Fixture for the agent-tool-review evals: a small library MCP server whose
// tools are shaped for an agent. It should get no findings. Every name and
// value is invented.
import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";

const server = new McpServer(
  { name: "library", version: "1.0.0" },
  { instructions: "Find a book with find_book and borrow it by its book_id. my_loans lists what the member has out; renew or return a book by the loan_id from my_loans." },
);

server.registerTool(
  "find_book",
  {
    title: "Find a book",
    description: "Finds books by title or author words. Returns at most 10 matches, each with book_id, title, author and whether a copy is free. An empty list means nothing matched.",
    inputSchema: { words: z.string().min(2).max(100), only_available: z.boolean().default(false) },
    annotations: { readOnlyHint: true },
  },
  async ({ words, only_available }) => toResult(await catalogue.search(words, { onlyAvailable: only_available, limit: 10 })),
);

server.registerTool(
  "borrow_book",
  {
    title: "Borrow a book",
    description: "Borrows one free copy of a book for the member for 14 days. Borrowing a book the member already has out changes nothing and returns the existing loan.",
    inputSchema: { book_id: z.string().uuid() },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  },
  async ({ book_id }) => {
    const book = await catalogue.get(book_id);
    if (!book) return toError("No book has that book_id. Book ids come from find_book.");
    if (!book.free) return toError(`Every copy of "${book.title}" is out. find_book with only_available=true lists books that are free now.`);
    return toResult(await loans.borrow(book_id));
  },
);

server.registerTool(
  "my_loans",
  {
    title: "My loans",
    description: "Lists the books the member has out, with each loan_id, title and due date, soonest first.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  async () => toResult(await loans.mine()),
);

server.registerTool(
  "renew_loan",
  {
    title: "Renew a loan",
    description: "Renews a loan for 14 more days. Renewing twice on one day changes nothing.",
    inputSchema: { loan_id: z.string().uuid() },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  },
  async ({ loan_id }) => {
    const loan = await loans.get(loan_id);
    if (!loan) return toError("No loan has that loan_id. my_loans lists the member's loans.");
    return toResult(await loans.renew(loan_id));
  },
);

server.registerTool(
  "return_book",
  {
    title: "Return a book",
    description: "Returns the book on a loan and closes the loan. Returning a closed loan changes nothing.",
    inputSchema: { loan_id: z.string().uuid() },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  },
  async ({ loan_id }) => {
    const loan = await loans.get(loan_id);
    if (!loan) return toError("No loan has that loan_id. my_loans lists the member's loans.");
    return toResult(await loans.close(loan_id));
  },
);
