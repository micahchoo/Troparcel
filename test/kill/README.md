# The kill test

Random groups, as in `test/scenarios/folder-room.test.js`, in which a member's Tropy is also killed: at a random change to a file in a round, just before it, half way through, or just after. After that moment nothing is written and Tropy does nothing more. Then Troparcel starts again. At the end everyone syncs until nothing moves.

It is not part of `npm test`: some seeds fail.

```
SEEDS=400 FROM=2001 node --import ./test/setup.js test/kill/kill.js
```

One seed, with each step (who did what, where Tropy was killed, and `{the notes that member sees}`):

```
TRACE=1 SEEDS=1 FROM=2235 node --import ./test/setup.js test/kill/kill.js
```

`REPO=<another checkout>` runs the same groups on that checkout's code. The moments of a kill then differ, because another version may write files in another order.

The last line counts: `missing`, a member lacks a note that its author has or should have; `deletedStays`, a member still has a note, or a version of it, that its author deleted or changed.
