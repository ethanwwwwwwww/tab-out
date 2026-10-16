# Tab Out

**Keep tabs on your tabs.**

Tab Out is a Chrome extension that replaces your new tab page with a dashboard of everything you have open. Tabs are grouped by domain, with homepages (Gmail, X, LinkedIn, etc.) pulled into their own group. Close tabs with a satisfying swoosh + confetti.

No server. No account. No external API calls. Just a Chrome extension.

---

## Install with a coding agent

Send your coding agent (Claude Code, Codex, etc.) this repo and say **"install this"**:

```
https://github.com/zarazhangrui/tab-out
```

The agent will walk you through it. Takes about 1 minute.

---

## Features

**See everything**
- **All your tabs at a glance** on a masonry grid, grouped by domain
- **Homepages group** pulls Gmail inbox, X home, YouTube, LinkedIn, GitHub homepages into one card
- **Papers group** collects arXiv, alphaXiv, Hugging Face Papers, OpenReview and friends
- **Other sites** folds single-tab domains into one card so the grid stays compact
- **Group by topic** with Chrome's on-device Gemini Nano: tabs about the same subject land together, whatever the site (nothing leaves your machine)
- **Readable titles**: GitHub shows `owner/repo` + description, papers show their title + arXiv id
- **Idle tags** show how many days since you last looked at a tab

**Find anything**
- **Search palette** (`⌘K`, `Ctrl+K` or `/`): jump to any tab, or close it with `⌘⌫`
- Searches also find **saved**, **parked** and **recently closed** tabs
- **`>` commands** run any action from the keyboard
- **Search from any tab** with `⌘⇧K` / `Ctrl+Shift+K` (change it at `chrome://extensions/shortcuts`)

**Tidy up**
- **Close tabs with style** with swoosh sound + confetti, and **Undo** for every close
- **Duplicates**: per card, or **close all extras** across every window in one click
- **Move a card to a new window**, or **organize all cards into native Chrome tab groups**
- **Sleep** a card or every tab to free memory; **auto-sleep** idle tabs in the background
- **Park a card** (save + close) and reopen it later as its own window
- **Park everything** at the end of the day and restore every window tomorrow
- **Copy a card's links as Markdown**
- **Save for later** bookmarks single tabs to a checklist
- Optionally **switch to an already-open tab** instead of opening a duplicate

**Make it yours**
- **Settings**: light / dark / system theme, idle threshold, auto-sleep, layout, sound and confetti
- **100% local**: your data never leaves your machine
- **Pure Chrome extension**: no server, no build step, nothing to install beyond loading the extension

---

## Manual Setup

**1. Clone the repo**

```bash
git clone https://github.com/zarazhangrui/tab-out.git
```

**2. Load the Chrome extension**

1. Open Chrome and go to `chrome://extensions`
2. Enable **Developer mode** (top-right toggle)
3. Click **Load unpacked**
4. Navigate to the `extension/` folder inside the cloned repo and select it

**3. Open a new tab**

You'll see Tab Out.

---

## How it works

```
You open a new tab
  -> Tab Out shows your open tabs grouped by domain (or by topic)
  -> ⌘K to find any tab; > to run a command
  -> Close, sleep, park or regroup what you're done with
  -> Undo if you change your mind
```

Everything runs inside the Chrome extension. No external server, no API calls, no data sent anywhere. Saved tabs, parked groups and settings are stored in `chrome.storage.local`. Topic grouping uses Chrome's built-in Gemini Nano (Prompt API), which runs on-device; it needs Chrome 138+ and [supported hardware](https://developer.chrome.com/docs/ai/prompt-api).

### Permissions

| Permission | Used for |
|------|-----|
| `tabs` | Reading, switching, moving and closing tabs |
| `storage` | Saved tabs, parked groups, settings |
| `favicon` | Showing site icons |
| `sessions` | Undo and "recently closed" search |
| `tabGroups` | Organizing cards into Chrome tab groups |
| `alarms` | Checking for idle tabs to auto-sleep |

---

## Tech stack

| What | How |
|------|-----|
| Extension | Chrome Manifest V3 |
| Storage | chrome.storage.local |
| Sound | Web Audio API (synthesized, no files) |
| Animations | CSS transitions + JS confetti particles |
| Topics | Chrome Prompt API (Gemini Nano, on-device) |
| Tests | Playwright + `node:test` (dev only) |

---

## Development

The extension in `extension/` has no build step and no dependencies: edit, then reload it in `chrome://extensions`.

The dashboard code lives in `extension/js/`, as classic scripts that share one scope and load in order (`core → tabs → topics → saved → ui → titles → render → overlays → events`). `background.js` is the service worker (badge, search shortcut, auto-sleep, duplicate switching); it shares `js/defaults.js` with the page.

End-to-end tests load the real extension into Chromium:

```bash
npm install
npx playwright install chromium   # first time only
npm test
```

---

## License

MIT

---

Built by [Zara](https://x.com/zarazhangrui)
