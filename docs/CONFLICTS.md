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
| A file that is missing or half copied | Says nothing. Nothing is deleted because of it |
| A photo that is not in this project | What the others wrote about it waits |
| A title Tropy made from a file name | Nobody wrote it, so it is not shared as a field. It travels with the photos of a project room |

Before a value in Tropy is replaced or deleted, it is copied to `~/.troparcel/backups/`.

## Matching items

Tropy's ids differ on every computer, so an item is known by its photos: the MD5 that Tropy computes over each file. Two items are the same one when they share any photo, so adding, merging or splitting photos does not lose them. An item without photos is not shared: there is nothing to know it by.

Notes, selections and transcriptions get a UUID when they are first shared. Each computer keeps the pairs of UUID and Tropy id in `~/.troparcel/rooms/`. If that record is lost, a received note is still known by the UUID in its last line ("— alice" is a link), and the rest by their content.
