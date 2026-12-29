# Troparcel Group Guide

This guide is for a **coordinator** who sets up collaboration for a group, and for the **contributors** who join it. You need no programming knowledge.

Troparcel shares annotations (notes, tags, metadata, selections, transcriptions, lists) between Tropy projects. It uses a folder the group already syncs (Nextcloud, Dropbox, Syncthing…). Each person imports the same photo files into their own project, and Troparcel matches items by the photos' checksums. If the group may share its photos, Troparcel can carry those too.

1. [Before you start](#1-before-you-start)
2. [Coordinator: start the room](#2-coordinator-start-the-room)
3. [Contributor: join a group](#3-contributor-join-a-group)
4. [Working together](#4-working-together)
5. [Team agreement](#5-team-agreement)
6. [Troubleshooting](#6-troubleshooting)
7. [Publishing the group's work](#7-publishing-the-groups-work)
8. [Backups and starting again](#8-backups-and-starting-again)

---

## 1. Before you start

Each participant needs:

- Tropy 1.17 or later.
- **The same photo files**, byte for byte. Troparcel matches items by checksum.

The exception is a **project room** ([below](#project-rooms-photos-travel-too)): there, Troparcel carries the photos to each member, and this section does not apply.

Tropy computes a photo's checksum over the file it stores. Any change to the file gives a different checksum, and that item then does not sync. These all change the file:

- saving it again, even at the same quality
- cropping, rotating, resizing or converting it
- a screenshot of it instead of the file
- an import setting that converts images, if collaborators set it differently

**Distribute the photos from one source** (a shared folder, a ZIP, a file server), and keep the originals.

## 2. Coordinator: start the room

On the setup page (see [section 3](#3-contributor-join-a-group)), choose **Start a new room**, pick one of your sync folders (Nextcloud, Dropbox, Google Drive, Syncthing…) and name the room, for example `tropy-letters`. Troparcel makes a folder of that name there.

Then:

1. **Share that folder** with your group in its own app (Nextcloud, Dropbox…).
2. **Send them the invite** the page shows: `troparcel://folder/tropy-letters`. It names the folder, not a path, so it works on every computer: each member's Troparcel finds the folder in whichever sync app they have.

Inside the folder, each person writes only their own file (`alice~1f3c9a2b-….troparcel`: the name, then which of their projects), so the sync app never has two people writing one file. If it still makes a "conflicted copy", Troparcel uses the newer one. Do not delete a file: it holds that person's work for the group.

Use a sync app that keeps the folder on every member's computer. If the group has none, [Syncthing](https://syncthing.net) is free and needs no account; two computers must be on at the same time to exchange files.

Anyone who can read the folder can read what the group writes. Share it only with the group, or make it a [private room](#private-rooms-encrypted).

### Project rooms: photos travel too

By default a room shares **notes only**: photos stay on each computer, which suits archives whose photos may not be copied. If your group may share its photos, make the room a **project room**: choose it under **Photos** when you start the room. The invite then ends in `?photos=1`.

In a project room:

- each member's Troparcel copies each photo once to the folder `photos` in the room, named by its checksum;
- a member who lacks an item gets it imported into their project, with its photos; its notes, tags and metadata follow by ordinary sync;
- a photo you add to an item later goes to the end of everyone's copy of that item, unless they deleted the item;
- a new member can start from an **empty** project and receive everything;
- received photos are kept in `~/.troparcel/photos/<room>/`. Do not delete that folder: the imported photos point there.

### Private rooms: encrypted

Turn on **Private** when you start the room. Troparcel then encrypts everything, photos too, before it reaches the folder. The invite has `key=` and 43 characters in it. Copy all of it: Troparcel refuses an invite that was cut.

- Anyone with the invite can read the room. Send it as you would a password, and not through the sync service itself.
- Choose it when you start. A room already in use cannot be switched: start a new one.
- If everyone loses the invite, the room cannot be read. Each person's own project is not affected.
- Nobody can be shut out of a private room later. Start a new room without them.
- The sync service still sees who shares the folder, how many files there are, how large, and when they change.

## 3. Contributor: join a group

1. **Import the photos** the coordinator gave you into a Tropy project. Do not edit or convert them. (In a project room, skip this: the photos arrive by themselves.)
2. **Install Troparcel.** In a terminal, run `npx github:micahchoo/Troparcel install` ([Node.js](https://nodejs.org) needed), then restart Tropy. Without Node.js, download `troparcel.zip` from the [releases page](https://github.com/micahchoo/Troparcel/releases), choose **Help › Show Plugins Folder** in Tropy, extract the zip there, and restart Tropy.
3. **Set up.** A page opens in your browser. Choose **your name** (one nobody else in the group uses, such as your first name and last initial), paste the **invite**, and choose **Join**. No restart is needed.
4. **Check it works.** The page says **In sync**. Within a minute, items your collaborators worked on show their notes and tags.

To open the page again: **File › Export**, then your Troparcel entry (its name is the one in **Preferences › Plugins**; usually "Troparcel"). If nothing arrives, the page says why; see also [Troubleshooting](#6-troubleshooting).

### When to sync

Leave **When to sync** at `auto` unless the coordinator says otherwise.

| Mode | You share | You receive |
|---|---|---|
| `auto` | continuously | continuously |
| `review` | continuously | when you choose **File › Import** with your Troparcel entry, or **Receive changes now** on the page |
| `push` | continuously | never |
| `pull` | never | the same way |

A reviewer who wants to read others' work without sharing their own uses `pull`.

## 4. Working together

**Notes.** Everyone's notes stay side by side; no one can overwrite another person's note. A note from a collaborator ends with "— alice". Do not edit it: your changes stay on your computer only. To answer, write a new note.

**Tags.** Tags match by name, and case does not matter. If two people add the same tag, it is one tag. If one adds and another removes at the same moment, the add wins.

**Metadata.** Each field merges on its own: alice can fill in the date while bob fills in the title. If you both change the **same** field before you sync, each of you keeps your own value, and Troparcel's page asks which one to use.

**Selections and transcriptions.** Everyone's are kept. A transcription that arrives is added as the newest version on that photo; your own versions stay.

**Lists** (with **Share lists** on). Lists match by name. Membership follows the item.

**Templates** you make travel with the photos of a project room. A template from a collaborator is added to your Tropy, for all your projects.

**Splitting and merging items.** Say alice splits a shared item into three and bob keeps it whole. A title for one part is not a title for the whole, so the fields, tags and lists of that item now stay with each of them. Troparcel's page names the item and the person. When bob splits his item too, or alice undoes her split, sharing goes on and the latest edit wins. Merging works the same way. Notes, selections and transcriptions belong to a photo and travel all the time. Everyone needs Troparcel 7.0.1 or later for this.

**Joining later.** A new member receives everything shared so far when they first connect.

### Deleting

With **Share what I delete** off (the default), nothing you delete leaves your computer. A collaborator's note or tag that you delete stays deleted, on your computer only. Emptying a field is a change, not a deletion: it is always shared.

With **Share what I delete** on:

- a note you wrote and then delete is removed for everyone. Only its author can retract a note; a copy someone else has edited stays.
- a tag or list membership you remove is removed for everyone, unless someone adds it again.
- a selection or transcription you made and then delete is deleted for everyone. A selection someone has written a note on stays on their computer.

### Undo

A collaborator's change never enters your undo history, so **Edit › Undo** only ever undoes your own work.

## 5. Team agreement

Agree on these before you start:

1. **Every person has a different name.** Troparcel gives a name to the first person who uses it, and refuses the second.
2. **Never edit the photo files.** Any change breaks matching for that photo.
3. **Who splits or merges a shared item tells the others.** Its titles, tags and lists wait until all of you group the photos the same way ([why](#4-working-together)).
4. **Agree on tag names.** "Damaged" and "damage" are different tags.
5. **Agree who edits which metadata fields.**
6. **Answer a note with a new note.** Do not edit someone else's.
7. **Leave “Share what I delete” off** unless the coordinator turns it on for a cleanup.
8. **Do not change the Connection field** without asking. Another room is another group.
9. **Tell the coordinator** before you try to fix a sync problem yourself.

## 6. Troubleshooting

Start with Troparcel's page (**File › Export**, then your Troparcel entry): it says whether sync works and lists what needs attention, in plain words. For more detail, Troparcel writes to Tropy's log (**Help › Show Log Files**); turn on **Detailed log** in its settings for every step.

| What you see | Why | What to do |
|---|---|---|
| The page says the shared folder is not on this computer | The sync app has not brought it yet, or it was moved | Accept the share, wait until the folder appears. Troparcel then starts by itself |
| `Someone called ada is already here` | Another person has that name, or you are on a second computer | Choose another name, or copy your key file from `~/.troparcel/keys/` on the first computer |
| `You are already here as “ada”` | You wrote your name another way than before | Write it as the page shows it |
| `… is not the key you used in this room before` | Your key file was lost or replaced | Put your old key file back in `~/.troparcel/keys/`, or choose another name |
| `This Tropy project is older than what you shared` | You put the project back from a backup | Nothing to do: the group's newer work was brought back into it |
| `This is a private room` or `Your invite has a different key` | The invite was cut, or is for another room | Copy the whole invite again |
| `… is signed with a different key` | Someone put a file in the folder under a name that is not theirs, or that person lost their key | Nothing to do: it is ignored. If it is your friend with a new computer, they need their old key file, or a new name |
| Work arrives late | The sync app has not copied it yet | Look at the sync app's own status |
| Nothing arrives, and the log says `not syncing — this Tropy does not look like one Troparcel supports` | A Tropy version Troparcel does not know | Update Troparcel. Nothing was changed in your project |
| Some items never receive anything (the page lists them under "no match in your project") | Your photo files differ from the group's | Import the photos again from the coordinator's originals, or switch to a project room |
| Others see your work, you do not see theirs | **When to sync** is `push` or `review` | Set it to `auto` |
| You see theirs, they do not see yours | **When to sync** is `pull`, or two people joined with one name at the same time (the page warns) | Check both in Troparcel's settings |

## 7. Publishing the group's work

When the work is ready to show, publish it as IIIF, the format museum and library viewers read (Mirador, Universal Viewer, PosterForker):

1. In **Preferences › Plugins**, add a second Troparcel entry, named for example "Publish". Set **Publish as IIIF to** to an empty folder, and **IIIF web address** to where that folder will be online, such as `https://example.edu/letters`.
2. Select the items to publish, then choose **File › Export › Publish**.
3. Upload the folder's contents to that address. Open `collection.json` in a IIIF viewer.

Each item becomes a manifest and each photo a canvas. Notes and transcriptions become annotations; a note on a selection is placed on that region. A note a collaborator wrote keeps their name as its author, and Troparcel's footer is left out. Publishing copies the photos into the folder: publish only what you may share.

## 8. Backups and starting again

**Backups.** In a shared folder, before Troparcel changes or deletes something in your project, it adds what was there to `~/.troparcel/backups/<room>-<code>.jsonl`: one line each, with the time, who changed it, the item's title and the old value. If it cannot save the copy, it does not make the change. When the file passes 5 MB it becomes `.old` and a new one starts. To get something back, open the file and enter the value by hand.

**Starting the room again.** Everyone closes Tropy. Delete the `.troparcel` or `.sealed` files in the shared folder, and on each computer the folder `~/.troparcel/rooms`. At the next start each Troparcel shares its owner's work again. Notes that arrived from others are known by their last line and are not shared twice.

**Your key.** `~/.troparcel/keys/<your name>.json` proves that your work is yours. Keep a copy of it with your other backups. Without it you need a new name in the room, and you can no longer change what the old name shared.

**Upgrading.** This version cannot read a room that 6.1 or older wrote, and has no server. Start a new room, with everyone on the same version. Nobody's Tropy project loses anything.
