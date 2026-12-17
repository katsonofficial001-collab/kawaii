# kawaii terminal

A Termux-style terminal that runs in your browser. Includes `pkg install`,
an extra-keys row (ESC, CTRL, ALT, arrows...), multiple sessions, and a
pastel theme. Shells keep running if your phone sleeps or loses signal.

## Deploy on Railway

1. Put these files in a GitHub repo (files at the repo root).
2. Railway > New Project > Deploy from GitHub repo. The Dockerfile is detected automatically.
3. Variables: add `TERM_PASSWORD` (a long password). Without it, a temporary one is printed in the deploy logs.
4. Settings > Networking > Generate Domain, then open the URL on your phone.
5. Optional: add a Volume mounted at `/root` to keep your files, shell history and the list of packages you installed with `pkg`.

Or with the CLI: `railway up` from this folder.

## Deploy on Heroku (container stack)

```
heroku create
heroku stack:set container
heroku config:set TERM_PASSWORD=your-long-password
git push heroku main
```

Heroku runs containers without root and with a throwaway disk, so `pkg install`
will not work there and files vanish on restart. Railway is the better fit.

## Using it

- `pkg install <name>`, `pkg search <name>`, `pkg upgrade`, `pkg uninstall <name>`
- Tap `+` for a new session, `x` on the active tab to close it.
- CTRL and ALT are sticky: tap CTRL, then press `c` on your keyboard to send Ctrl+C.
- A-/A+ change text size. In Chrome: menu > Add to Home screen for a full-screen app.

## Notes

- Anyone with the password gets a shell inside the container. Use a long password and keep the URL private.
- Packages installed with `pkg` live in the container; with a volume at `/root` they are reinstalled automatically after a restart.
- Settings: `TERM_PASSWORD`, `SESSION_SECRET` (optional), `PORT` (set by the host).
