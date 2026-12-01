# deck-browser

Adds a Files pane to the terminal that shows HTML decks and reports as slide images, so you can read a page Claude built without leaving the session.

- `/files [path]` opens the pane at a folder or file. `/view <path>` shows one HTML file.
- Claude can call the `show_html` tool to put a page it just wrote in front of you.
- Follow mode opens each HTML file Claude writes and refreshes it after edits. Files Claude touched are marked in the folder list.
- Decks are shown slide by slide, other pages as full-page strips. Press `m` to switch mode, `r` to reload, `b` to go back, `u` to go up, `o` to open on your computer and `d` to show in Finder.
- File paths in Claude's replies become links that open in the pane. Paths inside code are left alone. When another mod draws the reply itself (reply-colors, readable-output, quote-reply), its drawing is kept and the paths are not made clickable.
- A "Files" button sits above the prompt to open and close the pane.

## Install

```
/plugin install deck-browser --marketplace roystonlmq/claude-mods
```

## Requirements

Rendering runs `scripts/render_deck.py` with [uv](https://docs.astral.sh/uv/) and Playwright (`uv run --with playwright`). Playwright's Chromium needs to be installed once: `uvx playwright install chromium`. Image display needs a terminal that can show images.

## Check

```
claude plugin test deck-browser
```
