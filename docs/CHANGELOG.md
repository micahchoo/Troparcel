# Troparcel Changelog

## Unreleased

- When Tropy refuses to import an item with the regions on it, the item now comes
  without them, and the regions come later, one by one.

## v7.5.0 (2026-12-30) — Regions come with their photos

Members with 7.0.1 and later can share one room.

- Fixed: when Tropy crashed just as a colleague's move of a region arrived, that
  region did not follow its author any more: later moves, and its deletion, did not
  reach you.
- When you join a room that shares photos, the regions (selections) your colleagues
  drew come in together with the photos. Before, Tropy read the whole photo again for
  each region, about a third of a second each: 300 regions took a minute and a half,
  and the notes on them waited. Now they are there in a second or two, and the notes
  a few seconds later. Regions on a PDF or a TIFF that you had not looked at yet did
  not come at all in Tropy 1.17; they do now. The first time you look at a photo, the
  small pictures of its regions are grey boxes for some seconds, while Tropy makes them.
  If one item has more than 1,500 regions, the rest still come one by one.
- Fixed for the beta of Tropy 1.18: items that arrived in a room that shares photos
  were in the project, but not in the list, until you chose another view.
- If you share much text, such as machine-read transcriptions or long notes, each of
  your edits stopped Tropy for a moment, however small the edit: 0.2 s with 100 pages
  of 200 kB, about 1 s with 1,000 pages. Troparcel now writes your file a piece at a
  time, and goes through the rest of it only when the file is due.
- Fixed: when Tropy crashed just as a colleague's deletion of the newest note or
  region arrived, Troparcel took your project for one put back from a backup. What you
  deleted yourself before the next round then came back.
- Fixed: while you looked at the items with a tag, or at a list, an item that a
  colleague's change brought there, or took away, was not shown so until you chose
  the tag or the list again.
- Fixed: while a colleague's notes arrived in a `.tpy` project on a slow disk, a change
  of your own could be lost with the error "database is locked", or Tropy 1.17 closed
  the project. Both had to wait for Troparcel, and Tropy gives up after 5 s. Troparcel
  now leaves the database alone for a moment after each second of writing. Work
  takes a little longer to arrive in a `.tpy` project for that; a `.tropy` project is
  as quick as before.

### Known limits

- The gaps come between Tropy's steps, not inside one. On a slow disk, many items
  that arrive at once, or one item with hundreds of photos, can still hold a `.tpy`
  project for more than 5 s. Then a change of your own can fail, or Tropy 1.17
  closes the project.
- If you delete the newest thing in a project yourself, and Tropy crashes before
  the next save, it comes back.
- A project with about 160 MB of transcriptions or more never finishes its first sync.
- In Tropy 1.17, a region that a colleague draws later on a PDF or TIFF waits until
  you have looked at that photo.
- The limits of 7.4.1 below stay.

## v7.4.1 (2026-12-29) — Tropy closes while regions arrive

Members with 7.0.1 and later can share one room.

- Fixed: when you closed Tropy 1.17 while a colleague's regions arrived, the window
  nearly always stayed open for ever. That is a fault of Tropy when it closes while
  it makes a region, a transcription and some other things. Troparcel now lets that
  one thing end first. For a region this takes a part of a second, and longer on
  very large photos. The next start brings the rest.

### Known limits

- Opening another project while a region is made still shows Tropy's "Unhandled
  Error" once. The other project opens, and nothing is lost.
- The limits of 7.4.0 below stay, except that Tropy does not close.

## v7.4.0 (2026-12-29) — Your work goes out while regions arrive

Members with 7.0.1 and later can share one room.

- While Tropy makes a colleague's regions, your own edits no longer wait for all of
  them, and neither does a colleague's next note. Troparcel now stops about every
  2 seconds to send and receive what came meanwhile, and then goes on. Its page
  says how much is still to come.

### Known limits

- Tropy 1.17.3 does not close while it makes a region, with or without Troparcel.
  While many regions arrive, wait until Troparcel's page says no more are to come.
  After a forced stop, the next start brings the rest.
- The limits of 7.3.0 below stay, except that your own edits wait for regions.

## v7.3.0 (2026-12-29) — Notes before regions

Members with 7.0.1 and later can share one room.

- When a colleague's work arrives, everything else now comes before new regions
  (selections). For each region Tropy reads the whole photo again, which takes a
  part of a second. Notes and tags used to wait for all of them.
- Fixed: when Tropy was killed while a colleague's regions arrived, a transcription
  on a region could be there twice after the next start, the second one as your own.
- When you open another project in the same window, what your colleagues shared
  in it is there as soon as Tropy has loaded it. Before, it came about 2 seconds
  later.
- Large scans no longer make Tropy stand still while Troparcel encrypts or
  checks them. In a private room, sending or receiving a photo of 300 MB stopped
  Tropy for about half a second; now for a few hundredths of a second at most.
  Tropy itself still stops for a moment when it takes in a photo that large.

### Known limits

- While Tropy makes a colleague's regions, your own edits wait to be sent. With 60
  regions on large photos, a note went out after 19 seconds.
- If two people already have the same notes, and the shared file reaches one of
  them late, that person can get each note twice.
- The limits of 7.2.0 below stay.

## v7.2.0 (2026-12-29) — Shorter stops in large projects

Members with 7.0.1 and later can share one room.

- In a large project, an edit, or a colleague's change that arrives, stops Tropy
  for less long: Troparcel looks only at what changed, not at the whole project.
  It looks at the whole project at every start, when you click "Share now" or
  "Receive now", and, in small steps, at moments when nothing happens in Tropy.
- Closing Tropy no longer waits for ever for a drive that stopped answering while
  Troparcel read or wrote there. After 10 s it closes, and the next start shares
  the rest.

### Known limits

- A change of Troparcel's settings while the shared drive is dead still waits for
  the drive.
- "Share now" just after an edit takes about 0.02 seconds longer than before in a
  project of 10,000 items.
- The other limits of 7.1.1 and 7.1.0 below stay, except closing with a dead drive
  and the stops of a large project.

## v7.1.1 (2026-12-29) — Regrouped twice in a row

Members with 7.0.1, 7.1.0 and 7.1.1 can share one room.

- Fixed: when you merged or split an item, and did so again before your file was
  written, a tag you took off could come back for everyone, and a title could go to
  the wrong part. 7.0.1 did this only while a large file waited for its turn.

### Known limits

- What 7.0.1 or 7.1.0 already put on the wrong part stays there.
- A project put back from a backup, or without its record, that is regrouped during
  its very first write can still end with a title Tropy shows instead of the group's.
- The limits of 7.1.0 below stay.

## v7.1.0 (2026-12-29) — Work arrives sooner

Members with 7.0.1 and 7.1.0 can share one room.

- Fixed: while Tropy's window was minimised, what a colleague shared took up to a
  minute to arrive. It now takes a few seconds at most, as with the window open.
  This was a known limit of 7.0.1.
- What a colleague shared shows at once, where the folder tells Troparcel that a
  file came in. On Windows, and on most network drives, it still takes up to 5
  seconds.
- One tag, field, region or deletion reaches the shared folder in under a second in
  projects up to some thousand items; before, it took 2. Typing, new items, and
  many changes one after the other wait for a pause of 2 seconds, as before.
- Fixed: when your file was too large to be written again at once, your next edit
  went out up to 5 seconds later than it could.
- On a slow network drive, Tropy no longer stands still when a project opens, or
  when you or a colleague changed something, while Troparcel waits for the drive.
  A drive that stops answering in the middle of this still holds up closing.
- Tags, list entries, notes and transcriptions that a colleague removes from many
  items go together. Other changes no longer wait for them.
- Photos added to shared items no longer make Tropy hang in a large project, and
  a new member gets an item together with what was added to it.
- Photos travel faster to and from a drive that answers late, such as a network
  drive: fewer questions for each photo, and two photos at once while each is quick.
- While an item of hundreds of photos arrives in a project room, your notes are
  still shared, and Tropy closes at once. Before, both waited for its last photo.
- Fixed: a photo that was cut short in the shared folder stayed so, and whoever
  waited for it never got the item. Its owner's Tropy now puts it right. This was
  a known limit of 7.0.0; it remains for damage that keeps the size of the file.
- Publishing as IIIF again, straight to a network drive, no longer stops Tropy
  while it looks for each image that is already there.

### Known limits

- A drive that stops answering in the middle of a round holds up closing Tropy
  until it answers.
- The limits of 7.0.1 and 7.0.0 below stay, except those on a minimised window and
  on a photo that was cut short.

## v7.0.1 (2026-12-29) — Split and merged items

Everyone in a group should update: on a computer that still has 7.0.0, titles and
tags of split and merged items still land on the wrong part. The room stays the
same.

- Fixed: Tropy stopped for seconds when a colleague put a tag you already have on
  thousands of items. This was a known limit of 7.0.0.
- Fixed: a tag or list you took an item off, while a colleague had just put it
  on again, stayed off for you alone until something else changed. This was a
  known limit of 7.0.0.
- Fixed: after one of you split or merged a shared item, titles, tags and lists
  landed on the wrong part, for everyone. While you group the photos differently,
  they now stay with each of you, and the setup page names the item and the
  person. When you both group them alike again, sharing goes on. Notes travel all
  the time. This was a known limit of 7.0.0.

### Known limits

- What 7.0.0 already put on the wrong part stays there.
- When a colleague splits an item, you give the whole another title and then
  split it too, Troparcel asks about each part that nobody edited. For a PDF of
  300 pages that can be 299 questions. docs/CONFLICTS.md lists the rarer cases of
  split and merged items.
- When a project is put back from a backup, and Troparcel's own record in
  `~/.troparcel/rooms` is lost too, a tag that was removed since comes back, for
  everyone.
- An edit you make in the last two seconds before you quit Tropy goes out when
  you open the project again.
- While Tropy is minimised, a colleague's work can take up to a minute to arrive.
- The limits of 7.0.0 below stay, except those on split and merged items, on a tag
  taken off just as a colleague puts it back, and on a tag that arrives on
  thousands of items.

## v7.0.0 (2026-12-29) — No server: a folder you share is the room

- **No more server.** A room is always a folder the group already syncs. Each
  member writes one file and reads the others'. Rooms written by 6.1
  or older are not read: start a new one, everyone on the same version. Nothing
  in anyone's Tropy project is lost.
- Gone with the server and its engine: who is online, `@name` tags, the received
  list and struck-through notes. A note its author deletes is removed.
- **Private rooms in a shared folder**, encrypted on each computer, photos too.
  File names show nothing either.
- **Every member's file is signed.** Nobody can write as someone else, a name
  belongs to its first user, and an old copy of a file coming back changes
  nothing.
- Fixed: when many fields arrived at once, Tropy could fail to save some of them.
  Your old values then went out as your own edits and replaced your colleagues'
  newer ones, for everyone. A field now counts as received only once it is
  saved, and one that could not be saved is tried again.
- Fixed: when Tropy's database could not delete a note that its author had deleted
  or changed, the old note came back when the project was opened again, and
  stayed. It is now tried again until it is gone.
- Fixed: when you opened another project while your colleagues' work was still
  arriving, the rest of it went into that project. A round now ends when its
  project closes, and goes on when that project is open again.
- Fixed: Tropy could not be closed for minutes while a first join was running.
- Fixed: "Share now" while another project was opening could put an empty file of
  yours in the shared folder.
- Fixed: a title you wrote on a new region within seconds of drawing it reached
  nobody until you changed something else.
- Fields that arrive together are saved together: 1,000 items take seconds.
- When Tropy's database takes nothing, Troparcel stops after three items and
  tries again later. Before, Tropy could show an error message for each item.
- Fixed: when you opened your project more than a minute after Tropy, nothing was
  shared or received until you opened Tropy again.
- Fixed: a field that failed waited too long when the clock was set back.
- Fixed: when one of you added a tag while two others removed it, you could keep
  different tags for ever. The tag stays, for everyone.
- Fixed: a tag, a list or a removal that Tropy refused twice did not arrive until
  someone edited something. It is now tried again, less and less often.
- Fixed: a colleague's file that the sync app filled late, without a new time or
  size, was not read until they shared again. It is now looked at once a minute.
- Fixed: when Tropy was killed while a colleague's note arrived, you could keep
  that version for ever: later edits did not come, and a deleted note stayed. In
  a project just put back from a backup, a note of yours could be deleted for
  everyone.
- Fixed: Troparcel's record of what you and the group agreed on could go back in
  time when two windows saved it at the same moment, or start anew when another
  program held it just as Tropy opened. A colleague's note that you had deleted
  from your project could then come back.
- Fixed: an invite to a folder with brackets, quotes or a Windows network path in
  its name was cut or misread, and so was one pasted with curly quotes.
- Fixed: a new room could connect to a folder of the same name in another sync
  app.
- Fixed: a colleague's change could stay unseen until their next one, when another
  program held their file just as it was read, when the file was gone for a
  moment, or when two changes came within two seconds on a drive that keeps times
  in whole seconds.
- When the shared folder has not answered for half a minute, the setup page says so.
- Fixed: `troparcel.zip` had no folder in it, so Tropy did not find the plugin when
  you extracted it in the plugins folder.
- Fixed: the installer replaced Tropy's plugin settings when it could not read
  them. It now stops and changes nothing.
- Fixed: in a PDF, notes, selections and fields on any page arrived on the last
  page.
- Fixed: words you typed in a note while Troparcel was syncing were lost if a
  colleague's newer version of that note arrived just then. Your words now stay.
- Fixed: in a project room, a photo added to an item that was shared already
  reached nobody. It now goes into everyone's copy of the item.
- Fixed: a photo added to an item that you had deleted went into the trash, also
  when you had a second item with the same photo. It now goes into that second
  item, or waits until you take the deleted one out of the trash.
- Fixed: a PDF split into an item per page arrived as its first page alone.
- Fixed: an item whose import took longer than 15 seconds could arrive twice.
- Fixed: when the list of shared photos took over 2 seconds to read, no photo was
  sent.
- An item that Tropy refuses is tried again less and less often, not in every
  round. A full disk on your computer holds up only the photos.
- Fixed: "Use theirs" could delete a note you had just written on another
  computer, failed when the item had other photos there, and exchanged the two
  values when both of you chose it.
- Fixed: after a lost record, your notes on regions were doubled.
- Fixed: a computer without a photo could not sync at all if you had a note on a
  region of that photo.
- Fixed: when Tropy stopped, or the disk was full, while your key was made, you
  could never share under that name.
- Fixed: in Tropy 1.17, a colleague's note on a region was put on whatever photo
  you were looking at, or nowhere.
- A Tropy project put back from a backup takes the group's newer work, instead of
  undoing it.
- "Share now" says so when nothing could be shared.
- Fixed: a member whose record was lost emptied the fields they had written, for
  everyone.
- One person can share several projects in one folder.
- Before Troparcel changes or deletes something in your project, the old value
  is saved in `~/.troparcel/backups/`.
- The setup page says when each person last shared.
- An item received in a project room keeps the title Tropy made from its file
  name.
- **Ready for Tropy 1.18**, tested in its beta 10: a note that arrives does
  not move your view, sync waits for the project to load, and a command that
  fails is reported at once.
- Fixed: while notes arrived, Tropy took back most of what you clicked. They
  also arrive about four times as fast.
- Fixed: a note you made on a photo while a colleague's note arrived on it could
  be taken for theirs.
- Your notes are shared before your photos, and a new member sees the first
  items while the rest still arrive.
- Fixed: in Tropy 1.17, each photo that arrived closed the item you were reading
  and cleared your search.
- A shared folder that is full is tried less and less often, at most every five
  minutes; "Share now" tries at once.
- In a large project, an edit no longer makes Troparcel write its whole record of
  the project to your disk, several times: only the edit is added.
- The plugin is about 120 KB instead of 317 KB.

### Known limits

- Split or merge items before you share them. When one of you splits or merges an
  item that is shared, titles, other fields, tags and lists can land on the wrong
  part, for everyone. Notes and regions stay on their photo. (Found after the
  release.)
- If Tropy is killed right after you delete a note of your own, the note can come
  back, for everyone.
- When you take a tag off just as a colleague takes it off and puts it back,
  they keep the tag. You get it back only when something else changes.
- In Tropy 1.17, a photo added to an item that has no field at all, not even a
  title, arrives as an item of its own.
- A photo added later goes to the end of the item, wherever its author put it.
- A photo that is damaged in the shared folder is not repaired. Nobody imports
  it, and its item waits.
- While you compose a word with an input method (Chinese or Japanese, say), that
  word can be lost if a new version of the same note arrives.
- A note that you begin on a region while Tropy deletes that region goes with it.
- If you press "Share now" several times within seconds, on a drive that keeps
  times in whole seconds, the last change can stay unseen until your next one.
- In a project of about 10,000 items, Tropy can stop for a second or more while
  Troparcel works, and for 5 to 7 seconds when a tag arrives on all of them.

## v6.1.0 (2026-10-05) — Set up from a page, rooms for every group

### New

- **A setup page.** Troparcel opens a page in your browser the first time:
  choose a name, then join with an invite or start a room. Later, File ›
  Export › Troparcel opens it again to show whether sync works, who is online,
  what arrived, the conflicts to settle, and the invite for new members.
- **Rooms in a folder you already sync** (`troparcel://folder/<name>`): the
  page finds Nextcloud, Dropbox, Google Drive, OneDrive, Syncthing and others,
  or any folder you name.
- **Project rooms:** photos travel with the room, so a newcomer can start from
  an empty project.
- **Private rooms:** everything, photos too, is encrypted on your computer
  (AES-256-GCM) before it reaches the server or the folder.
- **Signed authorship:** each member signs what they write, so nobody can
  remove another member's work for the group or write in their name.
- **Publish as IIIF:** File › Export with a second Troparcel entry writes
  manifests and annotations that museum and library viewers read.
- **An installer:** `npx github:micahchoo/Troparcel install` finds Tropy,
  including the Flatpak, and installs Troparcel.
- **Settings apply without restarting Tropy**, and a 10,000-item project starts
  syncing 1.5 s after it opens.
- A received note ends with "— alice", not a line of internal key; problems
  and settings read in plain words.

### Found by long soak runs (several Tropys, restarts, outages)

- **A Tropy could stop reconnecting for good after an outage.** An error
  raised while reporting the refused connection stopped the retries, and the
  Tropy stayed offline without saying so. Nothing that reports the
  connection may throw now.
- **A collaborator's withdrawn note was deleted, not struck through, and the
  withdrawal was retried forever.** Tropy's note.delete leaves the note in its
  state and only takes it off its photo's list; Troparcel waited for it to go.
  A note now counts as deleted once its photo or selection no longer lists it.
- **A restart could publish received transcriptions and selections as your
  own.** The first push ran before the room had arrived, so a copy received
  from bob looked new and was written over bob's entry. Troparcel now waits
  for the room before its first push, and never writes over an entry its
  records say another member wrote.
- **Pasting the wrong address in setup** (a share link, the setup page's own
  address, a server's web page) now says what it is and what to paste.

## v6.0.0 (2026-10-05) — Room schema 5, writes Tropy can trust

**Upgrade everyone in a group at the same time.** Troparcel 6 converts a
room written by Troparcel 5 the first time it opens it, but Troparcel 5
cannot read the new layout.

### Data loss fixed

- **Concurrent first writes lost a peer's annotations.** The v4 room nested a
  map per item and per section, created on first write. When two peers first
  wrote the same item (or the first note, tag, … on it) before seeing each
  other's change, Yjs kept one map and discarded the other with its contents:
  200 of 200 runs lost data. Schema 5 keeps every section top-level, keyed
  `<item>|<key>`, so concurrent writes only ever compete for single entries.
- **A collaborator's second edit to a field was reverted.** The merge base was
  updated on push but not on apply, so after receiving a value a peer took its
  own copy for a local edit, refused the next remote value and pushed the old
  one back. The base is now recorded on apply too, and saved to disk, so a
  restart no longer makes every field look locally edited.
- **Shortened notes were never applied** (a "local text contains remote text"
  shortcut). Applied notes are now tracked by the exact remote content.
- **Shared-folder sync lost writes.** Every peer wrote one shared file. Each
  peer now writes only its own file and reads the others'.
- **Deleting a collaborator's entry erased it from the room.** With Share
  deletions on, deleting someone else's note, selection or transcription on
  your own computer wrote a tombstone over their entry, so anyone who joined
  later never received it. Now only an entry's author can tombstone it.
- **One oversized entry stopped its whole item.** Now that entry alone is
  skipped.
- **Deleted selections and transcriptions now reach the others.** A
  selection the owner has written on is kept.
- **Templates received from a room were never saved** (dispatched with
  `meta.done`, which skips Tropy's database command); gone after a restart.

### Tropy writes

- Every write goes through the Redux store as a Tropy command, with the
  payload shapes of Tropy's own action creators. Troparcel no longer uses
  Tropy's HTTP API: no API port to configure, no port conflicts between two
  Tropy instances. Before, remote tags, metadata and transcriptions failed
  whenever Tropy's API was not on port 2019.
- A collaborator's change is no longer added to your undo history. (The
  "one undo entry per sync" wrapper crashed Tropy's history reducer.)
- Receiving a note no longer moves your view to it.
- At start, Troparcel checks that Tropy's state looks as expected and syncs
  nothing if it does not.
- No more empty dialog on every sync start (`dialog.notify` is a modal).

### Attribution

- `@name` tags now work: they were created without a name and failed. Their
  colours are Tropy's preset colours.
- Items that received a collaborator's change are added to the list
  **Troparcel: received**.
- Attribution tags, the received list and Troparcel's metadata fields are
  never pushed back to the room.

### Setup

- Two fields: **Connection** (a connection string, a `ws://` address, or a
  shared-folder path) and **Your name**. Seven options in all, down from 23.
  Settings saved by Troparcel 5 are still read.
- The server prints a ready-to-paste connection string per room. New
  `PUBLIC_URL` sets the address it uses; `troparcel://wss/…` strings mean TLS.
- The shared-folder transport works (it was written but never connected).
  The HTTP snapshot transport is removed.

### Server

- Tombstone compaction purged a loaded copy and saved nothing. It now purges
  the open room, or stores the purge for a closed one.
- The Docker image builds from the repository root and runs on Node 24.

### Removed

- The HTTP-API fallback (`api-client.js`, `enrich.js`), the project-file
  watcher (chokidar) and `rollback()`, which re-wrote each note's current
  text and so restored nothing. Backups remain as JSON to read.

### Tests

- `npm run e2e`: two real Tropy instances (Flatpak, headless) and a synthetic
  peer, end to end.
- Scenario tests run real sync engines over a fake Tropy store that enforces
  Tropy's command rules.
- CI against Tropy 1.17.3 and `main`.

## v5.0.0 (2026-02-11) — Schema v4, Logic-Based Conflicts

### CRDT Schema v4

- **UUID keying** for notes (`n_`), selections (`s_`), transcriptions (`t_`), and lists (`l_`). Eliminates content-addressed key drift, enables in-place updates, and removes the fragile delete+recreate pattern.
- **YKeyValue** for metadata storage (via `y-utility`). Document size depends only on current map size, not historical operations. Eliminates Y.Map history bloat.
- **Awareness protocol** for user presence. Replaces the `users` Y.Map heartbeat that caused unbounded document growth.
- **Schema version field** (`room.schemaVersion = 4`) for future migration detection.
- **Tag case normalization.** CRDT tag keys are normalized to lowercase, matching Tropy's `COLLATE NOCASE` constraint. Display case preserved in the value. Prevents DB errors when peers use different casing.

### Logic-Based Conflict Resolution

- **Push side:** `vault.hasLocalEdit()` / `vault.markFieldPushed()` replaces wall-clock `ts > lastPushTs` comparison. Eliminates clock-skew sensitivity entirely.
- **Apply side:** Metadata, photo metadata, and selection metadata fields check for local edits before overwriting. Conflicts are logged with `_logConflict()` including local/remote values and resolution outcome.
- **Note apply-side conflict detection:** `vault.hasLocalNoteEdit()` / `vault.markNoteApplied()` tracks content hash of last-applied note. Prevents silent overwrite of user edits to synced notes.
- **pushSeq** monotonic per-author counter for diagnostic ordering (NOT used for conflict resolution).

### Safety and Validation

- **Backup size limit** (`maxBackupSize`, default 10MB). Oversized snapshots are skipped with a warning.
- **State shape validation.** StoreAdapter validates expected Redux slices on construction, warns if Tropy version is incompatible.
- **35+ adversarial XSS test vectors** added to the test suite for the HTML sanitizer.
- **MONITOR_TOKEN warning** on server startup when not set.
- **Tombstone retention warning** — server logs that clients offline >30 days may resurrect deleted items.
- **TLS warning** for non-localhost server deployments.

### Documentation

- New **Developer's Guide** (`docs/DEVELOPER.md`) covering architecture, CRDT schema, mixin pattern, build system, testing, and contribution workflow.
- Comprehensive documentation rewritten for v5.0.
- Conflict resolution docs updated for UUID keying and logic-based conflicts.
- Group collaboration guide updated for case-insensitive tags and logic-based conflicts.
- This changelog replaces the pre-v5 `RECOMMENDATIONS.md` proposal document (most items implemented).

### Other Changes

- Photo-less item skip upgraded from debug to info-level logging.
- Note footer rationale documented in code comments.
- Redux action dependency catalog added to StoreAdapter.
- Offline/sneakernet exchange workaround documented.
- Selection fingerprinting for apply-side dedup.
- Alias map for re-imported items with GC via tombstone purge.

---

## v4.x (Pre-v5 Development)

### v4.11 — Store-First Architecture

- **Store-first design:** Reads from Redux store via `store.getState()`, writes via `store.dispatch()`. Falls back to HTTP API when store unavailable.
- **StoreAdapter** class for Redux store abstraction with change detection via `store.subscribe()`.
- ProseMirror-to-HTML conversion for note content (simple recursive renderer, no Tropy imports).
- `_waitForAction()` with 15s timeout for Redux saga completion.
- Feedback loop prevention via `suppressChanges()` / `resumeChanges()`.

### v4.0 — CRDT Schema v3

- All per-item collections migrated from Y.Array to Y.Map for proper update/delete support.
- Tombstone support with `{ deleted: true, author, ts }` entries.
- Content-addressed keys for notes (FNV-1a hash of content + parent).
- Coordinate-hash keys for selections (FNV-1a of photo + rounded coordinates).
- SyncVault for persistent state tracking and key mappings.
- Backup system with pre-apply JSON snapshots.
- HTML sanitizer (character-by-character state machine parser).
- Safety-net poll with exponential backoff.
- Server-side LevelDB compaction with periodic tombstone purge.

---

## v3.x

### v3.0 — Server and Monitoring

- Collaboration server with LevelDB persistence.
- Web monitoring dashboard at `/monitor`.
- Per-room authentication via `AUTH_TOKENS`.
- Rate limiting (`MAX_CONNS_PER_IP`, `MAX_ROOMS`).
- SSE live events for room activity.
- Docker support with `docker-compose.yml`.

---

## v2.x

### v2.0 — Initial Release

- Basic Yjs CRDT sync over WebSocket.
- Metadata, tags, and notes sync.
- Photo checksum-based item matching.
- Export/import hooks for manual sync.
- Auto-sync with configurable debouncing.
