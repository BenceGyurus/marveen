---
name: anti-slop-craft
description: Load when building UI, editing code comments, or drafting prose to avoid generic AI patterns.
---

# Anti-slop craft filter

## Copy and replies

- Avoid em dashes and prose double-hyphen connectors. Use commas, colons, or a new sentence.
- Drop sycophantic openers and closers ("Great question!", "I hope this helps!").
- State concrete facts; when data is missing, say so plainly.
- Match reply length to the question, and use natural paragraphs instead of bullet walls in casual chat.

## Interface and styling

- Stick to the existing palette and design tokens; verify 4.5:1 text contrast and 3:1 control borders in both light and dark modes.
- Use native `<button>` and `<a href>` elements, visible `:focus-visible` rings, and `100dvh` sizing on mobile.
- Skip decorative side stripes, neon glow effects, and heading emoji clutter.
- Include empty, loading, and error states for every data view.

## Code comments

- Leave short one-line comments only for constraints, business rules, or security invariants the code does not already show.
- Remove banner separators, obvious line narration, and decorative emojis from comments.
