# CRMSN site

Static site for CRMSN. No build step. **The sketchbook:** music you can draw on, and it draws back.
A hand-drawn notebook (every line wobbles through SVG filters) with the player, the song lists and a
"drawing machine" where the music draws itself in a choice of pens (`viz/` + `beats/`). Sumi, the 3D
VRoid dancer drawn in pencil, dances to whatever's on; grab her and put her anywhere.

- `index.html`: the cover, the pages, the drawing machine, Sumi's spot.
- `sketch.js`: the player, the music data and the drawing machine. `sketch.css`: the notebook.
- `sumi.js` (ES module, three.js + three-vrm from jsDelivr): Sumi (`sumi/sumi.vrm`) and her dance engine.

Every earlier design is kept as a complete, working copy in `versions/`; `versions/HOW-TO-OPEN.txt`
explains how to view them on localhost. (`archive/` holds the older partial snapshots and their notes.)
`links.html` (links plus the SoundCloud embed) is hidden for now: it is git-ignored and kept locally only.

`index.html` links its CSS/JS with a `?v=…` tag; bump that number whenever you change `sketch.css`,
`sketch.js` or `sumi.js`, otherwise visitors' browsers can keep the old copies cached for a while
after a deploy (GitHub Pages serves everything with a 10-minute cache).

## Publish it on GitHub Pages (free)

GitHub's free plan only serves Pages sites from a **public** repository, so this repo
should be public. That's fine — it only contains site code (HTML/CSS/JS), nothing private.

1. Create a new repo on GitHub named exactly `yourusername.github.io` (replace
   `yourusername` with your actual GitHub username — this exact naming is what makes it
   your personal site instead of a project subpage).
2. Push these files to the root of that repo's `main` branch.
3. In the repo, go to **Settings → Pages** and confirm the source is the `main` branch, root folder.
4. Your site goes live at `https://yourusername.github.io` within a minute or two.

## Discography (full-quality files)

Song files live in `music/<artist>/…`, which is **git-ignored** — they never enter this public
repo's history. `discog.py` publishes them as assets on the repo's `discography` GitHub Release
(free, up to 2 GB per file) and the site's player streams them from there. `tracks.json` is the
small committed manifest the player reads: it carries the *display title*, while the original
file name is shown as a small detail for whatever's playing.

```
music/
  crmsn/…            # one top-level folder per artist/alias
  crmsn/bandcamp/…   # a Bandcamp release: its own playlist, titles parsed from the download names
  hush witch/…
  spotlife/…
```

Each folder is mapped to a SoundCloud profile in `tracks.json` → `"sources"`. Then:

```
python3 discog.py match            # pull titles from SoundCloud, match them to the local files
python3 discog.py status           # see what matched / needs review
python3 discog.py upload --push    # upload new files to the release, build viz data, commit, push
python3 discog.py viz [--force]    # (re)build visualizer data on its own
python3 discog.py beats [--force]  # (re)build the beat maps Sumi dances to
```

- **Matching** is by track length (SoundCloud's duration vs the local file's), with the filename
  as a tie-breaker. Confident matches get the SoundCloud title; ambiguous ones are flagged
  `needs_review` with the candidates listed; files with no match keep a cleaned-up filename as
  their title. Edit `title` in `tracks.json` by hand any time — re-running never overwrites a
  matched or edited title (delete the entry's `soundcloud` key to force a re-match).
- **Private SoundCloud tracks** are invisible to the public API. Give the script your session's
  OAuth token (soundcloud.com → DevTools → Application → Cookies → `oauth_token`) via
  `--token`, `SC_OAUTH_TOKEN`, or a git-ignored `.sc_token` file.
- **Bandcamp releases** (`music/<artist>/bandcamp/…`) are never matched against SoundCloud. Bandcamp's
  download names (`「artist」 - 「album」 - 01 「title」.wav`) are parsed into `title` / `album` / `track`;
  the player shows the folder as one playlist, last for that artist, with a separator row per album and numbering restarting at each; release lists sit after every artist's lists.
  Bandcamp's newer `Artist - Album - 01 01 Title.wav` names are handled too (a title's own leading number is dropped, and a `-` standing in for `:` in the album name is put back).
- Identical files that appear in two folders are uploaded once (`duplicate_of` marks the copy).
- Upload skips files already on the release and checkpoints after every file, so it can be
  interrupted and resumed. To replace a file: `gh release delete-asset discography <asset>`,
  then re-run upload.
- Anything the site can play, a visitor can download — that's true of every audio host.

The player shows one list per artist, split into **public** and **private** when an artist has both —
decided by the folder a file sits in (`…/soundcloud_private/…` vs `…/soundcloud_public/…`), falling
back to what SoundCloud reported; a `bandcamp/` folder is a third list of its own. Each list shows 7 rows and scrolls for the rest. The player's shuffle
button has an **All / List** switch attached: next/previous and auto-advance (shuffled or not) either roam
every playlist or stay inside the playlist of the song that's playing.

Right-click a song (or press the menu key / Shift+F10 on it) for **play now / play next / add to queue**.
Queued songs show under the player as "up next" and get a small tag in their list; next and auto-advance
take from the queue first, then carry on in order or shuffled. The queue isn't saved between visits.

### Visualizer and beat maps

GitHub's release host sends no CORS headers, so a browser can't analyse the streamed audio itself;
instead `discog.py viz` decodes each file locally (`afconvert` + numpy) and writes a small
`viz/<file>.bin` (24 log-spaced bands + tone + level at 16 fps, ~40 KB/min) that the page syncs to
the playback position. The drawing machine, the waveform and the colour all read it.

`discog.py beats` writes `beats/<file>.json` the same way: the song's tempo, its beat grid and which beat
starts the bar (plus rough kick / snare times, currently unused). Sumi's dance is timed from it, so she
stays on the beat however the song is played or seeked. `upload` builds both automatically.
