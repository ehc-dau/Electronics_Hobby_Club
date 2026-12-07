# Firestore rules tests

Checks `firestore.rules` against the Firestore emulator: who can read and move parts (lots and hand-overs), and that
nobody can create units out of nothing.

GitHub runs these automatically (`.github/workflows/firestore-rules.yml`) whenever `firestore.rules` or this folder
changes. The result shows on the commit or pull request; a red cross means don't deploy the rules.

To run them on your laptop you need Node 20+ and Java 21 (`java -version`):

```
cd tests/rules
npm install
npm test
```

The first run downloads the Firestore emulator (about 60 MB).
