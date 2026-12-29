# Troparcel roadmap

Troparcel is an **annotation overlay**: each person keeps their own photos, and only what they write about them travels. That makes it usable with archives whose photos cannot be shared, so it stays the default. Project rooms, private rooms and publishing build on it.

Status as of 2026-12-29, after [7.0.0](https://github.com/micahchoo/Troparcel/releases/tag/v7.0.0). How the project got here is in the [changelog](docs/CHANGELOG.md).

## What is proven

Each row is a test you can run, in real Tropy.

| | Result |
|---|---|
| Every kind of data travels both ways, once, and is saved | Passed in Tropy 1.17.3 and 1.18.0-beta.10 (`npm run e2e`) |
| A newcomer sets Troparcel up from the page and syncs without a restart | Passed in both |
| An empty project receives a whole project room, private or not | Passed in both |
| A group at random work, with restarts and a sync app that misbehaves | Passed before 7.0.0: 6 minutes in an open room, 10 minutes in a private one with photos (`npm run soak`) |
| A change in Tropy that breaks Troparcel is seen before users meet it | CI checks each push against Tropy 1.17.3 and Tropy's `main` |

## Next

1. **7.0.1: split and merged items.** While two people group the same photos differently, the fields, tags and lists of those items stop travelling between them, and the page says so. When both group them alike again, sharing goes on. Everyone in a group must update.
2. **Shorter stops in large projects.** At about 10,000 items, Tropy can stop for a second or more while Troparcel works.
3. **Repair a damaged photo** in the shared folder. Today its item waits.
4. **Tropy 1.18:** run every test again when it is released.

## Not proven

- **Use by real people.** Two people, one shared folder and one box of letters for a week would show what tests cannot: a confusing setup, an awkward habit. This needs people.
- **Windows, macOS, a real network drive and a real sync app.** All tests ran on Linux with a plain folder.
- **The first sync of a very large project.** 10,000 notes have not been timed since the server went.
- **A soak in which members change the same fields** and settle it on the page.
- **A published IIIF folder in a viewer.** The export passes a IIIF parser; nobody has opened it in a viewer yet.

## Not planned

- **A server, or a hosted relay.** Someone would have to pay for it and answer for it. A folder the group already syncs does the job.
- **A plugin API in Tropy.** Troparcel depends on Tropy's internals; the CI checks above stand in for a promise from Tropy.
- **Writing in one note together, letter by letter.** Tropy's editor has no hook for it.
