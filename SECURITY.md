# Security

## Report a problem privately

Email [cgsudo@proton.me](mailto:cgsudo@proton.me) with "TotalCollect security" in the subject. Please do not open a public issue for a security problem. Say which version you use, what happens and how to repeat it. Do not send client projects.

One person looks after this project, so there is no promised reply time. Fixes go into the latest version only.

## What the panel can do on your computer

- It can read and write files, because it copies your media. It writes to the package folder and to its own settings and log folder.
- It never writes to your original projects or media. **Save** in Premiere is the one exception: the panel asks Premiere to save the open project before it starts.
- The panel has no network permission. Setup keeps a copy of itself that runs at Windows sign-in, asks GitHub for the newest release, checks the SHA-256 of the download and installs it. It sends nothing about you or your projects. Turn it off in Windows Settings > Apps > Startup. The LinkedIn and email links open in your own browser or mail app. See `requiredPermissions` in `plugin/manifest.json`.

Packages hold a report and a log with file names and folder paths. Look at them before you send a package to someone who should not see those.
