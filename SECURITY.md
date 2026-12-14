# Security

Please report a vulnerability privately: open the repository's **Security** tab and choose
"Report a vulnerability" (GitHub's private advisories). Do not open a public issue for it.

Say what is affected (the local catalogue server, the hosted catalogue's Worker, `sync.mjs` or
a Blender script), how to reproduce it and what it lets someone do. We answer as soon as we can
and credit the reporter in the fix unless asked not to.

What counts most here:

- a call to the hosted catalogue's `/api/` answered without a valid Cloudflare Access token, or
  to its `/agent/` API without a valid signature of the build computer's key;
- a file pushed to the catalogue that is served as active content (a script) on the page;
- the local server answering from another machine, or serving a file outside the game's
  repository;
- `sync.mjs` printing or writing the private key unprotected.
