# Session links: one session points at another

A session names another session in its reply as a link, and clicking it in the
web dashboard opens that session, on a laptop and on a phone.

## Writing a link

```sh
aoe session link "#1985 Session memory"   # by title or id
aoe session link                          # the session you are in
```

prints the link text, the session's title followed by its token:

```
#1985 Session memory and work timeline aoe:8c923571
```

The token is `aoe:` and the first 8 (up to all 16) hexadecimal characters of
the session's id. An agent pastes the printed text into its reply as it is.

## In the dashboard

The terminal view turns a token into a link to the session it names; where
the session's current title stands right before the token on the same row,
the title is part of the link, so the whole phrase is clickable. Clicking
opens the session in place, without reloading the page. The link's tooltip is
the session's title.

A token that names no session, or more than one, stays plain text. Pane output
is agent-controlled, so a token can only open a session of this dashboard; it
never becomes an outside address.

## Telling agents to link

aoe only renders. Agents write links because their instructions tell them to,
for example: "When you mention another aoe session, write the output of
`aoe session link <its title or id>`."
