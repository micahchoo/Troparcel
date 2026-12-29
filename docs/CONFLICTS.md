# How Troparcel resolves conflicts

What happens when collaborators change the same thing, and why. All of it is one pure function, `plan()` in `src/folder-room/plan.js`; [DEVELOPER.md](DEVELOPER.md) shows what is around it.

## One writer per file

Each member writes one file in the shared folder: the entries they were the last to change. An entry is one thing with a value: a field, a tag on an item, a note. Nothing merges files, because no file has two writers.

Each computer compares three things: Tropy now, what it last agreed on with the group, and what each member's file says. From these it decides what to change in Tropy and what to write in its own file.

## The rules

| What | Rule |
|---|---|
| Field, tag, list membership | Every change adds 1 to the entry's number. The highest number wins |
| Two people change one field at once | Same number, different values: each keeps their own and both pages ask. "Keep mine" and "Use theirs" settle it for everyone |
| Two people add and remove a tag at once | Adding wins |
| Note, selection, transcription | Only its author's file holds it. When it leaves that file, it is deleted for the others, unless they edited their copy or wrote on it |
| A file that is missing, half copied, damaged, or signed with the wrong key | Says nothing. Nothing is deleted because of it |
| An older version of a file comes back | The newest version seen counts, also after a restart |
| My own file is newer than my record (a second computer, a backup put back) | It is taken in first, then the round goes on. What was deleted on one side may be back |
| A Tropy project put back from a backup | Troparcel sees that its newest change is older than the one it wrote down. The group's values and notes win, and nobody loses anything newer. A tag you added or removed since the backup counts as the group last saw it |
| Something of mine is too large to share (over a million characters) | It stays in my project, my page says so, and the rest is shared |
| An item whose photos a member groups otherwise: one of you split or merged it | That member's fields, tags and lists for it are not taken in, and yours are not taken in there. Both pages name the item. Notes, selections and transcriptions travel |
| Both group the photos alike again | The highest number wins, as always, and an edit made meanwhile got a number above what the other had. A copy that a split made, and nobody edited, has number 1, so it replaces nothing |
| A photo that is not in this project | What the others wrote about it waits |
| A title Tropy made from a file name | Nobody wrote it, so it is not shared as a field. It travels with the photos of a project room |

Before a value in Tropy is replaced or deleted, it is copied to `~/.troparcel/backups/`.

## What this does not solve

- After a split or a merge, some cases stay:
  - A tag you take off the whole item, while a colleague has it split, comes back on the later parts when you split it too: their copies have it, and adding wins.
  - Your colleague splits an item, you give the whole another title, and then you split it too. On the first part your title wins. On the others there are two copies that nobody typed, of the old title and of yours: both pages ask. Troparcel asks because the number 1 can mean an untouched copy, or a title typed first on a photo that was always separate: the file does not show which.
  - You merge two items, a colleague gives one of them another title, and you undo the merge. Your old title counts as an edit: both pages ask, and until you choose, the others can see the old one.
  - You gave an item a title, and merge it into one that has only its file name, while a colleague merges the two the other way round. The colleague keeps your title, you see the file name, and no page says so, until one of you edits it.
  - Someone who joins with the whole item, after the author of its title has split it, gets that title only when somebody edits the whole again.
  - Someone who has only one of the photos fits both groupings, and gets the latest of both.
  - A member's file that names only one of the parts, written before they saw the whole item, looks like an item with fewer photos. What it says goes to the whole.
  - 7.0.0 does not know this rule: on such a computer, values still land on the wrong part. What a 7.0.0 member says of parts is recognised by the others only when two or more of them have a field, tag or list. What 7.0.0 already put in the wrong place stays there.
- Work done in a project after a backup was put back, but before Troparcel first runs in it, hides that it was put back. An old value can then win. Start Tropy once with Troparcel on before you go on working.
- In an open room, someone who can write to the folder can copy a member's file in from another open room. It is that member's real work, in the wrong place. A private room refuses it.
- Letters of two alphabets can look the same: a Cyrillic "аda" is not "ada". Look at who is in the folder when you join.

## Matching items

Tropy's ids differ on every computer, so an item is known by its photos: the MD5 that Tropy computes over each file. The pages of a PDF share that MD5, so a later page's name also has its number: `<md5>.<page>`. Two items are the same one when they share any photo, so an item is still found when someone adds or removes photos. Troparcel compares how each member groups the photos, so a split or a merge is seen. An item without photos is not shared: there is nothing to know it by.

In a project room, a photo added to an item later travels by itself, with the names of the photos it belongs with. Everyone else's Troparcel imports it and merges it into the item that has one of those. If they take it out again, it stays out.

Notes, selections and transcriptions get a UUID when they are first shared. Each computer keeps the pairs of UUID and Tropy id in `~/.troparcel/rooms/`. If that record is lost, a received note is still known by the UUID in its last line ("— alice" is a link), and the rest by their content.
