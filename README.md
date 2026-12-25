# workout-google-sheets

A TypeScript project using Bun runtime to extract workout data from Google Sheets and create structured Notion pages.

## Setup

1. Install dependencies:
```bash
bun install
```

2. Set up Google API credentials:
   - Go to [Google Cloud Console](https://console.cloud.google.com/)
   - Create a new project or select existing one
   - Enable Google Sheets API and Google Drive API
   - Create OAuth 2.0 credentials (Desktop application)
   - Download credentials and save as `credentials.json` in project root

3. Set up Notion integration:
   - Go to [Notion Integrations](https://www.notion.so/my-integrations)
   - Create a new integration and get the token
   - Share your parent page with the integration
   - Copy `config.example.json` to `config.json` and add your token and parent page ID

4. Optional for `post-workout` image rehosting: set up a public Cloudflare R2 bucket behind a custom domain and add the `r2` credentials/settings to `config.json`

5. Run the CLI:
```bash
./wgs --help
```

For an idempotent local setup, run `./scripts/setup.sh`. To provision or connect the shared Cloudflare D1 workout-history cache, export `CLOUDFLARE_API_TOKEN` and run `./scripts/setup.sh --with-d1`. See [D1 workout history sync](docs/d1-workout-history.md) for multi-computer setup and sync instructions.

## CLI Usage

The `wgs` CLI provides commands for syncing workouts between Google Sheets and Notion.

### Check For New Week
Check whether a new week appears to have been added in the sheet:
```bash
./wgs check-for-new-week
./wgs check-for-new-week --json
./wgs check-for-new-week --latest-range B2:E2 --previous-range B3:E3
```

Detection logic:
- Latest range (default `B2:E2`) must contain at least one filled cell
- Previous range (default `B3:E3`) must have fill + note in every cell

### Create Week
Create a weekly workout plan in Notion from a range of cells in Google Sheets:
```bash
./wgs create-week --cell-range B2:E5
./wgs create-week --sheet-owner user@gmail.com --sheet-title "My Workouts" --cell-range B2:E5
./wgs create-week --dry-run  # Output parsed data without creating Notion page
```

### Create Day
Create a single daily workout entry in Notion from one Google Sheets cell:
```bash
./wgs create-day --day 1
./wgs create-day --day 4
./wgs create-day --session-cell B2
./wgs create-day --combine=B2,C3
./wgs create-day --sheet-owner user@gmail.com --sheet-title "My Workouts" --session-cell B2
./wgs create-day --dry-run  # Output parsed data without creating Notion page
```

Use `--combine` to create one Notion page from multiple cells. Cells are fetched and parsed in the order provided, so `--combine=B2,C3` places B2 content first and C3 content immediately after it.

Day mapping for `--day`:
- `1` -> `B2`
- `2` -> `C2`
- `3` -> `D2`
- `4` -> `E2`

### Get Workout
Get a completed workout result from Notion by date as markdown:
```bash
./wgs get-workout 2026-01-27
./wgs get-workout result 2026-01-27
./wgs get-workout 1/27/2026
```

The result command looks for a nested Notion page with the normalized date title, such as `1/27/2026`, and prints standalone markdown to stdout. The date-only form is kept as a shortcut for `get-workout result`.

Get an original workout plan from Google Sheets:
```bash
./wgs get-workout plan --day 1
./wgs get-workout plan --session-cell B2
./wgs get-workout plan --combine=B2,C3
```

Plan commands read the original sheet cell text and print it without creating a Notion page.

### Get Workouts
Get completed workout results from Notion for a date range as markdown:
```bash
./wgs get-workouts --start 2026-01-26 --end 2026-02-01
./wgs get-workouts results --start 2026-01-26 --end 2026-02-01
./wgs get-workouts --week-of 2026-01-27
./wgs get-workouts --month 2026-01
```

The results command lists dated nested Notion pages once, filters them by the requested range, sorts them by date, and prints one markdown document. `--week-of` uses a Monday-to-Sunday calendar week. The selector-less form is kept as a shortcut for `get-workouts results`.

List only the dates of the latest completed workouts, newest first:
```bash
./wgs get-workout-dates --limit 4
```

This command lists the nested Notion pages once and does not fetch or render their workout content. It prints one date per line for easy use in scripts.

These commands and `check-unposted-workouts` save the older part of the Notion page list for up to a day and read only the newest part live. Workout content is always read live. If you renamed, deleted or inserted an older workout page, add `--refresh` to read the full list again:
```bash
./wgs get-workouts --month 2025-03 --refresh
```

Get original workout plans from a Google Sheets range:
```bash
./wgs get-workouts plans --cell-range B2:E2
```

### Check for Unposted Workouts

Run from the repository root with the configured Google and Notion credentials:

```bash
bun run check-unposted-workouts --json
./wgs check-unposted-workouts --week-of 2026-11-16 --cell-range B3:E3 --json
```

The workout week is the top plan row (`B2:E2` on the first tab, labeled in A2). By default the checker compares the latest four dated Notion workouts with that row regardless of calendar boundaries. Unmatched pages are ignored because they may belong to the preceding row. JSON includes `workoutWeek` and `checkedDates`. For a historical calendar week, use `--week-of` with the corresponding sheet row; this also reports unmatched pages and includes `weekStart` and `weekEnd`. You can qualify the range with a tab name, for example `"'Client Sheet 2026'!B2:E2"`.

The checker matches each dated Notion page to a sheet cell by its workout prescription. It flags a potential candidate when each matched movement has extra text that looks like notes and the cell has no comment thread matching the workout. Pages with missing notes or uncertain cell matches appear in `needsReview`. The check reads native cell comment threads and their replies. It uses the existing read-only Google OAuth scopes, and the signed-in account needs permission to view comments on the sheet.

For a daily Codex task, use the entries in `candidates` to send Joseph the Notion dates, links, and suggested cells. Each includes `notionPageTitle`, `notionUrl`, and `cell`. An empty `candidates` array means there is no confirmation request for that run. Candidates can recur until a matching comment appears. A failed check exits nonzero.

Keep the scheduled run read-only. Wait for Joseph to confirm that the notes are complete and identify which workout to post with its target cell and highlight color. Use `wgs-post-workout-comments` in the follow-up conversation to verify the notes and cell before posting.

### Post Workout
Post workout notes from a Notion page back to Google Sheets as cell comments:
```bash
./wgs post-workout --session-cell B2 --notion-page "1/27/2026"
./wgs post-workout --notion-page "1/27/2026" --text
./wgs post-workout --notion-page "1/27/2026" --text --sheets-chunked  # Split output into <= 2048-char chunks
./wgs post-workout --notion-page "1/27/2026" --sheets-chunked --copy  # Copy each raw chunk to clipboard history
```

If the page contains Notion-hosted image blocks and `r2` is configured, `post-workout` uploads those images to your public R2 bucket and inlines `Image: <public-url>` lines in the generated text.

### Workout History and Reference Resolution

Build or refresh a local history index of dated Notion workout pages:

```bash
./wgs history sync
./wgs history sync --json
```

The first sync fetches page content for a newest-first rolling window of 48 dated workouts: 12 weeks at four sessions per week. Later syncs compare Notion edit timestamps and fetch only new or changed pages. Use `--limit <count>` to change the window. The index defaults to `~/.codex/state/workout-google-sheets/history.sqlite`; use `--state <path>` to select another database.

Reconcile that local cache with the shared Cloudflare D1 copy before resolving references on another computer:

```bash
./wgs history cloud sync
./wgs history cloud sync --json
```

The sync is bidirectional, uses Notion edit timestamps plus content hashes for conflict detection, and retains the same 48-workout window in both places. Setup and new-computer instructions are in [docs/d1-workout-history.md](docs/d1-workout-history.md).

Preview workout instructions that reference results from earlier weeks:

```bash
./wgs resolve-references --date 2026-08-28
./wgs resolve-references --date today --json
```

Resolution is a dry run by default and reads only the local index. The preview includes the exact replacement, source page, source text, confidence, and a deterministic plan hash. The initial production rule resolves Bike Erg, Row, and Ski Erg instructions based on the latest preceding seven-minute pace for that modality.

After reviewing a preview, apply that exact plan with its hash:

```bash
./wgs resolve-references --date 2026-08-28 --apply --plan-hash <reviewed-hash>
```

Apply mode rechecks the live Notion page and every target block before writing, then reads the page back to verify all replacements. It stops for manual review if the page changed or an update cannot be verified.

### Global Options
The `--sheet-owner` and `--sheet-title` options can be set as defaults in `config.json` to avoid repeating them.

## Features

- OAuth authentication with Google Sheets API
- Secure token storage (ignored by git)
- Search sheets by owner email and title
- Extract and parse workout data from cell ranges
- Automatic parsing of workout sections (A., B2., etc.)
- Create structured Notion pages with bullet points
- Embed YouTube videos found in workout data
- Built with TypeScript and Bun runtime

## Data Format

The parser expects workout data in this format:
```
A. Warm-up
5 minutes light cardio
Dynamic stretching
https://youtube.com/watch?v=example

B1. Upper Body
Push-ups: 3 sets of 10
Pull-ups: 3 sets of 5

B2. Lower Body
Squats: 3 sets of 15
Lunges: 3 sets of 10 each leg
```

## Rep Max (RM) Resolution

The CLI can automatically resolve percentage-based weight references to actual weights based on your stored rep maxes.

### Configuration

Add a `repMaxes` array to your `config.json`:

```json
{
  "repMaxes": [
    { "exercise": "squat", "weight": 315, "aliases": ["back squat", "barbell squat"] },
    { "exercise": "bench press", "weight": 225, "aliases": ["bench"] },
    { "exercise": "deadlift", "weight": 405 }
  ],
  "defaultUnit": "lbs"
}
```

### Supported Patterns

The resolver recognizes these percentage patterns:

- `@75% 1RM` / `@75%1RM` / `@ 75% 1RM` - Uses exercise from section context
- `@80% squat` / `@75% bench press` - Explicit exercise name
- `75% of 1RM` - Uses exercise from section context
- `80% of squat` - Explicit exercise name

### Example

Before (in Google Sheets):
```
C. Back Squat: 4 x 6 @ 80% 1RM, rest 2 min
```

After (in Notion):
```
C. Back Squat: 4 x 6 @ 80% 1RM (252 lbs), rest 2 min
```

The resolver:
1. Extracts the exercise name from the section header ("Back Squat")
2. Matches it against your `repMaxes` config (finds "squat" with aliases)
3. Calculates 80% of 315 lbs = 252 lbs
4. Appends the calculated weight in parentheses (preserving the original percentage)

### Matching Logic

- Exact matches are preferred over partial matches
- Longer matches are preferred (e.g., "clean grip rdl" > "rdl" > "dl")
- Aliases are checked alongside canonical exercise names
- If no match is found, the original text is preserved

## Files

- `wgs` - CLI entry point (run from repo root)
- `src/cli.ts` - CLI command definitions
- `src/commands/` - Individual command implementations
- `src/auth.ts` - Google OAuth authentication
- `src/sheets.ts` - Google Sheets API client
- `src/notion.ts` - Notion API client and page creation
- `src/parser.ts` - Workout data parser with section detection
- `src/rm-resolver.ts` - Rep max percentage resolution
- `config.json` - Notion configuration (create from example)
- `credentials.json` - Google API credentials (create from example)
