# Troparcel developer guide

How Troparcel is built, the rules the code depends on, and how to test a change. For what users see, read the [README](../README.md) and the [Group Guide](GUIDE.md); for merge rules, [CONFLICTS.md](CONFLICTS.md).

## The shape of it

```
Tropy project window                    the shared folder
┌──────────────────────┐               ┌──────────────────────┐
│ Redux store          │               │ ada~1f3c….troparcel  │  one file per member
│   getState/dispatch  │               │ ben~77e0….troparcel  │  and project
└─────────▲────────────┘               │ photos/<md5>         │
          │ store-adapter.js           └──────────▲───────────┘
          │ (alone changes Tropy)                 │
   folder-room/tropy.js                    folder-room/folder.js
          └────────── folder-room/sync.js ────────┘
                        one round: read both,
                        plan() what to do, do it
```

`room.js` runs a round when Tropy changes (after a pause of 2 s, or every 30 s for someone who types without one; one act after a pause, such as a tag, goes out sooner, unless rounds or writes are slow: `sendLater`), as soon as Tropy has loaded another project (`onOpened`), and looks at the folder every 5 s, one look at a time and without waiting for the drive, because a network drive may be slow or gone. When the folder tells of a change (`fs.watch`), it looks at once, but only once between two of those: that is a hint, many drives never give it, and on Windows it is not asked for (see `watch()` in `folder.js`). Its timers are Node’s: Chromium runs those of a hidden window once a minute. It skips the round when nothing a round reads changed: its own file as it wrote it is no change, nor is Tropy saving a note. A round plans only what changed since the last one, and what hangs together with it (`changed.js`): in a large project, planning all of it stops Tropy for a moment. All of it is planned at every start, for “Share now” and “Receive now”, after a round that failed, after a restore, when a large part changed, and when a member split or merged items. After rounds that planned a part, Troparcel checks them once nothing at all has happened in Tropy for some seconds: it reads and plans everything, a few ms at a time, and stops when someone clicks or types, or when a look or a round is asked for (`Sync.check`). If it finds a change that they overlooked, it logs that once, makes the change, and plans everything in each round until Tropy is closed. Rounds never overlap. What the two sides last agreed on is in `~/.troparcel/rooms/`: a whole record, and beside it a log of the changes since (`record.js`).

| Module | Job |
|---|---|
| `plugin.js` | Tropy's plugin class: options, waiting for the project, the Export and Import hooks |
| `connection-string.js` | Invites, both ways |
| `sync-folders.js` | Finds the sync folders on this computer |
| `control.js`, `dashboard.js`, `dashboard-page.js` | The setup page: what it shows and does, its local web server, its HTML |
| `journal.js` | What happened lately, for the page |
| `folder-room/room.js` | When rounds run, and what the page is told |
| `folder-room/sync.js` | One round |
| `folder-room/plan.js` | Every merge decision, as a pure function |
| `folder-room/tropy.js` | A Tropy project as entries, and entries written to Tropy |
| `folder-room/due.js` | Whether a waiting time is over, also when the clock was set back |
| `folder-room/folder.js` | The members' files: which to trust, which is newest, when to write |
| `folder-room/record.js` | What was last agreed, on disk: a whole record and a log of changes |
| `folder-room/changed.js` | Which part of a project a round must plan again |
| `folder-room/mine.js` | The entries of this member's file, kept from round to round |
| `folder-room/slices.js` | Long work a few ms at a time, so that it does not hold up Tropy's window |
| `folder-room/member-file.js` | The bytes of one file: pack, and unpack with every check |
| `folder-room/keys.js` | A person's signing key, and a private room's keys |
| `folder-room/photos.js`, `item-jsonld.js` | Project rooms: photos out, missing items in |
| `folder-room/at-once.js` | Copies photos one at a time, or two while the drive is quick |
| `folder-room/copies.js` | Copies of what a round replaces |
| `photo-name.js` | A photo's name in every Tropy: its checksum, and its page in a PDF |
| `note-footer.js` | The "— alice" line of a received note |
| `store-adapter.js`, `tropy-action-types.js` | Every action dispatched, and most reads of Tropy's state |
| `sanitize.js` | Note HTML from others |
| `iiif.js` | Publishing as IIIF |

## Rules the code depends on

### Only `store-adapter.js` changes Tropy

Tropy offers plugins no API that changes a project. Troparcel uses the project window's Redux store, which is internal and can change in any release. So every action it dispatches is in `store-adapter.js` (`tropy.js`, `photos.js` and `room.js` also read the state), and every write follows three rules:

1. **It is a command:** `meta.cmd` set, `meta.done` unset. Tropy's command saga runs only then (`src/sagas/cmd.js`), and only the command writes the database.
2. **It has no `meta.history`.** A collaborator's change is not the owner's to undo.
3. **It resolves when its effect is visible in the store** (`_command(action, effect)`), and rejects when the command ends without it or after 15 seconds. `metadata.save`, `metadata.restore` and `note.delete` show their effect before the database has it, so they resolve only when the command has ended.

`probe()` checks the state's shape at start. If it fails, no round runs and nothing is written.

### A member's file has one writer

Only its member writes a file, whole, through a temporary name. Everything else follows from that: no merge, no lock, no order of arrival. A file that is missing, cut or older must never read as "deleted": say nothing instead. `test/scenarios/folder-room.test.js` runs random groups against this.

### The member file, format 1

```
signed  = {"format":1,"key","sig"} "\n" {"name","rev","wrote","items","entries"}
open    = gzip(signed)          <name>-<tag>.troparcel    photos/<md5>
private = seal(gzip(signed))    <32 hex>.sealed           photos/<32 hex>
seal(x) = "TPS1" | key id (8) | iv (12) | GCM tag (16) | AES-256-GCM(x)
```

- The ed25519 signature covers the format, the private room's key id (or `open`) and the second line, so a file from one private room proves nothing in another. `tag` is the start of SHA-256 of the member's name; the notes, selections and transcriptions they own have it in their key, so no one else's file can hold them.
- **One wrong entry refuses the whole file.** Skipping it would read as "its author deleted it". So `write` holds back what the others would refuse, and the page says so. `member-file.js` checks every value: what passes may not make a round throw.
- For a member, a file that does not fit the room is one more file to ignore. Only someone joining stops at it: otherwise one junk file could stop the group.
- `rev` orders versions. The highest seen is saved before the file is written; a file newer than the record means another computer, or a restored backup.
- A sealed photo's iv comes from its content, so two members who share one photo write the same bytes. It is read whole, once: if it changed between a pass for the iv and a second one to seal, two different photos would be sealed with one iv, and AES-GCM is broken then.
- Work on a photo's bytes goes a piece at a time (`slices.js`), in Tropy's window: its Electron starts no `worker_threads`, and WebCrypto has no MD5 and takes a photo only whole.
- A whole file is written for every change, gzip makes it small (about 0.3 MB for 1,000 described items), and a large one waits: its size at 25 KB/s. It can hold a hundred megabytes of transcriptions, so `pack` makes it a few ms at a time, and signs and zips it in other threads; whether it changed is seen from the entries, which are the same objects as before (`mine.js`).

`test/scenarios/member-file.test.js` holds what a sync app, a stranger or bad luck can do to these files.

### Tropy internals that have bitten

Each was checked against Tropy's source.

- **A command runs only when `meta.done` is unset.** An action with `done: true` reaches the reducer only: the change shows in the window and is never written to the database.
- **Payloads are the action creators' shapes.** `metadata.save` takes `{ ids: [...], data }`. `tag.create` asserts a `name` and takes `items`; it assigns its own id. Copy the shape from Tropy's `src/actions/*.js` or `src/slices/*.js`.
- **A field shows before it is saved, and goes back if saving fails** (`SQLITE_BUSY`). Troparcel once settled fields when they showed: the old value came back, looked like this person's own edit, and replaced the author's for the whole group. `applyFields` settles a field only when its command has ended and the field still holds.
- **Commands sent one after another can starve all else that writes.** SQLite has no queue for its lock: who waits looks again every 100 ms, and gives up after 5 s. If each command holds the lock long, all those looks can miss. Then the person's own change fails, or Tropy 1.17 closes the project, because it does not catch the error of its first write (`beginProjectAccess`; 1.18 does). `StoreAdapter#_letIn` leaves gaps. Send every command through `_command`, which does so. `test/harness/slow-disk.js` has such a lock.
- **`metadata.restore` saves fields of many items in one transaction.** One item the database refuses takes the whole batch back. It sorts the item list only with `meta.search`.
- **`note.create` selects the new note**, which moves the owner's view. `createNote` puts it back inside the same store notification, before React draws; done after an `await`, each note cost two full renders and undid what the owner had just clicked.
- **`history.tick` with an empty payload crashes Tropy's history reducer** (`canMerge` reads `undo.type`). There is no way to group a cycle into one undo entry; send no history instead.
- **`dialog.notify` is a modal** that looks up `dialog.notify.<key>` in Tropy's strings. A plugin cannot add strings, so it shows an empty dialog. `dialog.info` and `dialog.warning` do not exist.
- **A note typed since the project was opened is a live ProseMirror object** in `state.notes`, not JSON: `note.create` and `note.update` keep the editor's own `state`. Call `toJSON()` before you read it. No e2e test types with real keys.
- **A deleted selection stays in `state.selections`.** Tropy's selections reducer has no delete case; only the photo's `selections` list loses it. Read a photo's children through its lists.
- **`item.import` with `payload.data` takes Tropy's JSON-LD export** and trusts it: each photo's checksum, mimetype and size come from the JSON, not the file, and no duplicate check runs. `item-jsonld.js` writes full IRIs, so no context is needed. As it starts, Tropy 1.17 also leaves item view and clears the search (`nav.update`); `importItems` puts both back in the same store notification, before React draws.
- **A note on a selection needs its `photo` too.** Without it Tropy 1.17 ignores `selection` and puts the note on what the person is looking at.
- **`selection.create` reads the whole photo again** and makes small pictures of the region before it ends: about 0.3 s for a photo of 12 megapixels, where `note.create` takes 2 to 4 ms. So regions on a photo that is imported come in with it (`regionsWith` in `sync.js`): `item.import` writes them in its own transaction and reads no photo. Tropy makes their small pictures, with those of the photo, when the photo is first on screen. One region that Tropy's tables refuse (a negative size, an angle over 360) makes it skip the whole item, so `plainRegions` leaves those out. For the other regions, `apply` in `sync.js` makes them last. After `Sync.TURN` it leaves the rest of them to the next round (`toMake`), which `room.js` starts at once: a round is also what sends this person's own edits. Closing Tropy 1.17.3 while it makes a region hangs it, also without Troparcel: the cancelled command ends without a payload, and Tropy's reducer for metadata reads its `id`. The reducers fail in this way for 19 commands (`FAILS_IF_CANCELLED` in `store-adapter.js`), but the others are over in milliseconds. So `_endCommandFirst` in `plugin.js` lets that command end before Tropy's own closing steps, the order that 1.18 has. It puts itself in front in `window.unloaders`, which Tropy does not document. Opening another project while a region is made shows an error once, in 1.18 too; a plugin does not hear of that beforehand.
- **Change a selection with `selection.save`,** never by making it again: notes and transcriptions sit on it.
- **Tag colours are preset names** (`red`, `green`, …), not hex values.
- **The photo checksum is the MD5 of the stored file**, computed after any conversion at import.
- **Templates are read raw** from `state.ontology.template`, not through `getAllTemplates`, which resolves and flattens them.
- **Lists load after the project opens.** Do not require the root list (id 0) at start.
- **Tropy 1.18 moved three things Troparcel reads:** the view (`nav.select`, put back with `nav/select/itemSelected`), running commands (`activities.busy`) and the sign that a project has loaded (`project.isReady`; commands sent earlier are dropped). `store-adapter.js` handles both layouts, and `fakeTropy(state, { version: '1.18' })` fakes the new one.
- **A fresh data folder seeds its ontology after the project opens.** An import before the default template exists fails inside Tropy.

## Tests

[test/README.md](../test/README.md) says what each command runs and needs, what the fake Tropy enforces, and how to look inside a real one.

CI (`.github/workflows/test.yml`) runs `npm test` with Tropy 1.17.3, and the drift test again with Tropy `main`, also every Monday.

## Adding a kind of data

1. **The entry:** choose its key and value in the table at the top of `plan.js`, give it a `digest`, and decide whether anyone may change it or only its author.
2. **Tropy:** the reads and the write in `store-adapter.js`. Find the action creator in Tropy's source; add its type to `tropy-action-types.js` and to `tropy-drift.test.js`; add its rules to `fake-tropy.js`.
3. **Both ways:** read it in `Tropy#read`, write it in `Tropy#create` or `#setFields`. If what it says depends on anything but its own item, `changed.js` must know the link; let `test/scenarios/only-changes.test.js` edit it.
4. **The file:** the checks of its key and value in `member-file.js`; without them every member refuses the file.
5. **Test:** a scenario in `test/scenarios/`, then a check in `test/e2e/folder-room.e2e.js`.

## Building and releasing

`npm run build` bundles `src/plugin.js` and its dependencies into `index.js` (esbuild, CommonJS, Node target). `npm run pack` makes `troparcel.zip` with the three files Tropy needs, `package.json`, `index.js` and `icon.svg`, in a folder `troparcel`. Without that folder, Tropy does not find the plugin.

The installer (`npx github:micahchoo/Troparcel install`) takes what is on `main`, not the last release. Add `#v7.5.0` to the address for a release. So `main` must always work.

To release:

1. Set `version` in `package.json` and `package-lock.json`. In `docs/CHANGELOG.md`, turn "Unreleased" into the version, and list the known limits. Name the new version at the end of "How far to trust it" in the README.
2. Run `npm test` against both Tropy sources, and `npm run e2e` with the released Tropy and the current beta.
3. Merge, then run `npm run pack` on `main`. Extract the zip into the plugins folder of a Tropy and start it: the setup page must open. (`npm run e2e` makes its own bundle, so it does not test the zip.)
4. Tag that commit `v<version>`, and publish a GitHub release with `troparcel.zip` attached.

If the member file changes in a way older versions cannot read, say in the changelog that a group must upgrade together.
