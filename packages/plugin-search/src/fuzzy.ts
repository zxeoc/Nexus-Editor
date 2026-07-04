/**
 * Fuzzy string matching — fzf-inspired subsequence matcher.
 *
 * Checks whether every character of `query` appears in `target` **in order**
 * (not necessarily consecutively).  When matched, returns a similarity score
 * that rewards:
 *   - Consecutive matching characters (adjacent bonus)
 *   - Start-of-word matches (camelCase / delimiter boundary)
 *   - Matches near the beginning of the target
 *   - High match density (short spans between matches)
 *
 * @module
 */

export interface FuzzyMatchResult {
  /** Higher = better match.  Guaranteed > 0 when match succeeds. */
  score: number;
  /** Indices of matched characters in the original target string. */
  positions: number[];
}

// ---------------------------------------------------------------------------
// Scoring constants (tuned to approximate fzf behaviour)
// ---------------------------------------------------------------------------
const ADJACENT_BONUS = 8;
const WORD_START_BONUS = 6;
const LEADING_BONUS = 5;
const GAP_PENALTY = -1;
const BASE_SCORE = 8;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Case-insensitive comparison by folding both chars to lowercase. */
function ciEq(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Is the character at `idx` in `s` likely a word start?
 * True when the character is preceded by a non-alphanumeric delimiter, an
 * uppercase letter preceded by a lowercase letter (camelCase boundary), or
 * it's the very first character of the string.
 */
function isWordStart(s: string, idx: number): boolean {
  if (idx <= 0) return true;
  const prev = s[idx - 1];
  const cur = s[idx];
  // Delimiter boundary:   foo-bar   foo_bar   foo/bar
  if (/[^a-zA-Z0-9]/.test(prev)) return true;
  // camelCase boundary:   fooBar
  const prevLower = prev >= "a" && prev <= "z";
  const curUpper = cur >= "A" && cur <= "Z";
  if (prevLower && curUpper) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Attempt a fuzzy match of `query` against `target`.
 *
 * Returns `null` when not every character of `query` can be found in order
 * inside `target`.  Returns a `FuzzyMatchResult` with a positive `score` and
 * the matched-character positions otherwise.
 *
 * Matching is case-insensitive.  Positions in the result reference the
 * original `target` string.
 */
export function fuzzyMatch(query: string, target: string): FuzzyMatchResult | null {
  if (!query || !target) return null;
  if (query.length > target.length) return null;

  // -----------------------------------------------------------------------
  // Forward scan: eagerly find the earliest possible match for fast reject.
  // -----------------------------------------------------------------------
  const fwd: number[] = [];
  let ti = 0;
  for (const qc of query) {
    let found = -1;
    while (ti < target.length) {
      if (ciEq(target[ti], qc)) {
        found = ti;
        ti = found + 1;
        break;
      }
      ti++;
    }
    if (found === -1) return null;
    fwd.push(found);
  }

  // -----------------------------------------------------------------------
  // Backward scan: tighten the span by finding the rightmost viable position
  // for each query character (right to left).
  // -----------------------------------------------------------------------
  const bwd: number[] = new Array(query.length);
  ti = target.length;
  for (let qi = query.length - 1; qi >= 0; qi--) {
    const qc = query[qi];
    let found = -1;
    for (let i = ti - 1; i >= 0; i--) {
      if (ciEq(target[i], qc)) {
        found = i;
        break;
      }
    }
    if (found === -1) return null; // safety — forward pass already proved existence
    bwd[qi] = found;
    ti = found;
  }

  // -----------------------------------------------------------------------
  // Compute score from the backward (tightest) positions.
  // -----------------------------------------------------------------------
  const score = computeScore(query, target, bwd);

  return { score, positions: bwd };
}

/**
 * Compute a similarity score.
 *
 * `positions` are indices in `target` where each query character matched
 * (from the backward-tightened scan).
 */
function computeScore(_query: string, target: string, positions: number[]): number {
  const first = positions[0];
  const last = positions[positions.length - 1];

  let score = BASE_SCORE;

  // Leading bonus: first query char matches at the very start of target
  if (first === 0) score += LEADING_BONUS;

  // Word-start bonuses
  for (const pos of positions) {
    if (isWordStart(target, pos)) score += WORD_START_BONUS;
  }

  // Adjacent match bonus
  for (let i = 1; i < positions.length; i++) {
    if (positions[i] === positions[i - 1] + 1) {
      score += ADJACENT_BONUS;
    }
  }

  // Gap penalty based on the span between first and last match
  const span = last - first + 1;
  const matchedLen = positions.length;
  if (span > matchedLen) {
    score += GAP_PENALTY * (span - matchedLen);
  }

  return Math.max(1, Math.round(score));
}
