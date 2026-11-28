## What this changes

<!-- One or two sentences: what and why. Link the issue if there is one. -->

## How it was checked

<!-- `npm test` is the minimum. For transcoding or playback, say what real video you ran it on. -->

## Checklist

- [ ] `npm test` passes.
- [ ] A new behaviour has a test, and I checked that the test fails when the code is broken.
- [ ] New interface text goes through `t()` with its key in **both** `client/js/locales/en.js` and `fr.js`.
- [ ] Code, comments, test titles and log messages are in English.
- [ ] No secret in the code or the logs; every input from a user, a viewer or a file name is validated.
- [ ] If I changed the dependencies, I ran `npm run notices` and committed `THIRD_PARTY_NOTICES.md`.
- [ ] I agree that my contribution is released under the MIT licence of this project.
