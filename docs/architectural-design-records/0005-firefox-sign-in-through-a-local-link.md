# 5. Open Firefox containers through a local link

Status: accepted, 2026-12-15

## Context

Firefox containers keep several AWS console sign-ins apart. MintKeep opens them with an `ext+container:` link, which
needs the add-on "Open external links in a container". Without the add-on, Firefox sends the link to the search engine.
A direct link has the AWS sign-in token in it. MintKeep can't look for the add-on, because macOS 27 blocks other apps
from the Firefox data folder ([Mozilla bug 2068208](https://bugzilla.mozilla.org/show_bug.cgi?id=2068208)).

## Decision

- MintKeep listens on `127.0.0.1` and puts a random, one-time local URL in the container link.
- When Firefox requests that URL, the add-on works. MintKeep then redirects the container to AWS.
- MintKeep uses containers only after this check passes once. If it fails, the user can use normal links or the default
  browser.

## Consequences

- The AWS token never goes in a container link. If the user removes the add-on, the search engine gets only the
  profile name and a local URL that is useless elsewhere.
- Without containers, the browser holds one AWS sign-in at a time.
