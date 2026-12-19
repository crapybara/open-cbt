# OpenCBT

OpenCBT is a self-hosted computer-based testing and study platform built on pure Node.js 22+ with built-in SQLite (`node:sqlite`). Markdown files are the source of truth; Node serves the tabbed study suites and progress analytics dashboard directly with zero build step, and SQLite stores completed sessions and exam tags. It has no user accounts, external AI dependency, or runtime network requirements.

## Run locally

Use Node.js 22.12 or newer.

```sh
npm install
npm start
```

For development auto-reload, run `npm run dev`. Open `http://localhost:4321` and upload a `.md` or `.json` file to begin. The default persistent data directory is `./data`; set `STUDY_DATA_DIR` to store it elsewhere.

Run `npm test` to execute the parser, scoring, storage, dashboard filtering, and HTTP integration tests using Node's native test runner.

## Markdown format

Sample banks are provided in [`examples/computer-networks.md`](examples/computer-networks.md) and [`examples/networking-flashcards.md`](examples/networking-flashcards.md), and the parser rules are in [`src/markdown.js`](src/markdown.js).

CBT and Rapid Quiz use the same question bank. A question uses a level-two heading, options labelled `A.`, `B.`, and so on, one `Answer:` line, and an optional `Explanation:` paragraph. Flashcard headings are the fronts; the content up to the next level-two heading is each back. Both formats require YAML frontmatter with `title` and `type`. Optional question IDs use `{#stable-id}` at the end of a heading. The parser reports malformed metadata, missing answers, invalid option keys, and duplicate IDs with a filename in the library and a line number during upload.

JSON imports use a `questions` array or a `cards` array. Each question needs options and a correct answer letter. A missing or invalid answer stops the import. Each card needs a front and back. The server converts JSON to Markdown before validation and saving. Uploaded files and their Markdown representation must both fit within 2 MiB.

Raw HTML is escaped in all study and dashboard views. Markdown is never executed as HTML; questions and answers are rendered safely as text with line breaks preserved.

## Persistent storage and backups

The application stores data under `STUDY_DATA_DIR`:

```text
data/
  app.db
  content/
    question-banks/
    flashcards/
```

OpenCBT checks the project root for loose study Markdown files once when storage first opens. For changes while the server is running, upload files through the app or place them in the appropriate content directory. The library checks file metadata on each visit and caches up to 512 small summaries. Study pages and scoring always read the current file.

Markdown files can be backed up independently from `app.db`. To make a consistent full backup, stop the app, copy the entire `data/` directory, then start it again. To back up only study content, copy `data/content/`. Restore by placing the files back in the same structure.

## Self-host with Docker Compose

```sh
docker compose up -d --build
```

The compose file binds the service to `127.0.0.1:4321` and mounts `./data` as persistent storage. Put it behind a private VPN or an authenticated reverse proxy if remote access is needed. Do not expose the unauthenticated file-management endpoints directly to the public internet.

To back up:

```sh
docker compose stop
cp -a data "data-backup-$(date +%F)"
docker compose start
```

Uploaded files are validated before an atomic replacement. A failed upload leaves the previous version intact. Removing a collection deletes its Markdown file and current exam tag while preserving past attempts in SQLite.

## Study modes & progress dashboard

- **Progress Dashboard:** view all-time metrics, breakdown bar, exam-tag and collection summaries, session history, and frequently missed items in pages of 20. Filter stats and history by exam tag or collection, delete individual sessions or clear filtered/all history, and click **Practice item** to drill any still-existing question or card.
- **CBT Test:** choose a question count, session timer, optional 3-second prep countdown, question randomization, and option shuffling. Navigate with the palette, mark items for review, submit manually or on timeout, and review answers or mistakes afterward.
- **Rapid Quiz:** practice from any CBT bank with instant feedback and explanations after each answer.
- **Flashcards:** reveal answers, navigate with buttons or arrow keys (`Space` to flip), shuffle the deck, rate recall, and click **Finish & save** to record progress.

Search any library by title, filename, or exam tag. Use **Get AI prompt** to copy a self-contained formatting prompt for CBT, Flashcards, or Rapid Quiz—OpenCBT never sends AI requests itself.
