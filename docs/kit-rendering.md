# Hidden Kit replies

Task on-9, December 10, 2026: the seven-day UX records contained 16 failed render flags among 142 views. All 16 had zero recorded exceptions; most included the expected Kit component names. The flag came from testing child pixel height at iframe load, when another exchange could already have hidden the frame.

Four corresponding replies from chat history were replayed unchanged at 390px and 900px, visible at load and hidden until reveal. All 16 replays produced content without exceptions. Hidden loads alone emitted the failed flag. One board also retained three phone columns after reveal at 900px, instead of six.

The renderer now waits for measurable layout before reporting a render or height, retries fitting after reveal, and recomputes board columns on width changes and after closing detail. Resize observer callbacks schedule layout changes for the next animation frame. Actual script exceptions still report failure even when an error card is visible.

Regression coverage:

- `node --test test/kit-render-lifecycle.test.mjs`: hidden and zero-width frames, loading, real errors, empty views, and exactly one render event.
- `npm run ui:verify -- kit-history-hidden kit-board-hidden kit-board-resize kit-board-open-resize kit-fold-hidden kit-error-render`: real reply markup, hidden/revealed sizing, responsive boards, delayed folding, and real error handling at phone and wide sizes.
- `test/fixtures/kit-render-replies.mjs` preserves the technical Dec 8 reply associated with three failed flags. The second fixture keeps the Dec 10 board structure with synthetic text.

The standalone `scripts/render-kit.mjs` now imports the candidate worktree's Kit instead of the main checkout. Render fixtures declare UTF-8 so their screenshots preserve symbols; the standalone harness also freezes entrance animations for immediate captures.
