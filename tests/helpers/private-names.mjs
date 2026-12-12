/**
 * Decision 7 (7.0): shared and team text says "the owner", and names live
 * only in private config. A check that spelled the name out would put it back
 * into the repository, so the name is held here only as a sha256 digest of
 * its lower-case letters, and text is compared word by word.
 *
 * The one place a name may stand is the plugin's author credit, written as
 * the full name; a surname digest lets that form through and nothing else.
 */
import { createHash } from "node:crypto";

const NAME_DIGESTS = new Set(["eba6fd0e1aec9c8bda8e4b8f7e4e540bf0bdd03a1e95217a2f096ac66a7fa1ae"]);
const CREDIT_SURNAME = "120e510d821debf8e1491194d1754607aa5c6a2278086fc093230ea8d32fe67c";

const digest = (word) => createHash("sha256").update(word).digest("hex");

/** The 1-based line numbers where the text names the owner, outside the author credit. */
export const linesNamingTheOwner = (text) => {
  const found = [];
  String(text).split("\n").forEach((line, index) => {
    const words = line.toLowerCase().match(/[a-z]+/g) ?? [];
    words.forEach((word, at) => {
      if (NAME_DIGESTS.has(digest(word)) && digest(words[at + 1] ?? "") !== CREDIT_SURNAME) found.push(index + 1);
    });
  });
  return [...new Set(found)];
};

export const namesTheOwner = (text) => linesNamingTheOwner(text).length > 0;

// The owner's GitHub handle, held the same way. Handles mix letters and
// digits, so text is compared token by token on letters and digits.
const HANDLE_DIGESTS = new Set(["d38a3f0f3b9b5b849e73043ab79150d165d2dad55292e9d3376bf39dbb77a243"]);

/** The 1-based line numbers where the text carries the owner's GitHub handle. */
export const linesCarryingTheHandle = (text) => {
  const found = [];
  String(text).split("\n").forEach((line, index) => {
    if ((line.toLowerCase().match(/[a-z0-9]+/g) ?? []).some((token) => HANDLE_DIGESTS.has(digest(token)))) found.push(index + 1);
  });
  return found;
};
