# End-to-end tests

These tests drive the open-source app in a browser with the [e2e](https://e2e.com/docs) framework.
They call no AI model. The folder has its own `package.json`, because the framework needs newer
packages than the root `package.json` has.

## Run the tests

Start the app as `AGENTS.md` describes. Then, in this folder:

```bash
npm ci
npm run browsers
npm test
```

`npm test -- --tag smoke` runs only the tests that change no data.

A failed test keeps a trace and a video in `.e2e/results`. The trace and the video can show the
data on the page.

## Choose the app and the user

The tests read the URL and the admin user from the root `.env` file. These variables win over it.
For an app that is not on localhost, set all of them:

| Variable               | Value                                      |
| ---------------------- | ------------------------------------------ |
| `APPLICATION_URL`      | URL of the app                             |
| `APPLICATION_EMAIL`    | Email of the user                          |
| `APPLICATION_PASSWORD` | Password of the user                       |
| `E2E_ALLOW_REMOTE`     | `1` permits a URL that is not on localhost |

The tests create and delete workflows and tables. Do not run them on an environment with real data.

## Write a test

- A new installation has no workflows, runs or connections. A test must pass there, or create its
  own data and delete it in a fixture, so that a failed test deletes it too. `support/test.ts` has
  fixtures for workflows and tables.
- The app shows an empty table when a request fails. Check the API response too.
- The builder saves a form a moment after the last change. Wait for that with `expectSavedInput`
  before you test the step.
- A test cannot reach a cloud account. The AWS test answers those requests in the browser, so it
  checks the form and not AWS.
- Tests for enterprise features do not belong in this folder.
